"""Capture the test VM from its first model packet. Runs only in the test image."""
import base64
import json
import lzma
import sys
import os
from pathlib import Path
import socket
import struct
import time
import zlib

codex = sys.argv[1:] == ["codex"]
while not os.path.ismount("/work"):
    time.sleep(.02)
cap = socket.socket(socket.AF_PACKET,socket.SOCK_RAW,socket.htons(3))
cap.bind(("lo",0))
cap.settimeout(.04)
pcap = bytearray(struct.pack("<IHHIIII",0xa1b2c3d4,2,4,0,0,65535,1))
Path("/tmp/wire-ready").touch()
while True:
    try:
        packet = cap.recv(65535)
        now = time.time()
        pcap.extend(struct.pack("<IIII",int(now),int(now%1*1e6),len(packet),len(packet)) + packet)
    except socket.timeout:
        if Path("/tmp/snapshot-now").exists(): break
    if len(pcap) > (2*1024*1024 if codex else 64*1024): raise ValueError("Capture exceeded its limit.")
data = {}
def keep(file):
    if file.is_symlink(): return
    try: data[str(file)] = base64.b64encode(file.read_bytes()).decode()
    except OSError: pass
for folder in map(Path, ("/run","/work","/tmp","/inbox","/dev/shm","/var/log")):
    for file in folder.rglob("*"):
        if file.is_file(): keep(file)
for proc in Path("/proc").glob("[0-9]*"):
    keep(proc / "cmdline")
    keep(proc / "environ")
def observed_uid(path_suffix):
    for proc in Path("/proc").glob("[0-9]*"):
        try:
            argv = (proc / "cmdline").read_bytes().split(b"\0")
            if path_suffix in argv[:3] and b"timeout" not in argv[0] and b"shell" not in argv:
                return int(
                    next(line for line in (proc / "status").read_text().splitlines() if line.startswith("Uid:")).split()[2])
        except (FileNotFoundError, ProcessLookupError):
            pass
    raise ValueError("Missing job process.")

slots = []
for serial in Path("/sys/block").glob("vd*/serial"):
    if serial.read_text().strip() != "jobmodel": continue
    device_stat = (Path("/dev") / serial.parent.name).stat()
    with (Path("/dev") / serial.parent.name).open("rb", buffering=0) as device:
        content = device.read()
        raw_disk = base64.b64encode(zlib.compress(content)).decode()
        slot = len(content) // 2 - 4096
        for offset in (0, slot + 4096):
            device.seek(offset)
            seq, length = struct.unpack("<II", device.read(8))
            assert seq > 0 and 0 < length <= slot
            device.seek(offset + 4096)
            slots.append(device.read(length).decode())
proof = {"files":data,"capture":base64.b64encode(pcap).decode(),"slots":slots,"disk":raw_disk,
         "interfaces":os.listdir("/sys/class/net"),"boundary":{"jobUid":observed_uid(b"/agent/codex" if codex else b"/agent/claude"),
         "relayUid":observed_uid(b"/agent/codex.py" if codex else b"/agent/run.py"),"deviceUid":device_stat.st_uid,"deviceMode":device_stat.st_mode & 0o777}}
out = Path("/work/outbox")
if codex:
    # Each piece goes through the real wallet exporter and its file size limit.
    packed = base64.b64encode(lzma.compress(json.dumps(proof).encode(), preset=3))
    width = 240 * 1024
    count = (len(packed) + width - 1) // width
    assert count <= 7
    for i in reversed(range(count)):
        name = "room-proof.txt" if i == 0 else "room-proof-" + str(i) + ".txt"
        (out / ".writing").write_bytes(packed[i*width:(i+1)*width])
        (out / ".writing").rename(out / name)
    Path("/tmp/snapshot-done").touch()
else:
    (out / ".writing").write_text(json.dumps(proof))
    (out / ".writing").rename(out / "room-proof.txt")
