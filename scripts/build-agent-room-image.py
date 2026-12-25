"""Add the pinned Linux Claude binary to a copy of a verified v4 room.

Version 6 of Claude Code's image names no model and no size: its launcher asks the host for the job, the model, the effort
and the longest request when it starts (guest/agent/run.py). The other agents' images are version 5.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
GUEST = ROOT / "src/main/market/jobRoom/guest/agent"
# Anthropic's native release manifest for 2.1.328.
CLAUDE = {"x86_64": "a982d38030b97e750848add2cbb2df6d9a70d5544a22ca9b216a349ba25865e8",
          "aarch64": "307f8bada27b37db7553fac75e86004e3dbff5a931ffc611b54fe710ce1eb521"}


def digest(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def build(base, binary, dest, arch, binary_hash, guest=GUEST, *, codex=False, populate=None):
    pin = json.loads((ROOT / "packaging/job-room" / arch / "manifest.json").read_text())
    dest.mkdir(parents=True, exist_ok=False)
    for item in (pin["rootfs"], pin["kernel"]):
        target = dest / item["file"]
        shutil.copyfile(base / item["file"], target)
        if digest(target) != item["sha256"]:
            raise ValueError("The base image differs from the Desktop pin.")
    target = dest / pin["rootfs"]["file"]
    with tempfile.TemporaryDirectory(dir=dest) as stage:
        Path(stage).chmod(0o755)
        agent = Path(stage) / "agent"
        agent.mkdir()
        agent.chmod(0o755)
        # Keep v4 setup, export and shutdown. Model boots use a pinned launcher.
        base_init = subprocess.check_output(["unsquashfs", "-cat", str(target), "job-init"], text=True)
        anchor = "run_command() {\n"
        if base_init.count(anchor) != 1:
            raise ValueError("Unexpected v4 job launcher.")
        model_launch = """  if [ -n "$(disk_by_serial jobmodel)" ]; then
    setsid prlimit --nproc=256:256 --nofile=1024:1024 --core=0:0 timeout --signal=KILL "$limit" /usr/bin/python3 -I /agent/run.py < /dev/null 8>&- 9>&-
    return $?
  fi
"""
        if codex:
            model_launch = model_launch.replace("/agent/run.py", "/agent/codex.py")
            model_launch += """  if [ "$(cat /run/command)" = 'exec python3 -I /usr/local/lib/jobroom/export.py' ]; then
    setsid prlimit --nproc=256:256 --nofile=1024:1024 --core=0:0 \
      setpriv --reuid=1002 --regid=1002 --clear-groups --no-new-privs \
      --inh-caps=-all --ambient-caps=-all --bounding-set=-all \
      timeout --signal=KILL "$limit" /usr/bin/python3 -I /usr/local/lib/jobroom/export.py < /dev/null 8>&- 9>&-
    return $?
  fi
"""
        (agent / "job-init").write_text(base_init.replace(anchor, anchor + model_launch))
        (agent / "job-init").chmod(0o755)
        if populate:
            populate(agent)
        else:
            name = "codex" if codex else "claude"
            sources = [guest / "init", guest / "run.py", binary]
            if codex:
                sources.extend([guest / "codex.py", GUEST.parent / "acp/toolroom.py", GUEST.parent / "acp/tool.py"])
            for src in sources:
                out = agent / (name if src == binary else src.name)
                shutil.copyfile(src, out)
                out.chmod(0o755)
            if digest(agent / name) != binary_hash:
                raise ValueError("The agent differs from its pin.")
        subprocess.run(["mksquashfs", stage, str(target), "-all-root", "-all-time", "0",
                        "-mkfs-time", "0", "-no-recovery", "-processors", "4", "-no-progress"], check=True)
    pin["version"] = 5 if codex or populate else 6
    pin["rootfs"] = {"file": target.name, "bytes": target.stat().st_size, "sha256": digest(target)}
    (dest / "manifest.json").write_text(json.dumps(pin, indent=2) + "\n")


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("base", type=Path)
    p.add_argument("binary", type=Path)
    p.add_argument("destination", type=Path)
    p.add_argument("arch", choices=CLAUDE)
    a = p.parse_args()
    build(a.base, a.binary, a.destination, a.arch, CLAUDE[a.arch])
