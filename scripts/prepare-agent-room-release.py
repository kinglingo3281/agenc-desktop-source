"""Prepare the pinned room downloads in a new local folder."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import tempfile

ROOT = Path(__file__).resolve().parents[1] / "packaging"
TAG = "agent-rooms-v1"
# A rebuilt image goes out under a new tag: a published release's files are never replaced, since every Desktop that
# pins them downloads them by name. 0.1.23 rebuilt Codex's room with Codex 0.173.0.
TAGS = {"codex": "agent-rooms-v2", "dsh": "agent-rooms-v3", "claude-code": "agent-rooms-v4"}
BLOCK = 1024 * 1024
HEADER = 4096
AGENTS = {
    "claude-code": ("Claude Code", "claude-code"),
    "codex": ("Codex", "codex"),
    "grok": ("Grok Build", "acp"),
    "opencode": ("OpenCode", "acp"),
    "hermes": ("Hermes Agent", "acp"),
    "antigravity": ("Antigravity CLI", "acp"),
    "pi": ("Pi", "pi"),
    "dsh": ("DeepSeek Harness", "dsh"),
}
PINS = {"claude-code": "job-room-agent", "codex": "job-room-codex", "acp": "job-room-acp", "pi": "job-room-pi", "dsh": "job-room-dsh"}


def checked_image(directory, manifest):
    pin = json.loads(manifest.read_bytes())
    if json.loads((directory / "manifest.json").read_bytes()) != pin:
        raise ValueError(f"Wrong manifest in {directory}")
    for key in ("kernel", "rootfs"):
        item = pin[key]
        path = directory / item["file"]
        with path.open("rb") as data:
            if path.stat().st_size != item["bytes"] or hashlib.file_digest(data, "sha256").hexdigest() != item["sha256"]:
                raise ValueError(f"Wrong size or digest for {path}")
    return pin


def write_delta(base, root, output):
    # Appended SquashFS images retain the base data between the header and the new tables.
    with base.open("rb") as old, root.open("rb") as new, output.open("xb") as patch:
        old.seek(HEADER)
        patch.write(new.read(HEADER))
        shared = 0
        while True:
            a, b = old.read(BLOCK), new.read(BLOCK)
            if len(a) != BLOCK or a != b:
                patch.write(b)
                break
            shared += BLOCK
        shutil.copyfileobj(new, patch, BLOCK)
    if shared == 0:
        raise ValueError(f"No shared base in {root}")
    with output.open("rb") as data:
        return {"offset": HEADER, "bytes": shared}, hashlib.file_digest(data, "sha256").hexdigest()


def prepare(inputs, output, only=None, write_pins=False):
    if output.exists():
        raise ValueError("Choose a new output folder.")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as scratch:
        stage = Path(scratch) / "release"
        stage.mkdir()
        for arch in ("x86_64", "aarch64"):
            source = inputs / arch
            base = checked_image(source / "base", ROOT / "job-room" / arch / "manifest.json")
            for image, pins in PINS.items():
                if only and image not in only:
                    continue
                target = checked_image(source / image, ROOT / pins / (arch + ".json"))
                if base["kernel"] != target["kernel"]:
                    raise ValueError(f"The kernel changed for {image} on {arch}")
                tag = TAGS.get(image, TAG)
                asset = stage / f"job-room-{image}-{arch}.delta"
                shared, sha = write_delta(source / "base" / base["rootfs"]["file"],
                                          source / image / target["rootfs"]["file"], asset)
                for agent, (name, group) in AGENTS.items():
                    if group != image:
                        continue
                    record = {
                        "agent": agent, "name": name, "image": image, "arch": arch, "tag": tag,
                        "url": f"https://github.com/tetsuo-ai/agenc-desktop-releases/releases/download/{tag}/{asset.name}",
                        "bytes": asset.stat().st_size, "sha256": sha, "baseSha256": base["rootfs"]["sha256"],
                        "rootSha256": target["rootfs"]["sha256"], "shared": shared,
                    }
                    pin = ROOT / "job-room-images" / agent / (arch + ".json")
                    if write_pins:
                        pin.parent.mkdir(parents=True, exist_ok=True)
                        pin.write_text(json.dumps(record, indent=2) + "\n")
                    elif json.loads(pin.read_bytes()) != record:
                        raise ValueError(f"Release files differ from {pin}")
                    (stage / f"{agent}-{arch}.json").write_text(json.dumps(record, indent=2) + "\n")
                print(f"{asset.name}  {asset.stat().st_size} bytes  {sha}", flush=True)
        stage.rename(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path, help="Each CPU folder contains base and the requested image groups.")
    parser.add_argument("output", type=Path, help="A new folder for the release assets.")
    parser.add_argument("--only", action="append", choices=sorted(PINS), help="Prepare only this image group.")
    parser.add_argument("--write-pins", action="store_true", help="Write packaging/job-room-images from these inputs instead of checking them.")
    args = parser.parse_args()
    prepare(args.inputs, args.output, set(args.only or []), args.write_pins)
