import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LocalModelDetail } from "../src/shared/types.js";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

// The real Composer, mounted in a minimal DOM so its effects run. Each mount
// stands for a new chat; the model browser opens from the model pill's
// "All models" row, as a click does.

// The first test loads the whole composer, which a busy computer needs more than five seconds for.
vi.setConfig({ testTimeout: 30_000 });

type Listing = { readonly ok: true; readonly models: readonly string[]; readonly details?: Readonly<Record<string, LocalModelDetail>> };
let dom: MiniDom;
let probes: { resolve(listing: Listing): void }[];
let probeLocalModels: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.resetModules();
  // Only the clock is fake; React and the fixtures keep real timers.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
  dom = installMiniDom();
  probes = [];
  probeLocalModels = vi.fn(() => new Promise((resolve) => { probes.push({ resolve }); }));
  dom.window.agenc = { platform: "darwin", probeLocalModels, providerStatus: vi.fn(async () => []) };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function newChat(providerId = "openrouter", onPickModel: (model: string) => void = () => {}): Promise<{ readonly close: () => Promise<void> }> {
  const { createRoot } = await import("react-dom/client");
  const { Composer } = await import("../src/renderer/src/components/Composer.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  await act(async () => {
    root.render(createElement(Composer, {
      running: false, disabled: false, onSend: () => true, onStop: () => {},
      chips: {
        modelLabel: "Router Model", modelValue: "router/model-a", providerId, providerName: "Its Provider",
        modelOptions: [{ value: "router/model-a", label: "Router Model" }], onPickModel,
        permissionLabel: "ask", permissionValue: "default", permissionOptions: [], onPickPermission: () => {},
      },
    }));
  });
  return { close: () => act(async () => { root.unmount(); container.remove(); }) };
}

const click = (node: MiniElement | null): Promise<void> => act(async () => {
  if (node === null) throw new Error("Missing control");
  node.dispatchEvent(new MiniEvent("click"));
});
const dialogText = (): string => dom.document.querySelector(".mp-dialog")?.textContent ?? "";
const later = (ms: number): void => { vi.setSystemTime(Date.now() + ms); };

async function openBrowser(): Promise<void> {
  await click(dom.document.querySelector("button.mep-pill"));
  await click(dom.document.querySelector("button.mep-all-models"));
  expect(dom.document.querySelector(".mp-dialog")).not.toBeNull();
}

describe("the model browser in a new chat", () => {
  it("shows the provider's listing another chat read, without fetching it again", async () => {
    const first = await newChat();
    await openBrowser();
    // Nothing read yet: the only time a chat shows "Fetching…".
    expect(dialogText()).toContain("Fetching…");
    await act(async () => { probes[0]!.resolve({ ok: true, models: ["router/model-b"] }); });
    expect(dialogText()).toContain("router/model-b");
    expect(dialogText()).not.toContain("Fetching…");
    await first.close();

    const second = await newChat();
    await openBrowser();
    expect(dialogText()).toContain("router/model-b");
    expect(dialogText()).not.toContain("Fetching…");
    expect(probeLocalModels).toHaveBeenCalledTimes(1);
    await second.close();
  });

  it("refreshes an older listing behind the list, and shows the new one", async () => {
    const first = await newChat();
    await openBrowser();
    await act(async () => { probes[0]!.resolve({ ok: true, models: ["router/model-b"] }); });
    await first.close();

    later(61_000);
    const second = await newChat();
    await openBrowser();
    expect(dialogText()).toContain("router/model-b");
    expect(dialogText()).not.toContain("Fetching…");
    expect(probeLocalModels).toHaveBeenCalledTimes(2);
    await act(async () => { probes[1]!.resolve({ ok: true, models: ["router/model-b", "router/model-c"] }); });
    expect(dialogText()).toContain("router/model-c");
    await second.close();
  });

  it("offers a model Core has no row for, with its list's name and what is not known", async () => {
    const picked: string[] = [];
    const chat = await newChat("abliteration", (model) => { picked.push(model); });
    await openBrowser();
    await act(async () => { probes[0]!.resolve({ ok: true, models: ["unseen-1"], details: {
      "unseen-1": { label: "Unseen 1", contextWindow: 1_048_576, vision: true, tools: true, thinking: true, priced: true } } }); });
    const row = [...dom.document.querySelectorAll("button.mp-row")].find((node) => node.textContent?.includes("Unseen 1")) ?? null;
    expect(row?.textContent).toContain("Effort not known yet");
    expect(row?.textContent).toContain("vision");
    await click(row);
    expect(picked).toEqual(["unseen-1"]);
    await chat.close();
  });

  it("reads the listing again when a setting it depends on changes, with the list open", async () => {
    const chat = await newChat();
    await openBrowser();
    await act(async () => { probes[0]!.resolve({ ok: true, models: ["router/model-b"] }); });
    expect(probeLocalModels).toHaveBeenCalledTimes(1);
    // OpenRouter's zero-data-retention switch marks models in the listing.
    const { markLiveModelsStale } = await import("../src/renderer/src/liveModelCache.js");
    await act(async () => { markLiveModelsStale("openrouter"); });
    expect(probeLocalModels).toHaveBeenCalledTimes(2);
    await act(async () => { probes[1]!.resolve({ ok: true, models: ["router/model-d"] }); });
    expect(dialogText()).toContain("router/model-d");
    expect(dialogText()).not.toContain("router/model-b");
    // Another provider's change leaves this listing alone.
    await act(async () => { markLiveModelsStale("venice"); });
    expect(probeLocalModels).toHaveBeenCalledTimes(2);
    await chat.close();
  });
});
