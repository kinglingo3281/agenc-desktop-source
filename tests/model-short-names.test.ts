import { describe, expect, it } from "vitest";

import { shortModelName } from "../src/renderer/src/modelNames.js";
import { clampEffortToModel } from "../src/renderer/src/effort.js";
import {
  catalogLabel,
  catalogDefaultEffort,
  catalogEfforts,
} from "../src/renderer/src/modelCatalog.js";

describe("shortModelName", () => {
  it.each([
    ["Claude Fable 5", "Fable 5"],
    ["Claude Opus 4.8", "Opus 4.8"],
    ["Claude Sonnet 4.6", "Sonnet 4.6"],
    ["claude-haiku-4-5", "Haiku 4 5"],
  ])("strips the Claude vendor from %s", (label, short) => {
    expect(shortModelName(label)).toBe(short);
  });

  it.each([
    ["GPT-5.6 Sol", "5.6 Sol"],
    ["GPT-5.6 Luna", "5.6 Luna"],
    ["GPT-5.4 Mini", "5.4 Mini"],
    ["gpt-5.3-codex", "5.3 Codex"],
  ])("strips the GPT prefix from %s", (label, short) => {
    expect(shortModelName(label)).toBe(short);
  });

  it.each([
    ["Gemini 3.1 Pro", "3.1 Pro"],
    ["Gemini 3.6 Flash", "3.6 Flash"],
    ["gemini-3.6-flash", "3.6 Flash"],
  ])("strips the Gemini vendor from %s", (label, short) => {
    expect(shortModelName(label)).toBe(short);
  });

  it.each([
    ["Muse Spark 1.3", "Spark 1.3"],
    ["Muse Spark 1.3 Contributor", "Spark 1.3 Contributor"],
    ["muse-spark-1.4", "Spark 1.4"],
    ["muse-spark-2.0-preview", "Spark 2.0 Preview"],
    ["muse_spark_next_contributor", "Spark Next Contributor"],
  ])("strips Muse from the compact Spark name %s", (label, short) => {
    expect(shortModelName(label)).toBe(short);
  });

  it("does not treat every Muse name as a Spark model", () => {
    expect(shortModelName("Muse Reasoner 2")).toBe("Muse Reasoner 2");
    expect(shortModelName("Amuse Spark 1.3")).toBe("Amuse Spark 1.3");
  });

  it("leaves Meta's full catalog labels intact outside compact controls", () => {
    expect(catalogLabel("muse-spark-1.3", "meta")).toBe("Muse Spark 1.3");
    expect(catalogLabel("muse-spark-1.3-contributor", "meta")).toBe(
      "Muse Spark 1.3 Contributor",
    );
  });

  it("keeps single-brand families whole", () => {
    expect(shortModelName("Grok 4.6")).toBe("Grok 4.6");
    expect(shortModelName("grok-4.20-multi-agent")).toBe(
      "Grok 4.20 Multi Agent",
    );
  });

  it.each([
    ["moonshotai/kimi-k3", "Kimi K3"],
    ["moonshotai/kimi-k2.6", "Kimi K2.6"],
    ["deepseek-ai/deepseek-v4-pro-0813", "DeepSeek V4 Pro 0813"],
    ["minimaxai/minimax-m3", "MiniMax M3"],
    ["nvidia/nemotron-3-super-120b-a12b", "Nemotron 3 Super 120B A12B"],
    ["openai/gpt-oss-120b", "Gpt Oss 120B"],
    ["cognitivecomputations/dolphin-mixtral-8x7b", "Dolphin Mixtral 8x7b"],
  ])("brand-cases the vendor-path id %s", (id, short) => {
    expect(shortModelName(id)).toBe(short);
  });

  it("prefers catalog labels over raw ids when both exist", () => {
    // The pill passes the label when the catalog has one; slash-id
    // brand-casing is the fallback for live-listed models. GPT-OSS's
    // raw id is the reminder of why labels win.
    expect(shortModelName("GPT-OSS 120B")).toBe("OSS 120B");
  });
});

