import { dshJob } from "./dshJob.js";
import { DEEPSEEK_CHAT, HERMES_GUEST_MODEL, hermesFirstCallPrice, hermesJobProfile, type HermesJobProfile } from "./hermesJob.js";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { firstCall, leastAnswer, roomBytes, startingModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { piProfiles } from "../pi/profiles.js";
import type { AcpRoomAgent, ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";

export const gatewayHost = "127.0.0.1:18321";
export const chatPath = "/v1/chat/completions";
export const geminiModel = "gemini-3.8-flash";
export const geminiPath = "/v1beta/models/" + geminiModel;
export const isGoogleAgent = (id: ModelRoomAgent) => id === "antigravity" || id === "antigravity-business";
/** The model that the pinned room image names in OpenCode's settings (guest/acp/start.py). */
export const OPENCODE_GUEST_MODEL = "kimi-k2.7-code";

/**
 * `guest` is the model name that is fixed in the room's image. The host accepts only that name from the room and sends the
 * seller's chosen model, so a choice needs no new image. `tool` is the agent's own command, the only one that is let through.
 */
interface RoomProfile { readonly guest: string; readonly tool: string; readonly url: string }
export const acpProfiles = {
  grok: { guest: "grok-4.7", tool: "run_terminal_command", url: "https://api.x.ai/v1/chat/completions" },
  opencode: { guest: OPENCODE_GUEST_MODEL, tool: "bash", url: "https://opencode.ai/inference/openai/v1/chat/completions" },
  "opencode-go": { guest: OPENCODE_GUEST_MODEL, tool: "bash", url: "https://opencode.ai/inference/go/openai/v1/chat/completions" },
  dsh: { guest: dshJob.model, tool: dshJob.tool, url: DEEPSEEK_CHAT },
  hermes: { guest: HERMES_GUEST_MODEL, tool: "terminal", url: "https://inference-api.nousresearch.com/v1/chat/completions" },
  antigravity: { guest: geminiModel, tool: "run_command", url: "https://generativelanguage.googleapis.com/v1beta/models/" },
  "antigravity-business": { guest: geminiModel, tool: "run_command", url: "https://aiplatform.googleapis.com" },
} as const satisfies Record<AcpRoomAgent, RoomProfile>;

export function roomProfile(id: ModelRoomAgent): RoomProfile {
  return isPiRoomAgent(id) ? { guest: "paid", tool: "room_bash", url: piProfiles[id].url } : acpProfiles[id];
}

/** The model and effort of a job: the seller's choice, else what the agent starts with. */
export function jobChoice(id: ModelRoomAgent, choice?: PaidModelChoice, hermes?: HermesJobProfile | null): PaidModelChoice {
  // Hermes on DeepSeek runs the model that Hermes itself is set to. The list of Nous Portal has no say in it.
  if (hermes && hermes.provider !== "nous") return choice?.model.id === hermes.paid.id ? choice : { model: hermes.paid, effort: "none" };
  return choice ?? startingModels[id];
}

/** What the wallet goes by before it takes a job. It takes no first call of more than a million tokens. */
export const WALLET_CALL_TOKENS = 1_000_000;
const walletPrice = (id: ModelRoomAgent) => {
  const { baseTicks, inputTicksPerByte } = firstCall(id, startingModels[id]);
  return { baseTicks, inputTicksPerByte, tokenHold: roomBytes[id] + leastAnswer(startingModels[id]) };
};
export const acpFirstCallPrices: Record<AcpRoomAgent, ReturnType<typeof walletPrice> & { needsExpiry?: true }> = {
  grok: walletPrice("grok"), opencode: walletPrice("opencode"), "opencode-go": walletPrice("opencode-go"), dsh: walletPrice("dsh"),
  hermes: hermesFirstCallPrice(hermesJobProfile("nous", null)!), antigravity: walletPrice("antigravity"),
  "antigravity-business": { ...walletPrice("antigravity-business"), needsExpiry: true },
};
export const piFirstCallPrices = {
  "pi-openai": walletPrice("pi-openai"), "pi-anthropic": walletPrice("pi-anthropic"),
  "pi-opencode": walletPrice("pi-opencode"), "pi-opencode-go": walletPrice("pi-opencode-go"),
};

export function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}
export function count(v: unknown): v is number {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
}

export const fitsClaimTokenLimit = (id: ModelRoomAgent) =>
  (isPiRoomAgent(id) ? piFirstCallPrices[id] : acpFirstCallPrices[id]).tokenHold <= WALLET_CALL_TOKENS;
