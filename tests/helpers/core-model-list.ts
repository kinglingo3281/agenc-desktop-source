import { readFileSync } from "node:fs";

const { providers } = JSON.parse(readFileSync(new URL("../fixtures/core-model-list.json", import.meta.url), "utf8")) as
  { providers: Record<string, { defaultModel: string; models: { listed?: string[] } }> };

/** The models the pinned Core offers for a provider, sorted: what a list is held to instead of a count or names of today. */
export const coreModels = (provider: string): string[] => [...providers[provider]?.models.listed ?? []].sort();
export const coreDefault = (provider: string): string => providers[provider]!.defaultModel;
