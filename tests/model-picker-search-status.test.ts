import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const models = [
  { id: "alpha-one", label: "Alpha One" },
  { id: "alpha-two", label: "Alpha Two" },
  { id: "beta-one", label: "Beta One" },
] as const;

describe("model picker search status", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("announces zero, one and many catalog matches, clears on reset, and leaves Enter unchanged", async () => {
    vi.resetModules();
    const dom = installMiniDom();
    dom.window.agenc = { platform: "darwin" };
    const { createRoot } = await import("react-dom/client");
    const { ModelPickerDialog } = await import("../src/renderer/src/components/ModelPickerDialog.js");

    const picks: string[] = [];
    const render = async () => {
      const container = dom.document.createElement("div");
      dom.document.body.appendChild(container);
      const root = createRoot(container as unknown as Element);
      await act(async () => {
        root.render(createElement(ModelPickerDialog, {
          providerName: "Fixture Provider",
          providerId: "fixture",
          models,
          current: "",
          refreshing: false,
          onPick: (model: string) => picks.push(model),
          onClose: () => {},
        }));
      });
      return root;
    };

    const search = () => dom.document.querySelector("input.mp-search");
    const status = () => dom.document.querySelector('[role="status"]');
    const setSearch = async (value: string): Promise<void> => {
      const field = search();
      expect(field).not.toBeNull();
      await act(async () => {
        (field as unknown as { value: string }).value = value;
        field!.dispatchEvent(new MiniEvent("input"));
      });
    };

    let root = await render();
    expect(status()?.getAttribute("aria-live")).toBe("polite");
    expect(status()?.getAttribute("aria-atomic")).toBe("true");
    expect(status()?.getAttribute("class")).toContain("visually-hidden");
    expect(status()?.textContent).toBe("");

    await setSearch("beta");
    expect(status()?.textContent).toBe("1 model");

    await setSearch("alpha");
    expect(status()?.textContent).toBe("2 models");

    await setSearch("zz-custom");
    expect(status()?.textContent).toBe("No models match");
    expect(dom.document.querySelectorAll("button.mp-row.custom")).toHaveLength(1);
    expect(dom.document.querySelector("button.mp-row.custom")?.textContent).toContain("Use “zz-custom”");

    await setSearch("");
    expect(status()?.textContent).toBe("");

    await act(async () => { root.unmount(); });
    picks.length = 0;
    root = await render();

    await setSearch("alpha");
    await act(async () => {
      search()!.dispatchEvent(new MiniEvent("keydown", { key: "Enter" }));
    });
    expect(picks).toEqual(["alpha-one"]);

    await act(async () => { root.unmount(); });
  });
});
