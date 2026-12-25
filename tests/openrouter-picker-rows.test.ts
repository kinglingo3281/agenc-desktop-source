/**
 * OpenRouter in the model pickers: every model its listing returns, tagged
 * with Core's capability tags, and a model no AgenC chat can run on listed
 * with its reason but not pickable (renderer/src/openRouterRows.ts).
 */
import { readFileSync } from "node:fs";

import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  OPENROUTER_MODELS_URL,
  OPENROUTER_ZDR_ENDPOINTS_URL,
  OpenRouterModelDiscovery,
} from "../src/main/openrouter-model-discovery.js";
import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import type { LocalModelDetail } from "../src/shared/types.js";
import { modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker, providerLiveListingIsComplete } from "../src/renderer/src/modelPickerModels.js";
import {
  BATCH_ONLY_REASON,
  NO_TOOLS_REASON,
  NO_ZDR_REASON,
  openRouterRowFacts,
  openRouterRowTagLine,
  pickerMenuOption,
} from "../src/renderer/src/openRouterRows.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/openrouter/${name}`, import.meta.url), "utf8"));

/** What the main process hands the pickers for the fixture listing (2026-11-22). */
async function liveListing(zeroDataRetention: boolean) {
  const fetchImpl = (async (input: RequestInfo | URL) => String(input) === OPENROUTER_MODELS_URL
    ? Response.json(fixture("models.json"))
    : String(input) === OPENROUTER_ZDR_ENDPOINTS_URL ? Response.json(fixture("zdr.json")) : new Response(null, { status: 404 })) as typeof fetch;
  const result = await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention });
  expect(result.ok).toBe(true);
  return { models: result.models, details: result.details as Record<string, LocalModelDetail> };
}

const curated = () => modelsForProvider("openrouter").map((row) => ({ id: row.model, label: row.label, contextWindow: row.contextWindow }));
const NOV_22 = Date.parse("2026-11-22T12:00:00Z");

