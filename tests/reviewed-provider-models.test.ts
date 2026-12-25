import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import { catalogContextWindow, catalogVision, isModelUnavailable, modelsForProvider } from "../src/renderer/src/modelCatalog.js";

describe("reviewed provider picker rows", () => {
  it("offers the full reviewed OpenRouter tool-model list with its existing default", () => {
    // The listing's day: no row has reached OpenRouter's end date yet.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-20T12:00:00Z") });
    const rows = modelsForProvider("openrouter");
    vi.useRealTimers();
    expect(rows.map(row => row.model).sort()).toEqual(coreModels("openrouter"));
    expect(new Set(rows.map(row => row.model)).size).toBe(rows.length);
    expect(rows[0]?.model).toBe("x-ai/grok-4.5");
    expect(rows.map(row => row.model)).toEqual(Object.keys(REVIEWED_MODEL_METADATA.openrouter));
    expect(rows.some(row => row.model === "poolside/laguna-m.1:free")).toBe(false);
    expect(catalogContextWindow("openai/gpt-oss-120b", "openrouter")).toBe(131_072);
  });
  it("replaces retired shared Groq rows and keeps scoped Qwen capabilities", () => {
    expect(modelsForProvider("groq").map(row => row.model).sort()).toEqual(coreModels("groq"));
    expect(catalogVision("qwen/qwen3.8-27b", "groq")).toBe(true);
    expect(catalogVision("qwen/qwen3.8-27b", "openai")).toBeNull();
  });
  it("exposes the documented Copilot IDs", () => {
    for (const model of ["gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "claude-opus-5.5"]) {
      expect(modelsForProvider("github").some(row => row.model === model)).toBe(true);
    }
  });
});

it("keeps new native models scoped to the verified billing route", () => {
  for (const model of ["qwen3.8-27b", "qwen3.8-2.4t-a95b", "qwen3.8-omni-flash"]) {
    expect(modelsForProvider("qwen").some(row => row.model === model)).toBe(true);
    expect(modelsForProvider("qwen-token-plan").some(row => row.model === model)).toBe(false);
  }
  expect(modelsForProvider("zai").some(row => row.model === "glm-5.3-flashx")).toBe(true);
  expect(modelsForProvider("zai-coding-plan").some(row => row.model === "glm-5.3-flashx")).toBe(false);
  expect(modelsForProvider("mistral").map(row => row.model).sort()).toEqual(coreModels("mistral"));
  expect(modelsForProvider("mistral").find(row => row.model === "labs-leanstral-1-5")?.maxOutputTokens).toBeUndefined();
  expect(modelsForProvider("mistral").find(row => row.model === "mistral-large-latest")).toMatchObject({
    contextWindow: 1_048_576, maxOutputTokens: 65_536, maxOutputTokensUpperLimit: 262_144, efforts: ["low", "medium", "high"], vision: true,
  });
  for (const model of ["zai-glm-5-3", "zai-glm-5-2"]) {
    const row = modelsForProvider("mistral").find(entry => entry.model === model);
    expect(row).toMatchObject({ contextWindow: null, vision: false });
    expect(row?.maxOutputTokens).toBeUndefined();
    expect(row?.maxOutputTokensUpperLimit).toBeUndefined();
  }
  expect(modelsForProvider("mistral")[0]?.model).toBe("mistral-large-4-0");
});

it("adds current native models without granting ChatGPT subscription access", () => {
  const platform = modelsForProvider("openai");
  // Core's OpenAI default leads.
  expect(platform[0]?.model).toBe("gpt-6.2-astra");
  expect(platform.find(row => row.model === "gpt-5.5-pro")).toMatchObject({
    contextWindow: 1_050_000, maxOutputTokens: 128_000,
    efforts: ["medium", "high", "xhigh"],
  });
  const subscription = modelsForProvider("openai", { chatgptOnly: true });
  expect(subscription.some(row => row.model === "gpt-5.5-pro")).toBe(false);
  expect(subscription.some(row => row.model === "gpt-5.3-codex-spark")).toBe(true);
  expect(platform.some(row => row.model === "codex-auto-review")).toBe(false);
  expect(modelsForProvider("gemini")[0]?.model).toBe("gemini-3.8-flash");
  expect(modelsForProvider("gemini").find(row => row.model === "gemma-4-31b-it")).toMatchObject({
    contextWindow: 262_144, maxOutputTokens: 32_768, efforts: ["minimal", "high"],
  });
  // NVIDIA ends Muse Glimmer 30B on 2026-12-25; Core names the day and offers it no more.
  expect(modelsForProvider("nvidia-nim").some(row => row.model === "meta/muse-glimmer-30b")).toBe(false);
  // NVIDIA retired Kimi K3 on 2026-10-15; Core keeps its row for old sessions only.
  expect(Object.hasOwn(REVIEWED_MODEL_METADATA["nvidia-nim"], "moonshotai/kimi-k3")).toBe(false);
});

it("offers the models Core 0.19.38 added, each with Core's own contract", () => {
  for (const [provider, model, label] of [
    ["openai", "gpt-6.2-astra", "GPT-6.2 Astra"], ["openai", "gpt-6.2-sol", "GPT-6.2 Sol"], ["openai", "gpt-6.1-terra", "GPT-6.1 Terra"],
    ["gemini", "gemini-4-carbon", "Gemini 4 Carbon"], ["gemini", "gemini-4-neon", "Gemini 4 Neon"], ["gemini", "gemini-helium", "Gemini Helium"], ["gemini", "gemini-4-hydrogen", "Gemini 4 Hydrogen"],
    ["qwen", "qwen4-max", "Qwen4 Max"], ["qwen-token-plan", "qwen4-max", "Qwen4 Max"],
  ] as const) {
    const row = modelsForProvider(provider).find(entry => entry.model === model);
    expect(row?.label).toBe(label);
    expect(row?.vision).toBe(true);
    expect(row?.efforts?.length).toBeGreaterThan(0);
  }
  // Google answers it with Carbon since 2026-12-15.
  expect(modelsForProvider("gemini").some(row => row.model === "gemini-4-argon")).toBe(false);
  expect(modelsForProvider("qwen")[1]?.model).toBe("qwen4-max");
  for (const model of [
    "openai/gpt-6.1-terra-pro", "openai/gpt-6.1-terra", "openai/gpt-6.1-sol-pro", "anthropic/claude-haiku-5.5",
    "google/gemini-4-argon", "mistralai/mistral-large-4-0", "deepseek/deepseek-v4.1-flash-1017",
    "meta/muse-spark-open", "meta/muse-wonder", "nvidia/nemotron-3.5-super-vl", "nvidia/nemotron-3.5-super-vl:free",
    "inclusionai/ling-3.1-flash", "liquid/lfm-2.5-24b-a2b",
    "reflection/beam-1.0-501b-a23b", "elorian/glimpse", "typesafe/jev-router", "openrouter/pareto-code",
  ]) {
    expect(modelsForProvider("openrouter").filter(row => row.model === model)).toHaveLength(1);
  }
  // OpenRouter stopped listing these by 2026-11-20; Core refuses them with a date.
  for (const model of ["minimax/minimax-m3.1-flash:free", "inception/mercury-3", "xingchen-agi/xing4.0-29b-a4b:free", "x-ai/grok-build-0.1"]) {
    expect(modelsForProvider("openrouter").some(row => row.model === model)).toBe(false);
  }
  // OpenRouter dates google/gemini-3.7-flash 2027-01-28: offered until then, not from that day on.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-27T23:59:59Z") });
  expect(modelsForProvider("openrouter").some(row => row.model === "google/gemini-3.7-flash")).toBe(true);
  vi.setSystemTime(new Date("2027-01-28T00:00:00Z"));
  expect(modelsForProvider("openrouter").some(row => row.model === "google/gemini-3.7-flash")).toBe(false);
  expect(isModelUnavailable("google/gemini-3.7-flash", "openrouter")).toBe(true);
  vi.useRealTimers();
  // Added by OpenRouter since, with the listing's own limits.
  for (const model of ["openai/gpt-6.2-astra", "openai/gpt-6.2-sol-pro", "anthropic/claude-fable-5.2", "google/gemini-4-neon", "qwen/qwen4-max", "moonshotai/kimi-k3.1-pro"]) {
    expect(modelsForProvider("openrouter").find(row => row.model === model)).toMatchObject({ vision: true });
  }
  expect(catalogContextWindow("o3", "openai")).toBe(200000);
  expect(catalogVision("o3", "openai")).toBe(true);
});

it("stops offering the models OpenAI shuts down on 2026-12-11, on that day", () => {
  // developers.openai.com/api/docs/deprecations: gpt-5, gpt-5-mini, gpt-5-nano,
  // gpt-5-pro, o3 and o3-pro shut down on 2026-12-11; Core's rows carry the date.
  const shutDown = ["gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-pro", "o3", "o3-pro"];
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T23:59:59Z") });
  try {
    const offered = modelsForProvider("openai").map(row => row.model);
    for (const model of shutDown) {
      expect(offered, model).toContain(model);
      expect(isModelUnavailable(model, "openai"), model).toBe(false);
    }
    vi.setSystemTime(new Date("2026-12-11T00:00:00Z"));
    const after = modelsForProvider("openai").map(row => row.model);
    for (const model of shutDown) {
      expect(after, model).not.toContain(model);
      // A saved choice of one is caught.
      expect(isModelUnavailable(model, "openai"), model).toBe(true);
    }
    expect(after[0]).toBe("gpt-6.2-astra");
    expect(after).toEqual(expect.arrayContaining(["gpt-5.5", "gpt-5.4", "gpt-6-luna"]));
  } finally {
    vi.useRealTimers();
  }
});

it("keeps older current Z.AI contracts out of Coding Plan", () => {
  const standard = modelsForProvider("zai");
  for (const model of ["glm-5.2", "glm-5.1", "glm-5-turbo", "glm-5", "glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"]) {
    expect(standard.some(row => row.model === model)).toBe(true);
    expect(modelsForProvider("zai-coding-plan").some(row => row.model === model)).toBe(false);
  }
  expect(standard.find(row => row.model === "glm-5.2")).toMatchObject({
    efforts: ["none", "minimal", "low", "medium", "high", "xhigh", "max"], defaultEffort: "max",
  });
  expect(standard.find(row => row.model === "glm-4.5-air")).toMatchObject({
    contextWindow: null, efforts: [], vision: false,
  });
  expect(standard.find(row => row.model === "glm-4.5-air")?.maxOutputTokens).toBeUndefined();
});

it("offers reviewed Alibaba-hosted models without inheriting native contracts", () => {
  const rows = modelsForProvider("qwen");
  expect(rows.map(row => row.model).sort()).toEqual(coreModels("qwen"));
  for (const model of ["qwen3.5-plus", "qwen3-vl-flash", "ZHIPU/GLM-5.3", "qwen3.8-max-0902"]) {
    expect(rows.some(row => row.model === model)).toBe(true);
    expect(modelsForProvider("qwen-token-plan").some(row => row.model === model)).toBe(false);
  }
  // On both: the Token Plan's supported-models table lists these deployments too.
  for (const model of ["glm-5.2", "deepseek-v4-pro-0813"]) {
    expect(rows.some(row => row.model === model)).toBe(true);
    expect(modelsForProvider("qwen-token-plan").some(row => row.model === model)).toBe(true);
  }
  expect(rows.find(row => row.model === "glm-5.2")).toMatchObject({
    contextWindow: 1_048_576, maxOutputTokens: 131_072,
  });
  expect(modelsForProvider("zai").find(row => row.model === "glm-5.2")?.contextWindow).toBe(1_000_000);
  expect(rows.find(row => row.model === "ZHIPU/GLM-5.3")).toMatchObject({
    contextWindow: null, efforts: ["low", "high", "max"],
  });
  expect(rows.find(row => row.model === "ZHIPU/GLM-5.3")?.maxOutputTokens).toBeUndefined();
  expect(rows.some(row => row.model === "kimi/kimi-k3")).toBe(false);
});

it("includes the documented MiniMax M2 generations without a plan-only preview", () => {
  const rows = modelsForProvider("minimax");
  expect(rows.map(row => row.model).sort()).toEqual(coreModels("minimax"));
  expect(rows.find(row => row.model === "MiniMax-M3")).toMatchObject({ maxOutputTokensUpperLimit: 524_288, speedTiers: ["fast"] });
  for (const model of ["MiniMax-M2.1", "MiniMax-M2.1-highspeed", "MiniMax-M2"]) {
    expect(rows.find(row => row.model === model)).toMatchObject({
      contextWindow: 204_800, maxOutputTokens: 131_072, maxOutputTokensUpperLimit: 204_800, efforts: [], vision: false,
    });
  }
  expect(rows.some(row => row.model === "MiniMax-M3.1-Flash-Preview")).toBe(false);
});


it("generates reviewed picker contracts from the packaged Core source", () => {
  const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
  const runtimePin = JSON.parse(read("packaging/private-core-source.json"));
  const protocolPin = JSON.parse(read("packaging/protocol-pin.json"));
  const generated = read("src/shared/reviewedModelMetadata.ts");
  expect(generated.match(/Core source commit: ([a-f0-9]{40})/)?.[1]).toBe(runtimePin.sourceCommit);
  expect(protocolPin.coreSourceCommit).toBe(runtimePin.sourceCommit);
});

// Needs a checkout of the pinned Core commit with its dependencies installed,
// as tests/mcp-core-roundtrip.test.ts does: AGENC_CORE_SOURCE=/path/to/agenc-core.
const coreSource = process.env.AGENC_CORE_SOURCE;

it.skipIf(!coreSource)("regenerates the committed metadata from the pinned Core checkout", () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const copy = mkdtempSync(join(tmpdir(), "agenc-reviewed-models-"));
  try {
    for (const path of ["scripts/generate-reviewed-models.mjs", "scripts/reviewed-models.json", "packaging/private-core-source.json"]) {
      mkdirSync(dirname(join(copy, path)), { recursive: true });
      copyFileSync(join(root, path), join(copy, path));
    }
    for (const path of ["src/shared", "tests/fixtures"]) mkdirSync(join(copy, path), { recursive: true });
    execFileSync(process.execPath, [join(copy, "scripts/generate-reviewed-models.mjs"), join(resolve(coreSource!), "runtime")], {
      stdio: "pipe", timeout: 60_000,
    });
    expect(readFileSync(join(copy, "src/shared/reviewedModelMetadata.ts"), "utf8"))
      .toBe(readFileSync(join(root, "src/shared/reviewedModelMetadata.ts"), "utf8"));
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}, 60_000);
