/** What a chat says when its model is not offered any more, and the model it offers instead (unofferedModel.ts). */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UNOFFERED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import { isModelUnavailable, MODEL_CATALOG, modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";
import { sameLineModel, unofferedModel } from "../src/renderer/src/unofferedModel.js";
import { SessionView } from "../src/renderer/src/components/SessionView.js";

const first = (provider: string): string => modelsForProvider(provider)[0]?.model ?? "";

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-25T12:00:00Z") }); });
afterEach(() => { vi.useRealTimers(); });

describe("a chat on a model nobody is offered any more", () => {
  it("names the provider, the day and the newest model of the same line", () => {
    // OpenAI ended GPT-5 Mini on 2026-12-11 (its date is on Core's row).
    expect(unofferedModel("gpt-5-mini", "openai", first)).toEqual({
      text: `OpenAI retired GPT-5 Mini on ${new Date("2026-12-11T00:00:00Z").toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}.`,
      use: { model: "gpt-5.4-mini", label: "GPT-5.4 Mini" },
    });
  });

  it("goes to the provider's own default where the line has nothing newer", () => {
    expect(sameLineModel("o3", "openai")).toBeUndefined();
    expect(unofferedModel("o3", "openai", () => "gpt-6.2-astra")?.use?.model).toBe("gpt-6.2-astra");
  });

  it("says that a model takes no tools", () => {
    expect(unofferedModel("grok-4.20-multi-agent-0309", "grok", first)).toEqual({
      text: "Grok 4.20 Multi-Agent cannot use tools, and AgenC works with them.", use: { model: "grok-4.6", label: "Grok 4.6" } });
  });

  it("says so without a date where none is known, and says nothing about a model that is offered", () => {
    expect(unofferedModel("minimaxai/minimax-m3", "nvidia-nim", first)?.text).toBe("NVIDIA NIM no longer serves MiniMax M3.");
    expect(unofferedModel("grok-4.6", "grok", first)).toBeNull();
    expect(unofferedModel("a-model-nobody-knows", "grok", first)).toBeNull();
  });

  it("offers no older model, and none at all where the provider has none", () => {
    // Only a newer Kimi of the same line may stand in for one.
    expect(sameLineModel("kimi-k9", "kimi")).toBeUndefined();
    expect(unofferedModel("gpt-5-mini", "openai", () => "")?.use?.model).toBe("gpt-5.4-mini");
    expect(unofferedModel("o3", "openai", () => "")).toEqual({ text: expect.stringContaining("OpenAI retired O3 on ") });
  });

  it("has words and a way on for everything Core has ended or gives no tools", () => {
    for (const [provider, rows] of Object.entries(UNOFFERED_MODEL_METADATA)) for (const model of Object.keys(rows)) {
      const line = unofferedModel(model, provider, first);
      expect(line, `${provider}/${model}`).not.toBeNull();
      expect(line!.text).not.toMatch(/—|undefined|Invalid|null/u);
      expect(modelsForProvider(provider).map((row) => row.model), `${provider}/${model}`).toContain(line!.use?.model);
    }
  });

  it("goes to the model its provider names, as long as the app offers that one", async () => {
    const [offered] = modelsForProvider("github").slice(-1);
    const ended = (model: string, replacedBy: string) => ({ model, label: model, unavailable: true, retiresOn: "2026-10-19", replacedBy });
    vi.resetModules();
    vi.doMock("../src/shared/reviewedModelMetadata.js", async (original) => {
      const core = await original<typeof import("../src/shared/reviewedModelMetadata.js")>();
      return { ...core, UNOFFERED_MODEL_METADATA: { ...core.UNOFFERED_MODEL_METADATA,
        github: { "gone-1.1": ended("gone-1.1", offered!.model), "gone-1.2": ended("gone-1.2", "gone-1.1") } } };
    });
    try {
      const app = await import("../src/renderer/src/unofferedModel.js");
      const line = app.unofferedModel("gone-1.1", "github", first);
      expect(line?.text).toMatch(/^GitHub Copilot retired Gone 1\.1 on .*2026/u);
      expect(line?.use).toEqual({ model: offered!.model, label: offered!.label });
      expect(offered!.model).not.toBe(first("github"));
      expect(app.unofferedModel("gone-1.2", "github", first)?.use?.model).toBe(first("github"));
    } finally { vi.doUnmock("../src/shared/reviewedModelMetadata.js"); vi.resetModules(); }
  });

  it("draws the line with a button for the other model", () => {
    const nothing = (): void => {};
    const markup = renderToStaticMarkup(createElement(SessionView, {
      session: { sessionId: "s1", cwd: "/tmp/project", status: "idle", createdAt: "2026-12-25T00:00:00.000Z" }, items: [], queued: [], running: false,
      onSend: () => true, onContinue: () => true, onRetry: () => false, onStop: nothing, onQueueSteer: nothing, onQueueEdit: nothing,
      onQueueRemove: nothing, onQueueSideChat: nothing, onQueueDisable: nothing, onQueueReorder: nothing,
      notice: { tone: "error", text: "OpenAI retired GPT-5 Mini on 11 December 2026.", action: { label: "Use GPT-5.4 Mini", run: nothing } },
    } as never));
    expect(markup).toMatch(/<div class="session-notice error with-action"><span class="session-notice-text"[^>]*>OpenAI retired GPT-5 Mini on 11 December 2026\.<\/span><button class="btn-secondary">Use GPT-5\.4 Mini<\/button><\/div>/u);
  });
});

describe("a provider's live list and what Core calls ended", () => {
  const curated = (provider: string) => modelsForProvider(provider).map((row) => ({ id: row.model, label: row.label }));
  it("does not bring an ended model back where Core refuses it", () => {
    expect(isModelUnavailable("moonshotai/kimi-k3", "nvidia-nim")).toBe(true);
    const ids = modelsForPicker({ providerId: "nvidia-nim", curated: curated("nvidia-nim"), discovered: ["moonshotai/kimi-k3", "new/model"], discoveryCurrent: true }).map((row) => row.id);
    expect(ids).toContain("new/model");
    expect(ids).not.toContain("moonshotai/kimi-k3");
  });

  it("shows one the provider still lists where that list decides in Core too", () => {
    const [ended] = Object.keys(UNOFFERED_MODEL_METADATA["ollama-cloud"]) as [string];
    expect(modelsForPicker({ providerId: "ollama-cloud", curated: curated("ollama-cloud"), discovered: [ended], discoveryCurrent: true }).map((row) => row.id)).toEqual([ended]);
  });
});

it("keeps every model Core has ended in the list as unavailable", () => {
  for (const [provider, rows] of Object.entries(UNOFFERED_MODEL_METADATA)) for (const model of Object.keys(rows)) {
    expect(MODEL_CATALOG[provider]!.some((row) => row.model === model), `${provider}/${model}`).toBe(true);
    expect(isModelUnavailable(model, provider), `${provider}/${model}`).toBe(true);
  }
});
