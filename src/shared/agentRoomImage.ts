import { isPiRoomAgent } from "./piRoomAgents.js";
import type { PaidRoomAgent } from "./paidRoomAgents.js";

export const imageGroups = {
  "claude-code": "claude-code",
  codex: "codex",
  grok: "acp",
  opencode: "acp",
  hermes: "acp",
  antigravity: "acp",
  pi: "pi",
  dsh: "dsh",
} as const;
export type AgentImageId = keyof typeof imageGroups;
export type ImageGroup = (typeof imageGroups)[AgentImageId];
export type ImageAction = "download" | "cancel" | "remove";
export const isAgentImageId = (id: unknown): id is AgentImageId =>
  typeof id === "string" && Object.hasOwn(imageGroups, id);

export function imageId(agent: PaidRoomAgent): AgentImageId {
  if (isPiRoomAgent(agent)) return "pi";
  if (agent === "codex-api" || agent === "codex-plan") return "codex";
  if (agent === "opencode-go") return "opencode";
  if (agent === "antigravity-business") return "antigravity";
  return agent;
}

export interface ImageProgress {
  phase: "base" | "downloading" | "checking" | "removing";
  received: number;
  total: number;
}
export interface AgentImageView {
  id: AgentImageId;
  group: ImageGroup;
  name: string;
  installed: boolean;
  /** The one installed works, and there is a newer one to download. */
  newer?: true;
  hasFiles?: boolean;
  partialBase?: boolean;
  bytes: number;
  have: number;
  progress?: ImageProgress;
  error?: string;
}

export function imageGroupOf(agent: PaidRoomAgent): ImageGroup {
  return imageGroups[imageId(agent)];
}
