// Regenerate the picker's rows from Core, and the list of what Core has that tests/core-model-list.test.ts holds the app to.
// Usage: node scripts/generate-reviewed-models.mjs /path/to/agenc-core/runtime [--refresh-manifest] [provider ...]
// After a new Core pin: `--refresh-manifest` without a provider takes over every provider's current list.
// Add only provider/model IDs confirmed by official live evidence to the manifest.
import { execFileSync, spawnSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

if (!process.argv[2]) throw new Error("Pass the Core runtime source directory.");
const runtime = resolve(process.argv[2]);
// Core's modules load from their own files through the checkout's tsx, as
// Desktop's Core source test runs them (tests/mcp-core-roundtrip.test.ts), so
// createRequire and Core's module-relative data files work as they do in Core.
// A bundle imported from a data: URL has no file location for either.
if (process.env.AGENC_REVIEWED_MODELS_LOADER !== "tsx") {
  let loader;
  try {
    loader = createRequire(join(runtime, "package.json")).resolve("tsx");
  } catch {
    throw new Error("The Core checkout has no tsx: install its dependencies first.");
  }
  const worker = spawnSync(process.execPath, ["--import", pathToFileURL(loader).href, fileURLToPath(import.meta.url), ...process.argv.slice(2)], {
    stdio: "inherit",
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      ...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
      TSX_TSCONFIG_PATH: join(runtime, "tsconfig.json"),
      AGENC_REVIEWED_MODELS_LOADER: "tsx",
    },
  });
  if (worker.error) throw worker.error;
  process.exit(worker.status ?? 1);
}
const sourceCommit = execFileSync("git", ["-C", runtime, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const pin = JSON.parse(await readFile(new URL("../packaging/private-core-source.json", import.meta.url), "utf8"));
if (sourceCommit !== pin.sourceCommit) {
  throw new Error("Reviewed model metadata must come from the pinned Core commit.");
}
const manifest = JSON.parse(await readFile(new URL("./reviewed-models.json", import.meta.url), "utf8"));
const refreshManifest = process.argv.includes("--refresh-manifest");
const selected = process.argv.slice(3).filter(value => value !== "--refresh-manifest");
for (const provider of selected) {
  if (!refreshManifest && !Object.hasOwn(manifest, provider)) throw new Error(`Provider ${provider} is not in the reviewed manifest.`);
}
const core = path => import(pathToFileURL(join(runtime, path)).href);
const [{ REGISTERED_MODEL_CATALOG, resolveRegisteredModelCatalogEntry }, { resolveReasoningEffort },
  { BUILT_IN_PROVIDER_DEFINITIONS, BUILT_IN_PROVIDER_MODEL_CATALOG, providerLocalModelIdFromCatalog }, { anthropicSupportsFastMode }] = await Promise.all([
  core("src/llm/registry/model-catalog.ts"),
  core("src/llm/reasoning-effort.ts"),
  core("src/llm/registry/provider-info.ts"),
  core("src/llm/providers/anthropic/fast-mode.ts"),
]);
// Rows that carry an end date and nothing else stand outside Core's catalog, in tables beside their provider's models.
const tables = (await readdir(join(runtime, "src/llm/registry"))).filter(name => name.endsWith("-models.ts")).sort();
const datedRows = (await Promise.all(tables.map(name => core(`src/llm/registry/${name}`)))).flatMap(table => Object.values(table))
  .filter(Array.isArray).flat().filter(row => row?.visibility === "none" && row.retiresOn !== undefined);
// A local server runs whatever is loaded on it: Core's one name for it stands for that, and is no model of a list.
const LOCAL_SERVERS = new Set(["ollama", "lmstudio", "openai-compatible"]);
/** Core's own row for exactly this provider and id. A few ids it lists have none: all of Copilot's and some of NVIDIA's. */
const ownRow = (provider, model) => {
  const entry = resolveRegisteredModelCatalogEntry({ provider, model });
  return entry?.provider === provider && entry.model === model ? entry : undefined;
};
/** The ids Core lists for a provider, as its API takes them. */
const listed = provider => BUILT_IN_PROVIDER_MODEL_CATALOG[provider].map(model => providerLocalModelIdFromCatalog(provider, model));
if (refreshManifest) {
  for (const provider of selected.length > 0 ? selected : Object.keys(BUILT_IN_PROVIDER_DEFINITIONS)) {
    if (!BUILT_IN_PROVIDER_MODEL_CATALOG[provider]) throw new Error(`Unknown Core provider ${provider}.`);
    if (LOCAL_SERVERS.has(provider)) continue;
    // Generation refuses a row without tool use, so the manifest leaves it out.
    const wanted = listed(provider).filter(model => {
      const entry = ownRow(provider, model);
      return entry === undefined || (entry.visibility === "list" && entry.supportsToolUse === true);
    });
    // The reviewed order stays, and a new id goes behind the one it follows in Core. Core's default leads a new provider.
    const before = manifest[provider], first = BUILT_IN_PROVIDER_DEFINITIONS[provider].defaultModel;
    const order = (before ?? []).filter(model => wanted.includes(model));
    wanted.forEach((model, index) => {
      if (!order.includes(model)) order.splice(index === 0 ? 0 : order.indexOf(wanted[index - 1]) + 1, 0, model);
    });
    if (before === undefined && order.includes(first)) order.unshift(...order.splice(order.indexOf(first), 1));
    manifest[provider] = order;
  }
  await writeFile(new URL("./reviewed-models.json", import.meta.url), JSON.stringify(manifest, null, 2) + "\n");
}
const output = new URL("../src/shared/reviewedModelMetadata.ts", import.meta.url);
let metadata = {};
if (selected.length > 0) {
  // Each focused Core branch can regenerate its own providers. Other rows
  // retain their previous reviewed metadata until their branch is integrated.
  const existing = await readFile(output, "utf8");
  if (!existing.includes(`// Core source commit: ${sourceCommit}\n`)) {
    throw new Error("Core pin changed: regenerate all providers before a focused refresh.");
  }
  const json = existing.match(/export const REVIEWED_MODEL_METADATA = ([\s\S]*?) as const;\n/)?.[1];
  if (json === undefined) throw new Error("Cannot parse the existing generated metadata.");
  metadata = JSON.parse(json);
}
for (const [provider, models] of Object.entries(manifest)) {
  if (selected.length > 0 && !selected.includes(provider)) continue;
  metadata[provider] = {};
  for (const model of models) {
    const entry = ownRow(provider, model);
    if (entry === undefined && listed(provider).includes(model)) {
      // Core lists the id and says nothing else about it, so the row claims nothing either. Its id stands for its name.
      const effort = resolveReasoningEffort({ provider, model });
      metadata[provider][model] = { model, label: model, contextWindow: null, efforts: effort.acceptsChatEffort ? effort.levels : [], listedOnly: true };
      continue;
    }
    if (entry?.visibility !== "list") {
      throw new Error(`Core must contain a public catalog entry for ${provider}/${model}.`);
    }
    // An AgenC chat calls tools on every turn, so a reviewed row must take them.
    if (entry.supportsToolUse !== true) {
      throw new Error(`Core does not give ${provider}/${model} tool use.`);
    }
    const speedTiers = provider === "anthropic" && anthropicSupportsFastMode(model)
      ? [...new Set([...entry.additionalSpeedTiers, "fast"])] : entry.additionalSpeedTiers;
    // A reviewed effort enum must also have a working provider wire contract.
    // OpenRouter used to discard the control; do not show an ineffective dial.
    const exposeEffort = provider !== "openrouter" || resolveReasoningEffort({ provider, model }).acceptsChatEffort;
    metadata[provider][model] = {
      model: entry.model,
      label: entry.displayName,
      contextWindow: entry.contextWindow ?? null,
      ...(entry.maxOutputTokens !== undefined ? { maxOutputTokens: entry.maxOutputTokens } : {}),
      ...(entry.maxOutputTokensUpperLimit !== undefined ? { maxOutputTokensUpperLimit: entry.maxOutputTokensUpperLimit } : {}),
      ...(exposeEffort ? { efforts: entry.supportedReasoningLevels } : {}),
      ...(exposeEffort && entry.defaultReasoningLevel !== undefined ? { defaultEffort: entry.defaultReasoningLevel } : {}),
      vision: entry.inputModalities.includes("image"),
      ...(speedTiers.length > 0 ? { speedTiers } : {}),
      // The provider's announced end (Core refuses the model from that day on).
      ...(entry.retiresOn !== undefined ? { retiresOn: entry.retiresOn } : {}),
    };
  }
}
// What Core has and nobody is offered. A chat or a saved choice can still name one, and then the app says why.
const unoffered = {};
for (const entry of [...REGISTERED_MODEL_CATALOG, ...datedRows]) {
  const ended = entry.visibility !== "list" && entry.retiresOn !== undefined;
  if (!ended && entry.supportsToolUse === true) continue;
  (unoffered[entry.provider] ??= {})[entry.model] = { model: entry.model, label: entry.displayName,
    ...(ended ? { unavailable: true, retiresOn: entry.retiresOn } : {}), ...(entry.supportsToolUse === true ? {} : { noTools: true }),
    ...(entry.replacedBy !== undefined ? { replacedBy: entry.replacedBy } : {}) };
}
const hash = createHash("sha256").update(JSON.stringify([metadata, unoffered])).digest("hex");
await writeFile(output,
  `// Generated by scripts/generate-reviewed-models.mjs from reviewed Core catalog entries.\n// Core source commit: ${sourceCommit}\n// Metadata SHA-256: ${hash}\n// Output reservations and upper limits retain Core's existing field meanings.\nexport const REVIEWED_MODEL_METADATA = ${JSON.stringify(metadata, null, 2)} as const;\n` +
  `// Never offered: ended by their provider (\`unavailable\`), or without tool use, which every AgenC turn needs (\`noTools\`).\nexport const UNOFFERED_MODEL_METADATA = ${JSON.stringify(unoffered, null, 2)} as const;\n`);

// Everything Core has, for the test that compares it with what the app offers. One line for a provider's models of a kind.
const kind = (provider, model) => {
  const entry = ownRow(provider, model);
  return LOCAL_SERVERS.has(provider) ? "local" : entry === undefined ? "listed" : entry.visibility !== "list" ? "hidden"
    : entry.supportsToolUse !== true ? "noTools" : "listed";
};
const providers = Object.fromEntries(Object.entries(BUILT_IN_PROVIDER_DEFINITIONS).map(([provider, definition]) => {
  const models = {};
  for (const model of listed(provider)) (models[kind(provider, model)] ??= []).push(model);
  const key = definition.credentials;
  return [provider, { name: definition.name, defaultModel: definition.defaultModel, baseURL: definition.baseURL,
    keys: key.kind === "api-key" ? key.apiKey.envVars : key.kind === "aws-sigv4" ? key.accessKeyId.envVars : [], models }];
}));
await writeFile(new URL("../tests/fixtures/core-model-list.json", import.meta.url), JSON.stringify({ sourceCommit, providers }, null, 1) + "\n");
