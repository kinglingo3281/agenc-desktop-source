/** A model Core has no row for yet, chosen from its provider's own list: what the app says and knows about it (liveModels.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalModelDetail } from "../src/shared/types.js";
import { nativeImagesForModel } from "../src/shared/promptAttachments.js";

let kept: Map<string, string>;
let answer: { ok: boolean; models: string[]; details?: Record<string, LocalModelDetail> };
const unseen: LocalModelDetail = { label: "Unseen 1", contextWindow: 1_048_576, vision: true, tools: true, thinking: true, priced: true };

/** The renderer's modules as a new start of the app loads them, on the same storage. */
async function start() {
  vi.resetModules();
  const [live, catalog, effort, picker, rows, context] = await Promise.all([import("../src/renderer/src/liveModels.js"), import("../src/renderer/src/modelCatalog.js"),
    import("../src/renderer/src/effort.js"), import("../src/renderer/src/modelPickerModels.js"), import("../src/renderer/src/openRouterRows.js"),
    import("../src/renderer/src/contextInspection.js")]);
  return { ...live, ...catalog, ...effort, ...picker, ...rows, ...context };
}

beforeEach(() => {
  kept = new Map();
  vi.stubGlobal("window", {
    localStorage: { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); } },
    agenc: { probeLocalModels: vi.fn(async () => answer) },
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("a model of a live list that Core has no row for", () => {
  it("can be chosen with the window, the pictures and the name its list gives, also after a new start", async () => {
    const app = await start();
    expect(app.catalogModel("unseen-1", "abliteration")).toBeNull();
    answer = { ok: true, models: ["unseen-1"], details: { "unseen-1": unseen } };
    await app.readLiveModels("abliteration", "https://api.abliteration.ai/v1", "ABLIT_KEY");
    for (const now of [app, await start()]) {
      expect(now.catalogLabel("unseen-1", "abliteration")).toBe("Unseen 1");
      expect(now.compactComposerModelLabel("abliteration", "unseen-1")).toBe("unseen 1");
      expect(now.sessionContextWindow("unseen-1", null, "abliteration")).toBe(1_048_576);
      expect(nativeImagesForModel(["/a/picture.png"], now.catalogVision("unseen-1", "abliteration"), "abliteration")).toEqual(["/a/picture.png"]);
      expect(now.isModelUnavailable("unseen-1", "abliteration")).toBe(false);
      // Its levels are not known, so there is no dial, and nothing is sent.
      expect(now.effortLevelsFor("unseen-1", "abliteration")).toEqual([]);
      expect(now.resolvedEffort("unseen-1", "high", "abliteration")).toBeNull();
      // It is no row of Core's list, and no other provider's model.
      expect(now.modelsForProvider("abliteration").some((row) => row.model === "unseen-1")).toBe(false);
      expect(now.catalogModel("unseen-1", "venice")).toBeNull();
    }
  });

  it("has the effort dial its list describes", async () => {
    const app = await start();
    answer = { ok: true, models: ["new"], details: { new: { tools: true, efforts: ["low", "high"], defaultEffort: "high" } } };
    await app.readLiveModels("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY");
    expect(app.effortLevelsFor("new", "venice").map((level) => level.value)).toEqual(["low", "high"]);
    expect(app.clampEffortToModel("new", null, "venice")).toBe("high");
    expect(app.clampEffortToModel("new", "max", "venice")).toBe("high");
  });

  it("is forgotten when the list no longer has it, and is not kept without tool use or over Core's own row", async () => {
    const app = await start();
    const [known] = app.modelsForProvider("abliteration");
    answer = { ok: true, models: [], details: { "unseen-1": unseen, mute: { tools: false }, silent: {}, [known!.model]: { ...unseen, label: "Other" } } };
    await app.readLiveModels("abliteration", "u");
    expect(app.catalogLabel(known!.model, "abliteration")).toBe(known!.label);
    expect(app.catalogModel("mute", "abliteration")).toBeNull();
    expect(app.catalogModel("silent", "abliteration")).toBeNull();
    answer = { ok: false, models: [] };
    await app.readLiveModels("abliteration", "u");
    expect(app.catalogLabel("unseen-1", "abliteration")).toBe("Unseen 1");
    answer = { ok: true, models: [], details: {} };
    await app.readLiveModels("abliteration", "u");
    expect(app.catalogModel("unseen-1", "abliteration")).toBeNull();
  });

  it("wins over a date in Core's rows only where the list decides in Core too", async () => {
    const app = await start();
    const { UNOFFERED_MODEL_METADATA } = await import("../src/shared/reviewedModelMetadata.js");
    const [router] = Object.keys(UNOFFERED_MODEL_METADATA.openrouter) as [string], [nvidia] = Object.entries(UNOFFERED_MODEL_METADATA["nvidia-nim"])
      .flatMap(([id, row]) => "retiresOn" in row ? [id] : []) as [string];
    answer = { ok: true, models: [router], details: { [router]: { tools: true } } };
    await app.readLiveModels("openrouter", "u");
    expect(app.isModelUnavailable(router, "openrouter")).toBe(false);
    answer = { ok: true, models: [nvidia], details: { [nvidia]: { tools: true } } };
    await app.readLiveModels("nvidia-nim", "u");
    expect(app.isModelUnavailable(nvidia, "nvidia-nim")).toBe(true);
    // The date a list gives itself counts from that day.
    answer = { ok: true, models: ["old"], details: { old: { tools: true, retiresOn: "2026-01-01" } } };
    await app.readLiveModels("openrouter", "u");
    expect(app.isModelUnavailable("old", "openrouter")).toBe(true);
  });

  it("reads broken storage as nothing", async () => {
    kept.set("agenc-desktop:listed-models", "{broken");
    expect((await start()).catalogModel("unseen-1", "abliteration")).toBeNull();
    kept.set("agenc-desktop:listed-models", '{"abliteration":null,"venice":{"new":null}}');
    expect((await start()).catalogModel("unseen-1", "abliteration")).toBeNull();
    expect((await start()).catalogModel("new", "venice")).toBeNull();
    kept.set("agenc-desktop:listed-models", '["__proto__"]');
    expect((await start()).catalogModel("unseen-1", "__proto__")).toBeNull();
  });
});

describe("what a row says is not known", () => {
  it.each([
    ["abliteration", "unseen-1", unseen, "Effort not known yet"],
    ["venice", "new", { ...unseen, efforts: ["low"] }, null],
    ["mistral", "new", undefined, "Price, effort, context size and tool use not known yet"],
    ["groq", "new", { contextWindow: 131_072, tools: true }, "Price and effort not known yet"],
    ["ollama", "new", undefined, null],
  ] as const)("%s, %s", async (provider, id, detail, words) => {
    const app = await start();
    expect(app.notKnownYet(provider, id, detail as LocalModelDetail | undefined)).toBe(words);
    expect(app.pickerMenuOption(provider, { id, label: id, ...(detail !== undefined ? { detail: detail as LocalModelDetail } : {}) }))
      .toEqual({ value: id, label: id, ...(words !== null ? { note: words } : {}) });
  });

  it("is nothing for a model Core describes, and nothing on every row of Copilot", async () => {
    const app = await start();
    for (const provider of ["abliteration", "openai", "github"]) for (const row of app.modelsForProvider(provider)) expect(app.notKnownYet(provider, row.model), row.model).toBeNull();
    const listed = app.modelsForProvider("nvidia-nim").filter((row) => row.listedOnly === true);
    for (const row of listed) expect(app.notKnownYet("nvidia-nim", row.model)).toBe("Price, effort, context size and tool use not known yet");
  });
});

it("says in plain words that a running chat cannot move to a model Core does not know", async () => {
  const { readLiveModels, unknownModelRefusal } = await start();
  // The pinned Core's own answer to session.setModel.
  const refusal = (model: string) => `Model switch to "${model}" blocked: unknown model '${model}' for provider 'mistral'. did you mean 'zai-glm-5-3'?`;
  answer = { ok: true, models: ["new-model-1"] };
  await readLiveModels("mistral", "u");
  expect(unknownModelRefusal(refusal("new-model-1"), "mistral", "new-model-1", "New Model 1"))
    .toBe("AgenC does not know New Model 1 yet, so this chat cannot move to it. A new chat can use it.");
  expect(unknownModelRefusal("The history has pictures the model cannot read.", "mistral", "new-model-1", "New Model 1")).toBeUndefined();
  // A mistyped id keeps Core's words, which name the right one.
  expect(unknownModelRefusal(refusal("new-model-l"), "mistral", "new-model-l", "New Model L")).toBeUndefined();
});
