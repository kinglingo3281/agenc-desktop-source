/** What scripts/generate-reviewed-models.mjs takes from Core, on an invented one: its rows, and every table of rows that only carry an end date. */
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";

let folder: string;
const write = (path: string, text: string): void => { mkdirSync(dirname(join(folder, path)), { recursive: true }); writeFileSync(join(folder, path), text); };
const generated = (name: string): Record<string, Record<string, unknown>> =>
  JSON.parse(readFileSync(join(folder, "app/src/shared/reviewedModelMetadata.ts"), "utf8").match(new RegExp(`export const ${name} = ([\\s\\S]*?) as const;\n`, "u"))![1]!);

beforeAll(() => {
  folder = mkdtempSync(join(tmpdir(), "agenc-invented-core-"));
  const core = "core/runtime/src/llm";
  write(`${core}/registry/model-catalog.ts`, `
    const row = (model, more) => ({ provider: "one", model, displayName: model, contextWindow: 1000, inputModalities: ["text"], supportsToolUse: true,
      supportedReasoningLevels: [], additionalSpeedTiers: [], visibility: "list", ...more });
    export const REGISTERED_MODEL_CATALOG = [row("a-2"), row("a-3"), row("mute-1", { supportsToolUse: false }), row("a-1", { visibility: "none", retiresOn: "2026-01-02" })];
    export const resolveRegisteredModelCatalogEntry = ({ provider, model }) => REGISTERED_MODEL_CATALOG.find((entry) => entry.provider === provider && entry.model === model);`);
  write(`${core}/reasoning-effort.ts`, "export const resolveReasoningEffort = () => ({ acceptsChatEffort: false, levels: [] });");
  write(`${core}/providers/anthropic/fast-mode.ts`, "export const anthropicSupportsFastMode = () => false;");
  write(`${core}/registry/provider-info.ts`, `
    export const BUILT_IN_PROVIDER_DEFINITIONS = { one: { name: "One", defaultModel: "a-3", baseURL: "https://one.test", credentials: { kind: "api-key", apiKey: { envVars: ["ONE_KEY"] } } } };
    export const BUILT_IN_PROVIDER_MODEL_CATALOG = { one: ["a-2", "a-3", "mute-1", "a-4"] };
    export const providerLocalModelIdFromCatalog = (provider, model) => model;`);
  // A table nobody has heard of here, beside the models of its provider.
  write(`${core}/registry/one-models.ts`, `
    export const ONE_IDS = ["a-2"];
    export const ONE_GONE = [{ provider: "one", model: "a-0", displayName: "a-0", supportsToolUse: true, visibility: "none", retiresOn: "2025-06-07", replacedBy: "a-3" }];`);
  const git = (...args: string[]): string => execFileSync("git", ["-C", join(folder, "core"), "-c", "user.name=test", "-c", "user.email=test@localhost", ...args], { encoding: "utf8" });
  git("init", "-q"); git("add", "."); git("commit", "-q", "-m", "invented");
  write("app/packaging/private-core-source.json", JSON.stringify({ sourceCommit: git("rev-parse", "HEAD").trim() }));
  write("app/scripts/reviewed-models.json", "{}");
  for (const path of ["app/src/shared", "app/tests/fixtures"]) mkdirSync(join(folder, path), { recursive: true });
  copyFileSync(fileURLToPath(new URL("../scripts/generate-reviewed-models.mjs", import.meta.url)), join(folder, "app/scripts/generate-reviewed-models.mjs"));
  // The invented modules are plain JavaScript, so Node loads them without Core's own loader.
  execFileSync(process.execPath, [join(folder, "app/scripts/generate-reviewed-models.mjs"), join(folder, "core/runtime"), "--refresh-manifest"],
    { env: { ...process.env, AGENC_REVIEWED_MODELS_LOADER: "tsx" }, stdio: "pipe" });
}, 60_000);
afterAll(() => { rmSync(folder, { recursive: true, force: true }); });

it("offers what Core lists, its default first, and claims nothing about an id without a row", () => {
  const { one } = generated("REVIEWED_MODEL_METADATA");
  expect(Object.keys(one!)).toEqual(["a-3", "a-2", "a-4"]);
  expect(one!["a-4"]).toEqual({ model: "a-4", label: "a-4", contextWindow: null, efforts: [], listedOnly: true });
});

it("keeps what nobody is offered: without tools, ended in the catalog, and ended in any table of its own", () => {
  expect(generated("UNOFFERED_MODEL_METADATA").one).toEqual({
    "mute-1": { model: "mute-1", label: "mute-1", noTools: true },
    "a-1": { model: "a-1", label: "a-1", unavailable: true, retiresOn: "2026-01-02" },
    "a-0": { model: "a-0", label: "a-0", unavailable: true, retiresOn: "2025-06-07", replacedBy: "a-3" },
  });
});