describe("clampEffortToModel", () => {
  const NIM = "nvidia-nim";

  it("pins the declared default when nothing is stored", () => {
    expect(clampEffortToModel("moonshotai/kimi-k3", null, NIM)).toBe("high");
    expect(clampEffortToModel("openai/gpt-oss-120b", null, NIM)).toBe(
      "medium",
    );
  });

  it("leaves models without a declared default alone", () => {
    expect(clampEffortToModel("grok-4.6", null)).toBeNull();
  });

  it("keeps a stored value the model accepts", () => {
    expect(clampEffortToModel("moonshotai/kimi-k3", "max", NIM)).toBeNull();
    expect(clampEffortToModel("grok-4.6", "xhigh")).toBeNull();
  });

  it("clamps down to the nearest level the model accepts", () => {
    // xhigh is not in kimi-k3's enum; high is the rung below.
    expect(clampEffortToModel("moonshotai/kimi-k3", "xhigh", NIM)).toBe(
      "high",
    );
    // minimal is below kimi's lowest rung; low is its floor.
    expect(clampEffortToModel("moonshotai/kimi-k3", "minimal", NIM)).toBe(
      "low",
    );
    // max exceeds gpt-oss's ladder; high is its ceiling.
    expect(clampEffortToModel("openai/gpt-oss-120b", "max", NIM)).toBe(
      "high",
    );
  });

  it("stays silent for models with no effort dial", () => {
    expect(clampEffortToModel("moonshotai/kimi-k2.6", "xhigh", NIM)).toBeNull();
    expect(clampEffortToModel("minimaxai/minimax-m3", null, NIM)).toBeNull();
    expect(clampEffortToModel(null, "xhigh")).toBeNull();
  });
});

describe("gemini catalog thinking levels", () => {
  const GEMINI = "gemini";

  it("offers each Flash the levels generateContent accepts", () => {
    expect(catalogEfforts("gemini-3.8-flash", GEMINI)?.levels).toEqual(["low", "medium", "high"]);
    for (const model of ["gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"]) {
      expect(catalogEfforts(model, GEMINI)?.levels, model).toEqual(["minimal", "low", "medium", "high"]);
    }
    expect(clampEffortToModel("gemini-3.8-flash", "minimal", GEMINI)).toBe("low");
    expect(clampEffortToModel("gemini-3.6-flash", "minimal", GEMINI)).toBeNull();
  });
});

describe("minimax catalog effort switch", () => {
  const MINIMAX = "minimax";

  it("offers M3 the two positions of its thinking switch and pins High", () => {
    expect(catalogEfforts("MiniMax-M3", MINIMAX)?.levels).toEqual(["low", "high"]);
    expect(catalogEfforts("MiniMax-M3", MINIMAX)?.note).toMatch(/adaptive thinking/i);
    expect(clampEffortToModel("MiniMax-M3", null, MINIMAX)).toBe("high");
    expect(clampEffortToModel("MiniMax-M3", "max", MINIMAX)).toBe("high");
    expect(clampEffortToModel("MiniMax-M3", "medium", MINIMAX)).toBe("low");
    for (const effort of ["low", "high"]) {
      expect(clampEffortToModel("MiniMax-M3", effort, MINIMAX)).toBeNull();
    }
  });

  it("shows no dial for the M2 generations, whose thinking cannot be turned off", () => {
    for (const model of ["MiniMax-M2.7", "MiniMax-M2.7-highspeed", "MiniMax-M2.5", "MiniMax-M2.5-highspeed"]) {
      expect(catalogEfforts(model, MINIMAX)?.levels, model).toEqual([]);
      expect(catalogEfforts(model, MINIMAX)?.note, model).toMatch(/always on/i);
      expect(clampEffortToModel(model, "high", MINIMAX), model).toBeNull();
    }
  });
});

describe("nim catalog effort enums", () => {
  const NIM = "nvidia-nim";

  it.each([
    ["moonshotai/kimi-k3", ["low", "high", "max"], "high"],
    ["deepseek-ai/deepseek-v4-pro-0813", ["high", "max"], "high"],
    ["deepseek-ai/deepseek-v4-flash-0731", ["high", "max"], "high"],
    ["openai/gpt-oss-120b", ["low", "medium", "high"], "medium"],
    ["nvidia/nemotron-3-super-120b-a12b", ["low", "high"], "high"],
    // Core's hosted contract (nvidia-current-models.ts); the row is kept for saved choices only.
    ["nvidia/nemotron-3-ultra-550b-a55b", ["none", "medium", "high"], "high"],
  ] as const)(
    "%s offers %j and pins %s",
    (model, levels, defaultEffort) => {
      expect(catalogEfforts(model, NIM)?.levels).toEqual(levels);
      expect(catalogDefaultEffort(model, NIM)).toBe(defaultEffort);
    },
  );

  it("template-toggle models carry a note instead of levels", () => {
    expect(catalogEfforts("moonshotai/kimi-k2.6", NIM)?.levels).toEqual([]);
    expect(catalogEfforts("moonshotai/kimi-k2.6", NIM)?.note).toMatch(
      /toggle/i,
    );
    expect(catalogEfforts("minimaxai/minimax-m3", NIM)?.levels).toEqual([]);
  });

  it("uses the reviewed OpenRouter reasoning envelope contract", () => {
    expect(catalogEfforts("openai/gpt-oss-120b", "openrouter")?.levels).toEqual(["high", "medium", "low"]);
    expect(catalogDefaultEffort("openai/gpt-oss-120b", "openrouter")).toBe("medium");
    expect(catalogEfforts("openai/gpt-oss-120b")?.levels).toEqual(["low", "medium", "high"]);
  });
});
