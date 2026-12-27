import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";
import { ServiceFilters, type DiscoveryFilters } from "../src/renderer/src/components/market/ServiceFilters.js";

afterEach(() => { vi.unstubAllGlobals(); });

async function open(initial: DiscoveryFilters) {
  const dom = installMiniDom();
  const { createRoot } = await import("react-dom/client");
  let filters = initial;
  const apply = vi.fn((next: DiscoveryFilters) => { filters = next; });
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const render = async () => {
    await act(async () => root.render(createElement(ServiceFilters, { filters, apply })));
    for (const option of dom.document.querySelectorAll("option")) option.value = option.getAttribute("value") ?? "";
  };
  await render();
  const input = (label: string) =>
    dom.document.querySelectorAll("label").find(one => one.textContent.startsWith(label))!.querySelector("input")!;
  return {
    dom,
    apply,
    input,
    render,
    async type(label: string, value: string) {
      await act(async () => {
        const field = input(label);
        Object.assign(field, { type: "text", value });
        field.dispatchEvent(new MiniEvent("input"));
      });
    },
    async choose(ariaLabel: string, value: string) {
      await act(async () => {
        const select = dom.document.querySelector(`select[aria-label="${ariaLabel}"]`)!;
        select.value = value;
        for (const option of select.options) Object.assign(option, { selected: option.value === value });
        select.dispatchEvent(new MiniEvent("change"));
      });
    },
    async submit() {
      await act(async () => { dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit")); });
    },
    async click(label: string) {
      await act(async () => {
        const button = buttonNamed(dom, label);
        if (!button) throw new Error(`no button named ${label}`);
        button.dispatchEvent(new MiniEvent("click"));
      });
    },
    async close() { await act(async () => root.unmount()); },
  };
}

it("reverts an invalid edit to the applied nondefault sort and price without applying again", async () => {
  const view = await open({});
  const revert = () => buttonNamed(view.dom, "Revert edits");
  const sort = () => view.dom.document.querySelector('select[aria-label="Sort by"]')!;
  try {
    expect(revert()!.hasAttribute("disabled")).toBe(true);

    await view.type("Max price ($)", "12.5");
    expect(view.input("Max price ($)").value).toBe("12.5");
    await view.choose("Sort by", "price_high");
    expect(revert()!.hasAttribute("disabled")).toBe(false);
    await view.submit();
    expect(view.apply).toHaveBeenCalledExactlyOnceWith({ maxPriceCents: 1250, sort: "price_high" });

    await view.render();
    expect(revert()!.hasAttribute("disabled")).toBe(true);

    await view.choose("Sort by", "price_low");
    await view.type("Max price ($)", "0");
    await view.submit();
    expect(view.dom.document.body.textContent).toContain("Enter an exact maximum price above zero and up to $100,000.");
    expect(view.apply).toHaveBeenCalledTimes(1);

    await view.click("Revert edits");
    expect(view.input("Max price ($)").value).toBe("12.5");
    expect(sort().options.some(option => option.getAttribute("value") === "price_high" &&
      (option as unknown as { selected?: boolean }).selected === true)).toBe(true);
    expect(view.dom.document.body.textContent).not.toContain("Enter an exact maximum price above zero and up to $100,000.");
    expect(revert()!.hasAttribute("disabled")).toBe(true);
    expect(view.apply).toHaveBeenCalledTimes(1);
  } finally { await view.close(); }
});
