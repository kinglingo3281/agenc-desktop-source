import { formerProvider } from "../../shared/formerProviders.js";
import { catalogModel, formatModelName, isModelUnavailable, modelsForProvider } from "./modelCatalog.js";
import { providerMeta } from "./providerCatalog.js";

/** A model id as the words of its line and its version: "claude-opus-4.8" is claude, opus and 4, 8. Dates count as neither. */
function lineAndVersion(id: string): { readonly line: string; readonly version: readonly number[] } {
  const words: string[] = [], version: number[] = [];
  for (const part of id.toLowerCase().split(/[-_:/]/u).filter(Boolean)) {
    const [, word, number] = /^([a-z]*)(\d+(?:\.\d+)*)$/u.exec(part) ?? [];
    if (number === undefined) words.push(part);
    else if (!/^\d{4,}$/u.test(number)) { if (word) words.push(word); version.push(...number.split(".").map(Number)); }
  }
  return { line: words.join(" "), version };
}

function newer(a: readonly number[], b: readonly number[]): number {
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The newest model of the same line that the provider offers, never an older one than the model it stands in for. */
export function sameLineModel(model: string, provider: string): string | undefined {
  const { line, version } = lineAndVersion(model);
  return modelsForProvider(provider).map((row) => ({ model: row.model, ...lineAndVersion(row.model) }))
    .filter((row) => row.line === line && newer(row.version, version) > 0)
    .sort((a, b) => newer(b.version, a.version))[0]?.model;
}

/** Why a chat's model is not offered any more, in one sentence, and the model to go on with. Null while it is offered. */
export function unofferedModel(model: string, provider: string | null, providerDefault: (provider: string) => string): {
  readonly text: string;
  readonly use?: { readonly model: string; readonly label: string };
} | null {
  if (!isModelUnavailable(model, provider)) return null;
  // Its provider is gone as a whole. No other one is offered: that would send the chat to somebody the person did not choose.
  const former = formerProvider(provider);
  if (former !== undefined) return { text: `AgenC no longer works with ${former}.` };
  const row = catalogModel(model, provider);
  const name = row?.label ?? formatModelName(model);
  const service = provider === null ? "Its provider" : providerMeta(provider)?.name ?? provider;
  const text = row?.noTools === true ? `${name} cannot use tools, and AgenC works with them.`
    : row?.retiresOn !== undefined
      ? `${service} retired ${name} on ${new Date(`${row.retiresOn}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}.`
      : `${service} no longer serves ${name}.`;
  // What the provider names comes first, then the newest model of the same line.
  const named = provider === null ? undefined : modelsForProvider(provider).find((entry) => entry.model === row?.replacedBy)?.model;
  const next = provider === null ? "" : named ?? sameLineModel(model, provider) ?? providerDefault(provider);
  return { text, ...(next !== "" && next !== model ? { use: { model: next, label: catalogModel(next, provider)?.label ?? formatModelName(next) } } : {}) };
}
