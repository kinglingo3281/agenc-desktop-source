import { expect, it } from "vitest";
import { coreDefault, coreModels } from "./helpers/core-model-list.js";
import { isModelUnavailable, modelsForProvider, usableProviderDefault } from "../src/renderer/src/modelCatalog.js";

// NVIDIA's hosted API answers HTTP 410 "has reached its end of life" for each
// of these (a chat call without a key, 2026-11-20); served models answer 401.
const ENDED = [
  "moonshotai/kimi-k3",
  "moonshotai/kimi-k2.6",
  "deepseek-ai/deepseek-v4-pro-0813",
  "deepseek-ai/deepseek-v4-flash-0731",
  "minimaxai/minimax-m3",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-20b",
  "nvidia/nemotron-3-super-120b-a12b",
];

it("offers only models NVIDIA still serves, so the first NIM row answers", () => {
  const rows = modelsForProvider("nvidia-nim").map((row) => row.model);
  // Core's list, its default first. Nemotron 3 Ultra is served but takes no
  // tools, so it is kept for saved choices only (no-tool-model-rows.test.ts).
  expect([...rows].sort()).toEqual(coreModels("nvidia-nim"));
  expect(rows[0]).toBe(coreDefault("nvidia-nim"));
  for (const model of ENDED) {
    expect(rows).not.toContain(model);
    // Kept as unavailable so a saved choice that names one is caught.
    expect(isModelUnavailable(model, "nvidia-nim")).toBe(true);
  }
});

it("keeps Core's NIM default, which NVIDIA serves", () => {
  expect(usableProviderDefault("nvidia-nim", "nvidia/nemotron-3.5-super-vl-120b-a12b"))
    .toBe("nvidia/nemotron-3.5-super-vl-120b-a12b");
});

it("lands a provider switch on the first served row when Core's default has ended", () => {
  // Core 0.19.38 names Nemotron 3 Super, which NVIDIA ended on 2026-10-03.
  expect(usableProviderDefault("nvidia-nim", "nvidia/nemotron-3-super-120b-a12b")).toBeUndefined();
  expect(usableProviderDefault("grok", "grok-composer-2.5-fast")).toBeUndefined();
  expect(usableProviderDefault("qwen", "qwen3.8-max")).toBe("qwen3.8-max");
  expect(usableProviderDefault("grok", " grok-4.6 ")).toBe("grok-4.6");
  expect(usableProviderDefault("nvidia-nim", null)).toBeUndefined();
  expect(usableProviderDefault("nvidia-nim", "")).toBeUndefined();
});
