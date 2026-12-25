"""Drive one Claude Code print session inside the room."""
import glob
import http.server
import json
import mmap
import os
from pathlib import Path
import re
import struct
import subprocess
import sys
import threading
import time

BLOCK = 4096
# The longest line another agent's launcher reads from its program.
SLOT = 1024 * 1024
ADDRESS = "127.0.0.1:18321"
CLAUDE = "/agent/claude"
WORK = "/work"


def model_disk():
    for disk in glob.glob("/sys/block/vd*/serial"):
        with open(disk) as serial:
            if serial.read().strip() == "jobmodel":
                return "/dev/" + disk.split("/")[-2]
    raise ValueError("No model channel.")


class Channel:
    def __init__(self, path=None):
        self.fd = os.open(path or model_disk(), os.O_RDWR | os.O_DIRECT)
        # One slot each way. The host made this disk, and its size says how long a message can be.
        self.slot = os.lseek(self.fd, 0, os.SEEK_END) // 2 - BLOCK
        self.lock = threading.Lock()
        self.seq = 0

    def exchange(self, message, body=None):
        raw = json.dumps(message, separators=(",", ":")).encode()
        if body is not None:
            # An agent's request goes on byte for byte. Written anew, a text that is not English gets twice as long.
            raw = raw[:-1] + b',"body":' + body + b"}"
        if len(raw) > self.slot:
            raise ValueError("Request too large.")
        with self.lock, mmap.mmap(-1, self.slot) as buf:
            self.seq += 1
            buf[:len(raw)] = raw
            size = (len(raw) + BLOCK - 1) // BLOCK * BLOCK
            if os.pwritev(self.fd, [memoryview(buf)[:size]], BLOCK) != size:
                raise ValueError("Short write.")
            struct.pack_into("<II", buf, 0, self.seq, len(raw))
            if os.pwritev(self.fd, [memoryview(buf)[:BLOCK]], 0) != BLOCK:
                raise ValueError("Short header.")
            offset = self.slot + BLOCK
            while True:
                if os.preadv(self.fd, [memoryview(buf)[:BLOCK]], offset) != BLOCK:
                    raise ValueError("Short header.")
                seq, length = struct.unpack_from("<II", buf)
                if seq == self.seq:
                    break
                time.sleep(0.02)
            if not 0 < length <= self.slot:
                raise ValueError("Bad reply.")
            size = (length + BLOCK - 1) // BLOCK * BLOCK
            if os.preadv(self.fd, [memoryview(buf)[:size]], offset + BLOCK) != size:
                raise ValueError("Short reply.")
            return json.loads(buf[:length])


class Gateway(http.server.BaseHTTPRequestHandler):
    def do_POST(self):
        try:
            # The base handler normalizes a leading double slash in self.path.
            request = self.raw_requestline.split()
            if len(request) != 3 or request[1] not in (b"/v1/messages", b"/v1/messages?beta=true"):
                raise ValueError()
            lengths = self.headers.get_all("Content-Length", [])
            if (self.headers.get_all("Host") != [ADDRESS] or
                    self.headers.get_all("Authorization") != ["Bearer room-placeholder"] or
                    self.headers.get_all("Transfer-Encoding") or len(lengths) != 1 or
                    not re.fullmatch(r"[0-9]{1,8}", lengths[0])):
                raise ValueError()
            length = int(lengths[0])
            if length > self.server.longest:
                # Claude Code shortens its history when it reads these words. It reads them once its request is out.
                words = f"prompt is too long: {length // 3} tokens > {self.server.longest // 3} maximum"
                self.reply(400, "application/json", json.dumps({"type": "error", "error": {"type": "invalid_request_error", "message": words}}))
                while length > 0 and (part := self.rfile.read(min(length, 65536))):
                    length -= len(part)
                return
            if length < 1:
                raise ValueError()
            raw = self.rfile.read(length)
            if len(raw) != length or not isinstance(json.loads(raw.decode()), dict):
                raise ValueError()
            result = self.server.channel.exchange({
                "method": "POST", "path": self.path, "host": self.headers.get("Host"),
                "authorization": self.headers.get("Authorization"),
            }, raw)
            self.reply(result["status"], result["type"], result["body"])
        except (ValueError, KeyError, OSError):
            self.send_error(400)

    def reply(self, status, kind, body):
        data = body.encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_):
        pass


# PID 1 runs this pinned launcher with its console descriptors closed.
# The command disk and the pinned root are the only inputs used before the UID split.
JOB = ["/usr/bin/setpriv", "--reuid=1000", "--regid=1000", "--clear-groups", "--no-new-privs",
       "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all"]
ENV = {"HOME": "/work", "USER": "job", "LOGNAME": "job", "SHELL": "/bin/bash",
       "PATH": "/usr/local/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TMPDIR": "/tmp",
       "TERM": "dumb", "MPLBACKEND": "Agg"}


