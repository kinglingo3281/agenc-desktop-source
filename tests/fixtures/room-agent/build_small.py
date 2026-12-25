"""Build an agent image on a base of a few bytes, to see what the build script puts where. Needs squashfs-tools.

build_small.py <work folder>: prints the new image's manifest and the files of its /agent folder.
"""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys

sys.dont_write_bytecode = True
work = Path(sys.argv[1])
script = Path(__file__).resolve().parents[3] / "scripts/build-agent-room-image.py"
spec = importlib.util.spec_from_file_location("builder", script)
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)

root = work / "root"
root.mkdir()
(root / "job-init").write_text("#!/bin/sh\nrun_command() {\n  true\n}\n")
base = work / "base"
base.mkdir()
subprocess.run(["mksquashfs", str(root), str(base / "rootfs.squashfs"), "-all-root", "-no-progress", "-quiet"], check=True, stdout=subprocess.DEVNULL)
(base / "vmlinuz").write_bytes(b"kernel")
pins = work / "packaging/job-room/x86_64"
pins.mkdir(parents=True)
item = lambda name: {"file": name, "bytes": (base / name).stat().st_size, "sha256": builder.digest(base / name)}
(pins / "manifest.json").write_text(json.dumps({"version": 4, "arch": "x86_64", "kernel": item("vmlinuz"), "rootfs": item("rootfs.squashfs")}))
builder.ROOT = work
binary = work / "claude"
binary.write_bytes(b"the pinned program")
image = work / "image"
# What mksquashfs prints is not the answer of this script.
answer = os.dup(1)
os.dup2(2, 1)
builder.build(base, binary, image, "x86_64", builder.digest(binary))
os.dup2(answer, 1)
files = {name: subprocess.check_output(["unsquashfs", "-cat", str(image / "rootfs.squashfs"), "agent/" + name], text=True) for name in ("init", "run.py", "claude", "job-init")}
print(json.dumps({"manifest": json.loads((image / "manifest.json").read_text()), "sha256": builder.digest(image / "rootfs.squashfs"), "files": files}))
