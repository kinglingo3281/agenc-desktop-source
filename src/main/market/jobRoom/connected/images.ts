import { inspectRoomAssets } from "../room.js";
import { join } from "node:path";
import arm from "../../../../../packaging/job-room-agent/aarch64.json";
import linux from "../../../../../packaging/job-room-agent/x86_64.json";
import earlierArm from "../../../../../packaging/job-room-agent/earlier/aarch64.json";
import earlierLinux from "../../../../../packaging/job-room-agent/earlier/x86_64.json";
import codexArm from "../../../../../packaging/job-room-codex/aarch64.json";
import codexLinux from "../../../../../packaging/job-room-codex/x86_64.json";
import { isCodexChoice, type ConnectedChoice } from "../../../../shared/paidAgent.js";
import type { RoomPins } from "../pins.js";

export const agentPins: RoomPins = {
  aarch64: { ...arm, arch: "aarch64" },
  x86_64: { ...linux, arch: "x86_64" },
};
/** The image before that one. A person who has it goes on with it: only a request over 512 KB needs the newer one. */
export const earlierAgentPins: RoomPins = {
  aarch64: { ...earlierArm, arch: "aarch64" },
  x86_64: { ...earlierLinux, arch: "x86_64" },
};
export const codexPins: RoomPins = {
  aarch64: { ...codexArm, arch: "aarch64" },
  x86_64: { ...codexLinux, arch: "x86_64" },
};
export function imageFor(agent: ConnectedChoice = "claude-code") {
  return isCodexChoice(agent) ? {folder:"codex", pins:codexPins} : {folder:"claude-code", pins:agentPins};
}
export function agentImagePresent(base: string, arch = process.arch, agent: ConnectedChoice = "claude-code"): boolean {
  const {folder, pins} = imageFor(agent);
  const pin = arch === "x64" ? pins.x86_64 : arch === "arm64" ? pins.aarch64 : undefined;
  if (!pin) return false;
  try {
    inspectRoomAssets(join(base, folder), pin.arch, pin);
    return true;
  } catch {
    return false;
  }
}