describe("OpenRouter rows in the pickers", () => {
  it("replaces the bundled rows with the current listing, dropping ids it no longer has", async () => {
    const live = await liveListing(true);
    const rows = modelsForPicker({
      providerId: "openrouter", curated: curated(), discovered: live.models, discoveredDetails: live.details, discoveryCurrent: true,
    });
    expect(rows.map((row) => row.id)).toEqual(live.models);
    // Bundled, and not in this listing: Core refuses it.
    expect(Object.hasOwn(REVIEWED_MODEL_METADATA.openrouter, "mistralai/mistral-5-nano")).toBe(true);
    expect(rows.some((row) => row.id === "mistralai/mistral-5-nano")).toBe(false);
    // A bundled row keeps its reviewed name and gains the listing's facts.
    expect(rows.find((row) => row.id === "x-ai/grok-4.5")).toMatchObject({
      label: REVIEWED_MODEL_METADATA.openrouter["x-ai/grok-4.5"].label, detail: { tools: true, vision: true },
    });
    expect(rows.find((row) => row.id === "x-ai/grok-4.5")).not.toHaveProperty("live");
    // A model the bundle does not carry takes the listing's name.
    expect(rows.find((row) => row.id === "openai/gpt-6.2-astra:batch")).toMatchObject({
      label: "OpenAI: GPT-6.2 Astra (batch)", live: true,
    });
    expect(providerLiveListingIsComplete(" OpenRouter ")).toBe(true);
    expect(providerLiveListingIsComplete("venice")).toBe(false);
  });

  it("keeps every bundled row while the listing cannot be read", () => {
    const rows = modelsForPicker({ providerId: "openrouter", curated: curated(), discovered: [], discoveryCurrent: false });
    expect(rows.map((row) => row.id)).toEqual(modelsForProvider("openrouter").map((row) => row.model));
  });

  it("tags live rows with Core's tags in Core's order", async () => {
    const live = await liveListing(false);
    const facts = (id: string) => openRouterRowFacts("openrouter", { id, detail: live.details[id] }, NOV_22);
    expect(facts("thinkingmachines/inkling-2-mini")).toEqual({ tags: ["vision", "thinking", "tools"], blocks: [] });
    expect(facts("nvidia/nemotron-3.5-super-vl:free")?.tags).toEqual(["vision", "thinking", "tools", "free"]);
    expect(facts("openrouter/free")?.tags).toContain("free");
    expect(facts("openai/o3")?.tags).toEqual(["vision", "thinking", "tools", "retires 2026-12-11"]);
    expect(openRouterRowFacts("openrouter", { id: "openai/o3", detail: live.details["openai/o3"] }, Date.parse("2026-12-11T00:00:00Z"))?.tags)
      .toContain("retired 2026-12-11");
  });

  it("lists a model a chat cannot run on with its reason, and blocks the pick", async () => {
    const live = await liveListing(true);
    const facts = (id: string) => openRouterRowFacts("openrouter", { id, detail: live.details[id] }, NOV_22)!;
    expect(facts("perplexity/sonar")).toEqual({
      tags: ["vision", "no tools"], blocks: [{ tag: "no tools", reason: NO_TOOLS_REASON }],
    });
    expect(facts("openai/gpt-6.2-astra:batch").blocks.map((block) => block.tag)).toEqual(["batch only", "no zdr"]);
    expect(facts("openai/gpt-6.2-astra:batch").blocks[0]?.reason).toBe(BATCH_ONLY_REASON);
    expect(facts("openai/o3").blocks).toEqual([{ tag: "no zdr", reason: NO_ZDR_REASON }]);
    // A router picks its model per request: never marked.
    expect(facts("openrouter/auto").blocks).toEqual([]);
    expect(openRouterRowTagLine(facts("openai/o3"))).toBe("no zdr · vision · thinking · tools · retires 2026-12-11");
    expect(openRouterRowTagLine(facts("perplexity/sonar"))).toBe("no tools · vision");
    // With zero data retention off the same models can be picked.
    const off = await liveListing(false);
    expect(openRouterRowFacts("openrouter", { id: "openai/o3", detail: off.details["openai/o3"] }, NOV_22)?.blocks).toEqual([]);
  });

  it("tags a bundled row from its reviewed Core row while the listing cannot be read", () => {
    const bundled = (id: string) => openRouterRowFacts("openrouter", { id }, NOV_22);
    // Every reviewed row takes tools; thinking shows where Desktop has the dial.
    expect(bundled("x-ai/grok-4.5")).toEqual({ tags: ["vision", "thinking", "tools"], blocks: [] });
    expect(bundled("nvidia/nemotron-3.5-super-vl:free")?.tags).toContain("free");
    expect(bundled("openai/o3")?.tags).toContain("retires 2026-12-11");
    // A typed id nobody knows, and other providers, get nothing.
    expect(bundled("vendor/typed-by-hand")).toBeNull();
    expect(openRouterRowFacts("venice", { id: "x-ai/grok-4.5" })).toBeNull();
  });

  it("gives the chat picker a tag line and the reason for a blocked row", async () => {
    const live = await liveListing(true);
    expect(pickerMenuOption("openrouter", { id: "perplexity/sonar", label: "Perplexity: Sonar", detail: live.details["perplexity/sonar"] }))
      .toEqual({ value: "perplexity/sonar", label: "Perplexity: Sonar", note: "no tools · vision", blocked: NO_TOOLS_REASON });
    expect(pickerMenuOption("openrouter", { id: "x-ai/grok-4.5", label: "Grok", detail: live.details["x-ai/grok-4.5"] }))
      .toEqual({ value: "x-ai/grok-4.5", label: "Grok", note: "vision · thinking · tools" });
    expect(pickerMenuOption("openai", { id: "gpt-6-astra", label: "GPT-6 Astra" })).toEqual({ value: "gpt-6-astra", label: "GPT-6 Astra" });
  });

  it("writes its words without em dashes", () => {
    for (const text of [NO_TOOLS_REASON, NO_ZDR_REASON, BATCH_ONLY_REASON]) expect(text).not.toContain("\u2014");
  });
});