def leave_root():
    os.setgroups([])
    os.setgid(1001)
    os.setuid(1001)


def become_relay():
    leave_root()
    return Channel()


def arguments(start):
    """The pinned CLI for the model, effort and window that the host chose. No name of a model stands in this image."""
    model, effort, large = start["model"], start.get("effort"), start["context"] >= 1_000_000
    if not re.fullmatch(r"[a-z0-9][a-z0-9.-]{0,79}", model) or not re.fullmatch(r"[a-z]{0,16}", effort or ""):
        raise ValueError("Unknown model.")
    settings = {"permissions": {"ask": ["Bash"]}, "disableAllHooks": True}
    if large:
        # A command shows up to 30,000 characters otherwise, and a large text takes a turn for each of them.
        settings["bashOutputMaxChars"] = 128_000
    return [CLAUDE, "-p", "--input-format", "stream-json", "--output-format", "stream-json",
            "--verbose", "--model", model + ("[1m]" if large else ""), *(["--effort", effort] if effort else []),
            "--restricted", "--permission-mode", "default",
            "--permission-prompt-tool", "stdio", "--tools", "Bash", "--strict-mcp-config",
            "--setting-sources", "", "--no-session-persistence", "--no-chrome",
            "--settings", json.dumps(settings),
            "--append-system-prompt", "Use Bash inside the job room. Put delivery files in /work/outbox."]


def environment(start):
    return {**ENV, "ANTHROPIC_BASE_URL": "http://" + ADDRESS,
            "ANTHROPIC_AUTH_TOKEN": "room-placeholder", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
            "CLAUDE_CODE_DISABLE_AUTO_MEMORY": "1", "DISABLE_AUTOUPDATER": "1",
            "CLAUDE_CODE_DISABLE_EXPERIMENTAL_BETAS": "1",
            # An answer may take as long as the job has. The second one ends the limit of the CLI's own runtime, six minutes
            # without a byte.
            "API_TIMEOUT_MS": str(int(start["seconds"]) * 1000), "API_FORCE_IDLE_TIMEOUT": "0"}


def run():
    # Job descendants must never trace the CLI or reopen a permission pipe.
    Path("/proc/sys/kernel/yama/ptrace_scope").write_text("2")
    command = Path("/run/command").read_text()
    first_line = command.partition("\n")[0]
    probe = re.fullmatch(r"# model check ([0-9a-f]{32})", first_line)
    if probe:
        child = subprocess.Popen(JOB + ["/bin/bash", "/run/command"], env=ENV, cwd="/work")
        channel = become_relay()
        return child.wait() if channel.exchange("check") == probe[1] else 1

    if command.strip() != "agent-start":
        return 1
    channel = Channel()
    return session(channel, channel.exchange({"agent": "start"}))


def session(channel, start):
    """One job, as the host's first answer describes it."""
    # Bind before starting the CLI. Only the relay owns the model device.
    gateway = http.server.HTTPServer(("127.0.0.1", 18321), Gateway)
    gateway.channel, gateway.longest = channel, start["requestBytes"]
    read_input, write_input = os.pipe()
    read_output, write_output = os.pipe()
    for fd in (write_input, read_output):
        os.fchmod(fd, 0)
    subprocess.Popen(JOB + arguments(start), env=environment(start), cwd=WORK, stdin=read_input, stdout=write_output,
                     stderr=subprocess.DEVNULL, close_fds=True)
    os.close(read_input)
    os.close(write_output)
    leave_root()
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    with os.fdopen(write_input, "wb") as agent_input, os.fdopen(read_output, "rb") as agent_output:
        def send(obj):
            agent_input.write(json.dumps(obj).encode() + b"\n")
            agent_input.flush()
        try:
            send({"type": "user", "session_id": "", "parent_tool_use_id": None,
                  "message": {"role": "user", "content": start["request"]}})
            while True:
                line = agent_output.readline(channel.slot + 1)
                if not line or len(line) > channel.slot:
                    return 1
                msg = json.loads(line)
                if msg.get("type") == "control_request":
                    req = msg.get("request", {})
                    vote = channel.exchange({"permission": req.get("tool_name"), "input": req.get("input")}) if req.get("subtype") == "can_use_tool" else {}
                    send({"type": "control_response", "response": {"subtype": "success", "request_id": msg["request_id"],
                          "response": vote if "behavior" in vote else {"behavior": "deny", "message": "Unavailable in this room."}}})
                elif msg.get("type") == "result":
                    if msg.get("subtype") != "success" or msg.get("is_error") or not isinstance(msg.get("result"), str):
                        return 1
                    print(json.dumps({"answer": msg["result"]}))
                    return 0
        finally:
            gateway.server_close()
            os.close(channel.fd)


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception:
        sys.exit("The room agent could not finish.")
