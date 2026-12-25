/**
 * What an OpenRouter row in a model picker says about its model, and whether
 * it can be picked.
 *
 * The tags are Core's, in Core's order (agenc-core runtime/src/commands/
 * model-capability-tags.ts, `modelCapabilityTags`): vision, thinking, tools
 * or no tools (OpenRouter rows say either), free, and "retires <date>" or
 * "retired <date>". A live row reads them from OpenRouter's listing
 * (main/openrouter-model-discovery.ts). A bundled row, shown while the
 * listing cannot be read, reads them from its reviewed Core row: every one
 * takes tools (the generator refuses the others), and thinking shows only
 * where Desktop has the model's effort dial.
 *
 * A row cannot be picked when every turn on its model would be refused:
 * - "no tools": an AgenC chat sends its tools on every turn, and Core's
 *   OpenRouter route asks OpenRouter to honour every request parameter
 *   (`provider.require_parameters`, llm/providers/openrouter/index.ts), so
 *   OpenRouter refuses such a model before anything is generated
 *   (`unsupported-parameters` in llm/providers/openrouter/data-policy.ts).
 *   Core's own sub-agents refuse such a model too (agents/v2/spawn.ts).
 * - "no zdr": while requests ask for zero data retention and no
 *   zero-retention endpoint serves the model, OpenRouter refuses it. Core's
 *   picker refuses the pick with the reason (commands/providers-hub.tsx).
 * - "batch only": the listing serves it only through OpenRouter's batch API,
 *   and Core's OpenRouter route calls chat completions.
 * The row stays listed with its reason, so the person sees every model
 * OpenRouter offers and why some of them cannot hold a chat.
 */
import type { LocalModelDetail } from "../../shared/types.js";
import { notKnownYet } from "./liveModels.js";
import { catalogModel } from "./modelCatalog.js";

export interface PickerRowBlock {
  /** The chip, lowercase. */
  readonly tag: string;
  /** One plain sentence: why the row cannot be picked. */
  readonly reason: string;
}

export interface PickerRowFacts {
  /** Core's capability tags, in Core's order. */
  readonly tags: readonly string[];
  /** Why the row cannot be picked, most telling first. Empty when it can. */
  readonly blocks: readonly PickerRowBlock[];
}

export const NO_TOOLS_REASON =
  "Takes no tools, and every AgenC turn uses them, so OpenRouter refuses it.";
export const NO_ZDR_REASON =
  "No zero-retention endpoint serves this model. To use it, turn off Zero data retention on the OpenRouter card in Settings.";
export const BATCH_ONLY_REASON =
  "OpenRouter serves this model only through its batch API, not in a chat.";

const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** Core: `isModelRetired` (llm/registry/model-retirement.ts), from the first UTC instant of the day. */
function retired(retiresOn: string, now: number): boolean {
  if (!CALENDAR_DATE.test(retiresOn)) return false;
  const start = Date.parse(`${retiresOn}T00:00:00.000Z`);
  return !Number.isNaN(start) && start <= now;
}

/**
 * The facts for one picker row, or null when the provider is not OpenRouter
 * or nothing is known about the id (a typed id the listing does not have).
 */
export function openRouterRowFacts(
  providerId: string | null | undefined,
  row: { readonly id: string; readonly detail?: LocalModelDetail | undefined },
  now: number = Date.now(),
): PickerRowFacts | null {
  if (providerId?.trim().toLowerCase() !== "openrouter") return null;
  const live = row.detail?.tools !== undefined ? row.detail : undefined;
  const bundled = live === undefined ? catalogModel(row.id, "openrouter") : null;
  if (live === undefined && bundled === null) return null;
  const vision = live !== undefined ? live.vision === true : bundled?.vision === true;
  const thinking = live !== undefined ? live.thinking === true : (bundled?.efforts?.length ?? 0) > 0;
  const tools = live !== undefined ? live.tools === true : true;
  const free = live !== undefined ? live.free === true : row.id.endsWith(":free");
  const retiresOn = live !== undefined ? live.retiresOn : bundled?.retiresOn;
  const tags = [
    ...(vision ? ["vision"] : []),
    ...(thinking ? ["thinking"] : []),
    tools ? "tools" : "no tools",
    ...(free ? ["free"] : []),
    ...(retiresOn !== undefined ? [`${retired(retiresOn, now) ? "retired" : "retires"} ${retiresOn}`] : []),
  ];
  const blocks: PickerRowBlock[] = [
    ...(live?.chat === false ? [{ tag: "batch only", reason: BATCH_ONLY_REASON }] : []),
    ...(!tools ? [{ tag: "no tools", reason: NO_TOOLS_REASON }] : []),
    ...(live?.zeroRetention === false ? [{ tag: "no zdr", reason: NO_ZDR_REASON }] : []),
  ];
  return { tags, blocks };
}

/** The listed models a chat can run on, for the places that take one without showing a row that could say why not. */
export function pickableModels(
  providerId: string,
  models: readonly string[],
  details?: Readonly<Record<string, LocalModelDetail>>,
): readonly string[] {
  return models.filter((id) => (openRouterRowFacts(providerId, { id, detail: details?.[id] })?.blocks.length ?? 0) === 0);
}

/** The row's one line of tags: what stops it first, then Core's tags. */
export function openRouterRowTagLine(facts: PickerRowFacts): string {
  const blocked = facts.blocks.map((block) => block.tag);
  return [...blocked, ...facts.tags.filter((tag) => !blocked.includes(tag))].join(" · ");
}

/** A picker row as the chat picker's model list draws it (ModelEffortPill). */
export function pickerMenuOption(
  providerId: string | null | undefined,
  row: { readonly id: string; readonly label: string; readonly detail?: LocalModelDetail | undefined },
): { readonly value: string; readonly label: string; readonly note?: string; readonly blocked?: string } {
  const facts = openRouterRowFacts(providerId, row);
  if (facts === null) {
    const note = notKnownYet(providerId, row.id, row.detail);
    return { value: row.id, label: row.label, ...(note !== null ? { note } : {}) };
  }
  const block = facts.blocks[0];
  return {
    value: row.id,
    label: row.label,
    note: openRouterRowTagLine(facts),
    ...(block !== undefined ? { blocked: block.reason } : {}),
  };
}
