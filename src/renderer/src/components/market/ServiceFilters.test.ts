import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "../../../../../tests/helpers/mini-dom.js";
import type { DiscoveryFilters } from "./ServiceFilters.js";

const maximumPriceMessage = "Enter an exact maximum price above zero and up to $100,000.";
const providerMessage = "Enter the full provider ID.";
const validProvider = "A".repeat(32);

let dom: MiniDom;
const unmounts: Array<() => Promise<void>> = [];

beforeEach(() => {
  dom = installMiniDom();
});

afterEach(async () => {
  for (const unmount of unmounts.splice(0)) await unmount();
  vi.unstubAllGlobals();
});

async function mount(filters: DiscoveryFilters = {}) {
  const { ServiceFilters } = await import("./ServiceFilters.js");
  const { createRoot } = await import("react-dom/client");
  const apply = vi.fn();
  const container = dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element;
  const root = createRoot(container);
  await act(async () => { root.render(createElement(ServiceFilters, { filters, apply })); });
  unmounts.push(async () => { await act(async () => root.unmount()); });
  return { apply };
}

const priceInput = () => dom.document.querySelector('[inputmode="decimal"]')!;
const providerInput = () => dom.document.querySelector('[autocomplete="off"]')!;
const alert = () => dom.document.querySelector('[role="alert"]');

async function enter(input: MiniElement, value: string) {
  await act(async () => {
    if (!("type" in input)) Object.assign(input, { type: "text" });
    input.value = value;
    input.dispatchEvent(new MiniEvent("input"));
  });
}

async function applyFilters() {
  await act(async () => {
    dom.document.querySelector("form")!.dispatchEvent(new MiniEvent("submit"));
  });
}

function expectInvalid(input: MiniElement, message: string) {
  const error = alert();
  expect(error?.textContent).toBe(message);
  expect(error?.getAttribute("id")).toBeTruthy();
  expect(dom.document.activeElement).toBe(input);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")).toBe(error!.getAttribute("id"));
}

function expectNoError(input: MiniElement) {
  expect(alert()).toBeNull();
  expect(input.getAttribute("aria-invalid")).toBeNull();
  expect(input.getAttribute("aria-describedby")).toBeNull();
}

it("focuses and describes the maximum price when Apply refuses it, then recovers", async () => {
  const { apply } = await mount();
  const price = priceInput();
  const provider = providerInput();
  await enter(price, "100001");
  await applyFilters();
  expect(apply).not.toHaveBeenCalled();
  expectInvalid(price, maximumPriceMessage);
  expect(provider.getAttribute("aria-invalid")).toBeNull();
  expect(provider.getAttribute("aria-describedby")).toBeNull();

  await enter(price, "20");
  expectNoError(price);
  await applyFilters();
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith({ maxPriceCents: 2000 });
});

it("focuses and describes the provider ID when Apply refuses it, then recovers", async () => {
  const { apply } = await mount();
  const price = priceInput();
  const provider = providerInput();
  await enter(provider, "not-a-provider");
  await applyFilters();
  expect(apply).not.toHaveBeenCalled();
  expectInvalid(provider, providerMessage);
  expect(price.getAttribute("aria-invalid")).toBeNull();
  expect(price.getAttribute("aria-describedby")).toBeNull();

  await enter(provider, validProvider);
  expectNoError(provider);
  await applyFilters();
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith({ provider: validProvider });
});

it("uses the existing validation order when both fields are invalid and recovers field by field", async () => {
  const { apply } = await mount();
  const price = priceInput();
  const provider = providerInput();
  await enter(price, "100001");
  await enter(provider, "not-a-provider");
  await applyFilters();
  expect(apply).not.toHaveBeenCalled();
  expectInvalid(price, maximumPriceMessage);

  await enter(price, "20");
  expectNoError(price);
  await applyFilters();
  expect(apply).not.toHaveBeenCalled();
  expectInvalid(provider, providerMessage);

  await enter(provider, validProvider);
  expectNoError(provider);
  await applyFilters();
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith({ maxPriceCents: 2000, provider: validProvider });
});

it("keeps valid price parsing and provider submission unchanged", async () => {
  const { apply } = await mount();
  await enter(priceInput(), "$1,234.50");
  await enter(providerInput(), validProvider);
  await applyFilters();
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith({ maxPriceCents: 123450, provider: validProvider });
});
