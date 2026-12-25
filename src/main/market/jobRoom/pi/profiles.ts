import type { PiRoomAgent } from "../../../../shared/piRoomAgents.js";

export const piProfiles = {
  "pi-openai": { url: "https://api.openai.com/v1/responses" },
  "pi-anthropic": { url: "https://api.anthropic.com/v1/messages" },
  "pi-opencode": { url: "https://opencode.ai/inference/openai/v1/chat/completions" },
  "pi-opencode-go": { url: "https://opencode.ai/inference/go/openai/v1/chat/completions" },
} as const satisfies Record<PiRoomAgent, { url: string }>;

export function piApiKey(id: PiRoomAgent, key: string): boolean {
  if (!/^[A-Za-z0-9_~-]{16,8192}$/.test(key)) return false;
  return id === "pi-anthropic" ? key.startsWith("sk-ant-api") : !key.startsWith("sk-ant-");
}