describe("the pickers draw it", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const click = (node: MiniElement | null | undefined): Promise<void> => act(async () => {
    if (node == null) throw new Error("Missing control");
    node.dispatchEvent(new MiniEvent("click"));
  });

  it("the model dialog: tags as chips, a blocked row disabled with its reason, Enter skipping it", async () => {
    vi.resetModules();
    const dom = installMiniDom();
    dom.window.agenc = { platform: "darwin" };
    const live = await liveListing(true);
    const models = modelsForPicker({
      providerId: "openrouter", curated: curated(), discovered: live.models, discoveredDetails: live.details, discoveryCurrent: true,
    });
    const { createRoot } = await import("react-dom/client");
    const { ModelPickerDialog } = await import("../src/renderer/src/components/ModelPickerDialog.js");
    const picks: string[] = [];
    const root = createRoot(dom.document.createElement("div") as unknown as Element);
    await act(async () => {
      root.render(createElement(ModelPickerDialog, {
        providerName: "OpenRouter", providerId: "openrouter", models, current: "", refreshing: false,
        onPick: (model: string) => picks.push(model), onClose: () => {},
      }));
    });
    const row = (label: string) => dom.document.querySelectorAll("button.mp-row")
      .find((node) => node.querySelector(".mp-row-name")?.textContent === label);
    const sonar = row("Perplexity: Sonar")!;
    expect(sonar.hasAttribute("disabled")).toBe(true);
    expect(sonar.getAttribute("title")).toBe(NO_TOOLS_REASON);
    expect(sonar.querySelector(".mp-row-reason")?.textContent).toBe(NO_TOOLS_REASON);
    expect(sonar.querySelectorAll(".mp-tag").map((tag) => tag.textContent)).toEqual(["live", "127k ctx", "no tools", "vision"]);
    await click(sonar);
    expect(picks).toEqual([]);
    const grok = row(REVIEWED_MODEL_METADATA.openrouter["x-ai/grok-4.5"].label)!;
    expect(grok.hasAttribute("disabled")).toBe(false);
    expect(grok.querySelectorAll(".mp-tag").map((tag) => tag.textContent)).toEqual(["500k ctx", "effort", "vision", "thinking", "tools"]);
    // The best match for "sonar" is blocked: Enter picks the next one that can hold a chat, never it.
    const search = dom.document.querySelector("input.mp-search")!;
    await act(async () => {
      const input = search as unknown as { value: string };
      input.value = "perplexity/sonar";
      search.dispatchEvent(new MiniEvent("input"));
    });
    await act(async () => { search.dispatchEvent(new MiniEvent("keydown", { key: "Enter" })); });
    expect(picks.length).toBeLessThanOrEqual(1);
    expect(picks).not.toContain("perplexity/sonar");
    await act(async () => { root.unmount(); });
  });

  it("the chat picker's model list: a tag line under each name, a blocked row disabled", async () => {
    vi.resetModules();
    const dom = installMiniDom();
    dom.window.agenc = { platform: "darwin", timeline: true };
    vi.stubGlobal("getComputedStyle", () => ({ zoom: "1", columnGap: "0", paddingLeft: "0", paddingRight: "0", borderLeftWidth: "0", borderRightWidth: "0" }));
    const live = await liveListing(true);
    const rows = modelsForPicker({
      providerId: "openrouter", curated: curated(), discovered: live.models, discoveredDetails: live.details, discoveryCurrent: true,
    });
    const { createRoot } = await import("react-dom/client");
    const { ModelEffortPill } = await import("../src/renderer/src/components/ModelEffortPill.js");
    const picks: string[] = [];
    const container = dom.document.createElement("div");
    dom.document.body.appendChild(container);
    const root = createRoot(container as unknown as Element);
    await act(async () => {
      root.render(createElement(ModelEffortPill, {
        modelLabel: "Grok 4.5", modelValue: "x-ai/grok-4.5", providerId: "openrouter", effortValue: null,
        modelOptions: rows.map((row) => pickerMenuOption("openrouter", row)),
        onPickModel: (model: string) => picks.push(model), onBrowseAll: () => {}, onMenuChange: () => {},
      }));
    });
    await click(dom.document.querySelector("button.mep-pill"));
    await click(dom.document.querySelectorAll("button.mep-row-main").find((node) => node.textContent.startsWith("Model")));
    const items = dom.document.querySelectorAll("button.mep-sub-item");
    expect(items).toHaveLength(live.models.length);
    const sonar = items.find((node) => node.querySelector(".mep-sub-title")?.textContent === "Perplexity: Sonar")!;
    expect(sonar.hasAttribute("disabled")).toBe(true);
    expect(sonar.getAttribute("title")).toBe(NO_TOOLS_REASON);
    expect(sonar.querySelector(".mep-sub-note")?.textContent).toBe("no tools · vision");
    await click(sonar);
    expect(picks).toEqual([]);
    const inkling = items.find((node) => node.querySelector(".mep-sub-title")?.textContent === "Thinking Machines: Inkling 2 Mini")!;
    expect(inkling.hasAttribute("disabled")).toBe(false);
    expect(inkling.querySelector(".mep-sub-note")?.textContent).toBe("vision · thinking · tools");
    await click(inkling);
    expect(picks).toEqual(["thinkingmachines/inkling-2-mini"]);
    await act(async () => { root.unmount(); });
  });
});
