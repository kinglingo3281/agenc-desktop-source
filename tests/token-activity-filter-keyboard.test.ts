import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { DayBucket } from "../src/renderer/src/usageLocal.js";

const dimension = (totalTokens: number) => ({ totalTokens, costUsd: 0, costKnown: true });

const syntheticDay: DayBucket = {
  date: "2026-12-01",
  turns: 4,
  inputTokens: 1_000,
  outputTokens: 300,
  totalTokens: 1_300,
  costUsd: 0,
  costKnown: true,
  byProvider: {
    openai: dimension(900),
    anthropic: dimension(400),
  },
  byModel: {
    "gpt-5.2": dimension(900),
    "claude-4.5": dimension(400),
  },
  byPair: {
    "openai:gpt-5.2": dimension(900),
    "anthropic:claude-4.5": dimension(400),
  },
};

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllGlobals();
});

async function mountDashboard() {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  const { TokenActivityDashboard } = await import("../src/renderer/src/components/TokenActivity.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanups.push(async () => { await act(async () => root.unmount()); });
  await act(async () => {
    root.render(createElement(TokenActivityDashboard, { previewDays: [syntheticDay] }));
  });

  const trigger = (label: "Provider" | "Model"): MiniElement => {
    const node = dom.document.querySelectorAll("button").find((button) =>
      (button.getAttribute("aria-label") ?? "").startsWith(`${label}:`),
    );
    if (node === undefined) throw new Error(`missing ${label} filter trigger`);
    return node;
  };
  const searchInput = (): MiniElement => {
    const node = dom.document.querySelector("input");
    if (node === null) throw new Error("missing filter search input");
    return node;
  };
  const click = async (node: MiniElement): Promise<void> => {
    await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  };
  const openFilter = async (label: "Provider" | "Model"): Promise<MiniElement> => {
    await click(trigger(label));
    const input = searchInput();
    expect(dom.document.activeElement).toBe(input);
    return input;
  };
  const keydown = async (
    key: string,
    init: { readonly isComposing?: boolean; readonly keyCode?: number } = {},
  ): Promise<MiniEvent> => {
    const event = new MiniEvent("keydown", { key });
    Object.assign(event, init);
    await act(async () => { searchInput().dispatchEvent(event); });
    return event;
  };
  const typeSearch = async (value: string): Promise<void> => {
    await act(async () => {
      const input = searchInput();
      input.value = value;
      input.dispatchEvent(new MiniEvent("input"));
    });
  };
  const choiceRows = (): MiniElement[] => dom.document.querySelectorAll(".tka-option");
  const choiceNames = (): string[] => choiceRows().map((row) =>
    row.querySelector(".tka-option-name")?.textContent ?? "",
  );
  const activeChoice = (): MiniElement | undefined => {
    const id = searchInput().getAttribute("aria-activedescendant");
    if (id === null) return undefined;
    return choiceRows().find((row) => row.getAttribute("id") === id);
  };
  const activeName = (): string | undefined =>
    activeChoice()?.querySelector(".tka-option-name")?.textContent;

  return {
    dom,
    trigger,
    searchInput,
    openFilter,
    keydown,
    typeSearch,
    choiceRows,
    choiceNames,
    activeChoice,
    activeName,
    menu: () => dom.document.querySelector(".tka-menu"),
    empty: () => dom.document.querySelector(".tka-empty"),
  };
}

describe("token activity filter keyboard navigation", () => {
  it("moves through All and visible provider choices without selecting until Enter", async () => {
    const app = await mountDashboard();
    await app.openFilter("Provider");
    expect(app.choiceNames()).toEqual(["All", "openai", "anthropic"]);
    expect(app.activeChoice()).toBeUndefined();

    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("All");
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: All");
    expect(app.menu()).not.toBeNull();

    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("openai");
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: All");
    expect(app.menu()).not.toBeNull();

    await app.keydown("ArrowUp");
    expect(app.activeName()).toBe("All");
    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("openai");

    await app.keydown("Enter");
    expect(app.menu()).toBeNull();
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: openai");
    expect(app.dom.document.activeElement).toBe(app.trigger("Provider"));
  });

  it("keeps the active choice valid while narrowing filtered provider choices", async () => {
    const app = await mountDashboard();
    await app.openFilter("Provider");
    await app.typeSearch("n");
    expect(app.choiceNames()).toEqual(["openai", "anthropic"]);

    await app.keydown("ArrowDown");
    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("anthropic");

    await app.typeSearch("anth");
    expect(app.choiceNames()).toEqual(["anthropic"]);
    expect(app.activeName()).toBe("anthropic");

    await app.typeSearch("open");
    expect(app.choiceNames()).toEqual(["openai"]);
    expect(app.activeChoice()).toBeUndefined();
    expect(app.searchInput().getAttribute("aria-activedescendant")).toBeNull();

    const enter = await app.keydown("Enter");
    expect(enter.defaultPrevented).toBe(false);
    expect(app.menu()).not.toBeNull();
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: All");

    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("openai");
    await app.keydown("Enter");
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: openai");
  });

  it("leaves empty results inactive and does not choose or close on Enter", async () => {
    const app = await mountDashboard();
    await app.openFilter("Provider");
    await app.typeSearch("zz-no-provider");
    expect(app.choiceRows()).toEqual([]);
    expect(app.empty()?.textContent).toBe("No providers found");

    await app.keydown("ArrowDown");
    expect(app.activeChoice()).toBeUndefined();
    expect(app.searchInput().value).toBe("zz-no-provider");

    const enter = await app.keydown("Enter");
    expect(enter.defaultPrevented).toBe(false);
    expect(app.menu()).not.toBeNull();
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: All");
  });

  it("navigates model choices and keeps the model valid after a provider change", async () => {
    const app = await mountDashboard();
    await app.openFilter("Model");
    expect(app.choiceNames()).toEqual(["All", "gpt-5.2", "claude-4.5"]);

    await app.keydown("ArrowUp");
    expect(app.activeName()).toBe("claude-4.5");
    expect(app.trigger("Model").getAttribute("aria-label")).toBe("Model: All");

    await app.keydown("Enter");
    expect(app.trigger("Model").getAttribute("aria-label")).toBe("Model: claude-4.5");

    await app.openFilter("Provider");
    await app.keydown("ArrowDown");
    await app.keydown("ArrowDown");
    await app.keydown("Enter");
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: openai");
    expect(app.trigger("Model").getAttribute("aria-label")).toBe("Model: All");
  });

  it("closes on Escape and restores focus to the trigger", async () => {
    const app = await mountDashboard();
    const input = await app.openFilter("Provider");
    expect(app.dom.document.activeElement).toBe(input);

    const escape = await app.keydown("Escape");
    expect(escape.defaultPrevented).toBe(true);
    expect(app.menu()).toBeNull();
    expect(app.trigger("Provider").getAttribute("aria-expanded")).toBe("false");
    expect(app.dom.document.activeElement).toBe(app.trigger("Provider"));
  });

  it("preserves IME composition while typed text still filters provider choices", async () => {
    const app = await mountDashboard();
    await app.openFilter("Provider");
    const input = app.searchInput();

    await act(async () => { input.dispatchEvent(new MiniEvent("compositionstart")); });
    await app.typeSearch("open");
    expect(app.searchInput().value).toBe("open");
    expect(app.choiceNames()).toEqual(["openai"]);

    const composingDown = await app.keydown("ArrowDown", { isComposing: true });
    expect(composingDown.defaultPrevented).toBe(false);
    expect(app.activeChoice()).toBeUndefined();

    const composingEnter = await app.keydown("Enter", { isComposing: true });
    expect(composingEnter.defaultPrevented).toBe(false);
    expect(app.menu()).not.toBeNull();
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: All");

    const safariComposingDown = await app.keydown("ArrowDown", { keyCode: 229 });
    expect(safariComposingDown.defaultPrevented).toBe(false);
    expect(app.activeChoice()).toBeUndefined();

    const safariComposingEscape = await app.keydown("Escape", { keyCode: 229 });
    expect(safariComposingEscape.defaultPrevented).toBe(false);
    expect(app.menu()).not.toBeNull();

    await act(async () => { input.dispatchEvent(new MiniEvent("compositionend")); });
    await app.keydown("ArrowDown");
    expect(app.activeName()).toBe("openai");
    await app.keydown("Enter");
    expect(app.trigger("Provider").getAttribute("aria-label")).toBe("Provider: openai");
  });
});
