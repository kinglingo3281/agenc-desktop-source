import type { PaidModelChoice } from "../../../../shared/paidModels.js";
import { paidAgentProviders, type ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { vertexModelUrl } from "./businessGrant.js";
import { allowsDescription } from "./chat.js";
import { chatApi, type ChatProvider } from "./chatApi.js";
import { geminiApi } from "./geminiApi.js";
import type { HermesJobProfile } from "./hermesJob.js";
import { isGoogleAgent, roomProfile } from "./profiles.js";
import { responsesApi } from "./responsesApi.js";
import type { ProviderApi } from "./turns.js";

/** Who answers, in a failure's words. */
export const providerName = (id: ModelRoomAgent, hermes?: HermesJobProfile | null): string => hermes?.label ??
  ({ xai: "xAI", opencode: "OpenCode", nous: "Nous Portal", deepseek: "DeepSeek", gemini: "Google", vertex: "Google", openai: "OpenAI", anthropic: "Anthropic" })[paidAgentProviders[id]];

/** How the chosen model is asked with this agent's login. Null for one of the Messages API (messagesApi.ts), and for one that this version cannot ask. */
export function providerApi(id: ModelRoomAgent, choice: PaidModelChoice, login: { hermes?: HermesJobProfile | null; project?: string } = {}): ProviderApi | null {
  const { tool, url } = roomProfile(id), { model } = choice, description = allowsDescription(id);
  if (id === "pi-anthropic" || model.api === "messages") return null;
  if (isGoogleAgent(id)) {
    const business = id === "antigravity-business";
    if (business && !login.project) return null;
    return geminiApi(business ? vertexModelUrl(login.project!, model.id) : url + model.id, business, choice);
  }
  if (id === "pi-openai") return responsesApi(url, true, tool, description, choice);
  if (model.api === "responses") return responsesApi(url.replace(/\/chat\/completions$/, "/responses"), false, tool, description, choice);
  return chatApi((login.hermes?.provider ?? paidAgentProviders[id]) as ChatProvider, login.hermes?.url ?? url, tool, description, choice);
}
