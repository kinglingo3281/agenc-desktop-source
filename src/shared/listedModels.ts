import type { ListedModel } from "./types.js";

/** What the readers of providers' model lists share. A list is a stranger's text: every field is checked before it is kept. */

// Control and bidirectional formatting characters: a name that carries one is not shown, so a listing cannot reorder what a row reads.
const UNSAFE_NAME = /[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

export function listedName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim();
  return name.length > 0 && name.length <= 200 && !UNSAFE_NAME.test(name) ? name : undefined;
}

export function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * One row of an OpenAI-shaped `/models` answer. Most providers name the id only. Some say more: the window, by the names Core
 * reads (agenc-core llm/model-metadata.ts), and Mistral what the model can do. Null for a row without an id.
 */
export function openAiListedModel(value: unknown): ListedModel | null {
  const row = (value ?? {}) as Record<string, unknown>;
  if (typeof row.id !== "string" || row.id.length === 0) return null;
  const can = (typeof row.capabilities === "object" && row.capabilities !== null ? row.capabilities : {}) as Record<string, unknown>;
  const window = positiveInteger(row.context_length) ?? positiveInteger(row.context_window) ?? positiveInteger(row.max_context_length);
  return { model: row.id, detail: {
    ...(window !== undefined ? { contextWindow: window } : {}),
    ...(typeof can.function_calling === "boolean" ? { tools: can.function_calling } : {}),
    ...(typeof can.vision === "boolean" ? { vision: can.vision } : {}),
  } };
}
