// What the wallet and the rooms count with (`paidModels.ts`) and what AgenC Core does a chat or a paid job with (its own
// rows, generated from Core) say the same about a model: the same efforts, the same default, and limits that Core has too.
import { expect, it } from "vitest";
import { modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { reviewedModels, type PaidModel } from "../src/shared/paidModels.js";

const CORE = { anthropic: "anthropic", openai: "openai", xai: "grok", gemini: "gemini", deepseek: "deepseek" } as const satisfies Record<keyof typeof reviewedModels, string>;
/** Core lists a model by its name where paid jobs name the version of a day. */
const listed = (id: string): string => id.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
/** What a connected agent can choose and Core cannot. */
const NOT_IN_CORE: Readonly<Record<string, string>> = {
  // xAI's model page lists it, its reasoning guide does not: Core waits until somebody has asked xAI.
  "grok-4.3": "xhigh",
  // Core has no switch for DeepSeek's thinking.
  "deepseek-v4-pro": "none", "deepseek-flash": "none",
};

const rows = (Object.keys(CORE) as (keyof typeof CORE)[]).flatMap(provider =>
  (reviewedModels[provider] as readonly PaidModel[]).map(model => [CORE[provider], model.id, model] as const));

it.each(rows)("%s %s is the same model in Core", (provider, id, model) => {
  const row = modelsForProvider(provider).find(entry => entry.model === listed(id))!;
  expect(row).toBeDefined();
  expect(row.efforts).toEqual(model.efforts.filter(effort => effort !== NOT_IN_CORE[id]));
  // Core names no default where the provider's page did not when its row was written, and one of its own for GPT-5.4 mini,
  // which does not think when nobody asks for it.
  if (row.defaultEffort !== undefined && id === listed(id)) expect(row.defaultEffort).toBe(model.effort);
  const output = row.maxOutputTokensUpperLimit ?? row.maxOutputTokens;
  if (output !== undefined) expect(model.output).toBeLessThanOrEqual(output);
  if (row.contextWindow !== null && id === listed(id)) expect(model.context).toBeLessThanOrEqual(row.contextWindow);
});
