import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { agentPins, earlierAgentPins } from "../connected/images.js";
import { AgentRoomDownloads } from "../../agentRoomDownloads.js";
import type { AgentRoomPin } from "../../agentRoomImages.js";
import { loadPaidImage, paidImagePresent } from "./images.js";

// As it is once the next image of Claude Code's room is out: this build downloads that one, and knows the one before it.
vi.mock("../connected/images.js", async original => {
  const images = await original<typeof import("../connected/images.js")>();
  const next = (pin: NonNullable<typeof images.agentPins.x86_64>) => ({ ...pin, version: 6, rootfs: { ...pin.rootfs, bytes: pin.rootfs.bytes + 4096, sha256: "b".repeat(64) } });
  return { ...images, agentPins: { x86_64: next(images.earlierAgentPins.x86_64!), aarch64: next(images.earlierAgentPins.aarch64!) } };
});

it("goes on with the image of Claude Code's room that a person has, and trusts no other", async () => {
  const base = mkdtempSync(join(tmpdir(), "claude-images-")), dir = join(base, "claude-code");
  mkdirSync(dir);
  const pin = { id: "claude-code", group: "claude-code", name: "Claude Code", arch: "x86_64", target: agentPins.x86_64!, delta: { bytes: 160, sha256: "c".repeat(64) } } as unknown as AgentRoomPin;
  const rooms = new AgentRoomDownloads({ pins: [pin], place: () => ({ assetsDir: base, baseBytes: 0, baseHave: 0 }), choice: () => "claude-code", fetch });
  const put = (pin: NonNullable<typeof agentPins.x86_64>) => {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(pin));
    for (const file of [pin.kernel, pin.rootfs]) { writeFileSync(join(dir, file.file), ""); truncateSync(join(dir, file.file), file.bytes); }
  };
  try {
    for (const [pin, version] of [[earlierAgentPins.x86_64!, 5], [agentPins.x86_64!, 6]] as const) {
      put(pin);
      expect(paidImagePresent(base, "claude-code", "x64")).toBe(true);
      expect(await loadPaidImage(base, "x86_64", "claude-code")).toMatchObject({ version, pin: { rootfs: pin.rootfs } });
      expect(paidImagePresent(base, "claude-code", "arm64")).toBe(false);
      // Settings offers the new one beside it.
      expect(rooms.views()[0]).toMatchObject({ installed: true });
      expect(rooms.views()[0]!.newer).toBe(version === 5 ? true : undefined);
    }
    put({ ...agentPins.x86_64!, rootfs: { ...agentPins.x86_64!.rootfs, sha256: "a".repeat(64) } });
    expect(paidImagePresent(base, "claude-code", "x64")).toBe(false);
    expect(rooms.views()[0]).toMatchObject({ installed: false });
    await expect(loadPaidImage(base, "x86_64", "claude-code")).rejects.toThrow("the system files are not the ones this copy of AgenC trusts");
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
