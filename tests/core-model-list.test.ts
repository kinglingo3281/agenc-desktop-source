/**
 * Core's providers and models against the app's. `scripts/generate-reviewed-models.mjs` writes what the pinned Core has into
 * fixtures/core-model-list.json; with AGENC_CORE_SOURCE=/path/to/agenc-core (the pinned commit, installed) that file is
 * compared with Core itself. A difference on purpose stands with its reason in `LIST_DIFFERENCES` (modelCatalog.ts).
 */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { PROVIDER_KEY_SLOTS, PROVIDER_ENV_GROUPS } from "../src/main/providerEnvOverrides.js";
import { providerBalanceCapability } from "../src/shared/providerBalance.js";
import { CROSS_PROVIDER_SLUGS } from "../src/renderer/src/crossProviderSettings.js";
import { LIST_DIFFERENCES, MODEL_CATALOG, modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { PROVIDER_CATALOG, providerDataRetention } from "../src/renderer/src/providerCatalog.js";

interface CoreProvider {
  readonly name: string;
  readonly defaultModel: string;
  readonly keys: readonly string[];
  readonly models: { readonly listed?: readonly string[]; readonly local?: readonly string[]; readonly hidden?: readonly string[]; readonly noTools?: readonly string[] };
}
const root = fileURLToPath(new URL("..", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");
const core = JSON.parse(read("tests/fixtures/core-model-list.json")) as { sourceCommit: string; providers: Record<string, CoreProvider> };
const regenerate = "Run node scripts/generate-reviewed-models.mjs <agenc-core>/runtime --refresh-manifest, or write the reason into LIST_DIFFERENCES.";
const reason = (provider: string, model: string): string | undefined => LIST_DIFFERENCES[provider]?.[model];

/** What Core would offer and the app does not, and the other way round, each without a reason beside the list. */
function differences(offered: (provider: string) => readonly string[]): string[] {
  return Object.entries(core.providers).flatMap(([provider, { models }]) => {
    const wanted = [...models.listed ?? [], ...models.local ?? []], here = offered(provider);
    return [
      ...wanted.filter((model) => !here.includes(model) && !reason(provider, model)).map((model) => `${provider}: the app lacks ${model}`),
      ...here.filter((model) => !wanted.includes(model) && !reason(provider, model)).map((model) => `${provider}: only the app has ${model}`),
    ];
  });
}

afterEach(() => { vi.useRealTimers(); });

it("was written from the Core this app is built with", () => {
  expect(core.sourceCommit, regenerate).toBe(JSON.parse(read("packaging/private-core-source.json")).sourceCommit);
});

it("offers every model Core lists, and no other, unless a reason stands beside the list", () => {
  // A row goes by itself on the day its provider ends it, so the lists are compared on a day before any of that.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  expect(differences((provider) => modelsForProvider(provider).map((row) => row.model)), regenerate).toEqual([]);
});

it("names what is missing", () => {
  const [provider, { models }] = Object.entries(core.providers).find(([, entry]) => (entry.models.listed?.length ?? 0) > 1)!;
  const [missing] = models.listed!;
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
  expect(differences((id) => modelsForProvider(id).map((row) => row.model).filter((model) => id !== provider || model !== missing)))
    .toEqual([`${provider}: the app lacks ${missing}`]);
});

it.each(Object.entries(core.providers))("has everything a person needs for %s", (provider, { name, keys, models }) => {
  const card = PROVIDER_CATALOG.find((meta) => meta.id === provider);
  expect(card, `Settings > Providers has no card for ${name}`).toBeDefined();
  expect(MODEL_CATALOG[provider]?.length ?? 0, `${name} has no models`).toBeGreaterThan(provider in LIST_DIFFERENCES ? -1 : 0);
  expect(CROSS_PROVIDER_SLUGS.has(provider), `${name} cannot be chosen for sub-agents`).toBe(true);
  expect(providerDataRetention(provider), `${name} has no privacy row`).toBeDefined();
  expect(providerBalanceCapability(provider).note.length, `${name} says nothing about its balance`).toBeGreaterThan(0);
  if (keys.length === 0) return;
  // The key Core reads is the one the card saves, and it reaches a session.
  const group = PROVIDER_ENV_GROUPS.find((entry) => entry.provider === provider);
  for (const key of keys) {
    expect(PROVIDER_KEY_SLOTS.has(key), `${key} cannot be saved`).toBe(true);
    expect(group?.keys, `${key} does not reach a session`).toContain(key);
  }
  if (card!.envVar !== undefined) expect(card!.envVar).toBe(keys[0]);
  // A model that is only in Core and hidden there needs no word, and one without tool use neither.
  for (const model of [...models.hidden ?? [], ...models.noTools ?? []]) expect(modelsForProvider(provider).map((row) => row.model)).not.toContain(model);
});

it("keeps no reason for a difference that is none any more", () => {
  for (const [provider, reasons] of Object.entries(LIST_DIFFERENCES)) for (const [model, why] of Object.entries(reasons)) {
    const { listed = [], local = [] } = core.providers[provider]!.models;
    expect(why).toMatch(/\.$/u);
    expect([...listed, ...local].includes(model) && modelsForProvider(provider).some((row) => row.model === model) && !local.includes(model),
      `${provider}: ${model} is in both lists`).toBe(false);
  }
});

const coreSource = process.env.AGENC_CORE_SOURCE;
it.skipIf(!coreSource)("is what the pinned Core checkout has", () => {
  const copy = mkdtempSync(join(tmpdir(), "agenc-core-list-"));
  try {
    for (const path of ["scripts/generate-reviewed-models.mjs", "scripts/reviewed-models.json", "packaging/private-core-source.json"]) {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      copyFileSync(join(root, path), join(copy, path));
    }
    for (const path of ["src/shared", "tests/fixtures"]) mkdirSync(join(copy, path), { recursive: true });
    execFileSync(process.execPath, [join(copy, "scripts/generate-reviewed-models.mjs"), join(resolve(coreSource!), "runtime")], { stdio: "pipe", timeout: 60_000 });
    for (const path of ["tests/fixtures/core-model-list.json", "src/shared/reviewedModelMetadata.ts"]) expect(readFileSync(join(copy, path), "utf8"), path).toBe(read(path));
  } finally { rmSync(copy, { recursive: true, force: true }); }
}, 60_000);
