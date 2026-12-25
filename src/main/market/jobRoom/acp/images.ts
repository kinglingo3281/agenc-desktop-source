import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { piPins } from "../pi/images.js";
import { join } from "node:path";
import dshArm from "../../../../../packaging/job-room-dsh/aarch64.json";
import dshLinux from "../../../../../packaging/job-room-dsh/x86_64.json";
import arm from "../../../../../packaging/job-room-acp/aarch64.json";
import linux from "../../../../../packaging/job-room-acp/x86_64.json";
import type { PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { agentPins, codexPins, earlierAgentPins } from "../connected/images.js";
import { isCodexChoice } from "../../../../shared/paidAgent.js";
import { inspectRoomAssets, loadRoomAssets, type RoomAssets } from "../room.js";
import type { RoomPins } from "../pins.js";

export const acpPins: RoomPins = {
  aarch64: { ...arm, arch: "aarch64" },
  x86_64: { ...linux, arch: "x86_64" },
};
export const dshPins: RoomPins = {
  aarch64: { ...dshArm, arch: "aarch64" },
  x86_64: { ...dshLinux, arch: "x86_64" },
};
type Arch = "aarch64" | "x86_64";
/** An agent's folder and the images this build works with there, the one it downloads first. */
function location(base: string, arch: Arch, agent: PaidRoomAgent) {
  if (agent === "dsh") return { dir: join(base, "dsh"), pins: [dshPins[arch]] };
  if (isPiRoomAgent(agent)) return { dir: join(base, "pi"), pins: [piPins[arch]] };
  if (agent === "claude-code") return { dir: join(base, "claude-code"), pins: [agentPins[arch], earlierAgentPins[arch]] };
  return isCodexChoice(agent) ? { dir: join(base, "codex"), pins: [codexPins[arch]] } : { dir: join(base, "acp"), pins: [acpPins[arch]] };
}
export async function loadPaidImage(base: string, arch: Arch, agent: PaidRoomAgent): Promise<RoomAssets> {
  const { dir, pins } = location(base, arch, agent);
  let problem: unknown;
  for (const pin of pins) {
    try { return await loadRoomAssets(dir, arch, pin); } catch (error) { problem ??= error; }
  }
  throw problem;
}
export function paidImagePresent(base: string, agent: PaidRoomAgent, arch = process.arch) {
  if (arch !== "x64" && arch !== "arm64") return false;
  const cpu = arch === "x64" ? "x86_64" : "aarch64", { dir, pins } = location(base, cpu, agent);
  return pins.some(pin => {
    try {
      inspectRoomAssets(dir, cpu, pin);
      return true;
    } catch {
      return false;
    }
  });
}
