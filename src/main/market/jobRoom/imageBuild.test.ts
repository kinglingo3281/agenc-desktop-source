/**
 * The room's system files are built twice: for x86-64, where QEMU runs the
 * room on Linux (scripts/build-job-room-image.sh), and for arm64, where
 * Apple's Virtualization framework runs it on a Mac
 * (scripts/build-job-room-image-arm64.sh). A job must find the same system in
 * either, so both builds install it from the same Debian image with the same
 * steps. A real build needs docker and minutes; this reads the scripts only.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const x86 = readFileSync("scripts/build-job-room-image.sh", "utf8");
const arm64 = readFileSync("scripts/build-job-room-image-arm64.sh", "utf8");

/** The system image's Dockerfile, from its FROM line to the end of its heredoc. */
function systemDockerfile(script: string): string {
  const found = /^FROM \$BASE_IMAGE\n[\s\S]*?^DOCKERFILE$/m.exec(script);
  if (found === null) throw new Error("no system image Dockerfile in the script");
  return found[0];
}

function baseImage(script: string): string | undefined {
  return /^BASE_IMAGE="([^"]+)"$/m.exec(script)?.[1];
}

describe("the room's system image builds", () => {
  it("install the same system for x86-64 and arm64", () => {
    expect(systemDockerfile(arm64)).toBe(systemDockerfile(x86));
    expect(systemDockerfile(arm64)).toContain("COPY job-init /job-init");
  });

  it("start from the same Debian image, pinned by content", () => {
    expect(baseImage(arm64)).toMatch(/^debian@sha256:[0-9a-f]{64}$/);
    expect(baseImage(arm64)).toBe(baseImage(x86));
  });

  it("name each build's kind of computer in its list of files", () => {
    expect(x86).toContain('"arch": "x86_64"');
    expect(arm64).toContain('"arch": "aarch64"');
    expect(arm64).toContain('"file": "Image"');
  });

  it("pin every image the arm64 build runs", () => {
    for (const line of arm64.split("\n").filter((text) => /^(BASE|TOOLS)_IMAGE=/.test(text))) {
      expect(line).toMatch(/="(debian|ubuntu)@sha256:[0-9a-f]{64}"$/);
    }
  });
});

const squashfs = ["mksquashfs", "unsquashfs"].every((tool) => spawnSync(tool, ["-version"]).error === undefined);
describe("the image of Claude Code's room", () => {
  it.skipIf(!squashfs)("is version 6, with the launcher that names no model and no size of a request", () => {
    const work = mkdtempSync(join(tmpdir(), "agent-image-"));
    try {
      const { manifest, sha256, files } = JSON.parse(execFileSync("python3", ["-I", "tests/fixtures/room-agent/build_small.py", work], { encoding: "utf8" }));
      expect(manifest).toMatchObject({ version: 6, arch: "x86_64", rootfs: { file: "rootfs.squashfs", sha256 } });
      const guest = "src/main/market/jobRoom/guest/agent/";
      expect(files["run.py"]).toBe(readFileSync(guest + "run.py", "utf8"));
      expect(files.init).toBe(readFileSync(guest + "init", "utf8"));
      expect(files.claude).toBe("the pinned program");
      expect(files["job-init"]).toContain("/usr/bin/python3 -I /agent/run.py");
      expect(files["run.py"]).not.toMatch(/haiku|opus|sonnet|fable|claude-[a-z0-9]+-\d/i);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  });
});
