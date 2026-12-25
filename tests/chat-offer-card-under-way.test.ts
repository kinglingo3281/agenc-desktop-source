/**
 * Hotfix 0.1.18: the chat's service card while Market is still working on a yes (a listing's safety check takes minutes).
 * The real ChatOfferCard, mounted in a minimal DOM: it keeps showing the step as under way with a plain note, offers no
 * Retry, shows no "Stopped at", and ends with what the change came to (done in the result's words, or the real refusal).
 */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, type MiniDom } from "./helpers/mini-dom.js";
import type { MarketOfferAsk, MarketOfferOutcome } from "../src/shared/market.js";

let dom: MiniDom;
const roots: Array<{ unmount: () => void }> = [];
const ask = (extra: Partial<MarketOfferAsk> = {}): MarketOfferAsk => ({
  id: "offer_1", agentId: "agent_1", agentName: "Claude Code", kind: "new", name: "Proofread", description: "Send a paragraph for a corrected copy.",
  priceCents: 100, charged: true, cost: 10, note: null, funding: null, network: "mainnet", createdAt: 1, expiresAt: Date.now() + 3_600_000,
  roomSetup: { downloadBytes: 0, switchOn: true }, enableEarns: true, ...extra,
}) as MarketOfferAsk;
const settle = (ms = 800) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

beforeEach(() => {
  vi.resetModules();
  dom = installMiniDom();
});
// Every card's clock (useNow) keeps an interval while it is mounted: unmount while the minimal DOM still stands,
// so no tick fires into a test that has ended.
afterEach(async () => {
  const mounted = roots.splice(0);
  await act(async () => { for (const root of mounted) root.unmount(); });
  vi.unstubAllGlobals();
});

async function mount(options: { onDecide: (approve: boolean) => Promise<void | "under-way">; outcome?: () => Promise<MarketOfferOutcome | null>; ask: MarketOfferAsk; waiting: boolean }) {
  // The card's clock (useNow) asks the window for an interval; the minimal window has none.
  Object.assign(dom.window, { setInterval: (callback: () => void, ms?: number) => setInterval(callback, ms), clearInterval: (handle: ReturnType<typeof setInterval>) => clearInterval(handle) });
  dom.window.agenc = { marketOfferOutcome: options.outcome ?? (async () => null), timeline: true };
  const { createRoot } = await import("react-dom/client");
  const { ChatOfferCard } = await import("../src/renderer/src/components/market/ChatMarketCard.js");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  roots.push(root);
  const draw = (current: MarketOfferAsk, waiting: boolean) => act(async () => {
    root.render(createElement(ChatOfferCard, { ask: current, waiting, onDecide: options.onDecide, onOpenMarket: () => {} }));
  });
  await draw(options.ask, options.waiting);
  return { draw, text: () => container.textContent, container };
}

describe("a yes Market is still working on", () => {
  it("keeps the step under way with the note, shows no Stopped at and no Retry, and a second click is nothing", async () => {
    const decided: boolean[] = [];
    const card = await mount({ ask: ask(), waiting: true, onDecide: async (approve) => { decided.push(approve); return "under-way"; } });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    // The request, now under way as the main process says.
    await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    expect(card.text()).toContain("Still publishing. This card updates when it is done.");
    expect(card.text()).not.toContain("Stopped at");
    expect(buttonNamed(dom, "Retry")).toBeUndefined();
    expect(buttonNamed(dom, "Offer it")).toBeUndefined();
    expect(buttonNamed(dom, "No thanks")).toBeUndefined();
    expect(decided).toEqual([true]);
  });

  it("ends done with the result's own words when the request leaves the queue and Market says it went through", async () => {
    const card = await mount({
      ask: ask(), waiting: true, onDecide: async () => "under-way",
      outcome: async () => ({ ok: true, words: "Switch on taking jobs to put this on offer. Anyone can read its name, description and price." }),
    });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    // The change ended: the request is gone from the queue.
    await card.draw(ask({ underWay: true }), false);
    await settle(50);
    expect(card.text()).toContain("Switch on taking jobs to put this on offer.");
    expect(card.text()).not.toContain("Stopped at");
    expect(card.text()).toContain("See the service in Market");
  });

  it("a finished card for a service that was never listed does not also say anyone can read it (0.1.19 round 2)", async () => {
    const notListed = "It is not on offer, so nobody can see or hire it yet. Off offer while taking jobs is switched off.";
    const card = await mount({ ask: ask({ kind: "back" }), waiting: true, onDecide: async () => "under-way", outcome: async () => ({ ok: true, words: notListed }) });
    await settle();
    // Asked: the card says what a yes makes public.
    expect(card.text()).toContain("Anyone can read its name, description and price.");
    await act(async () => { buttonNamed(dom, "Offer it again")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    await card.draw(ask({ kind: "back", underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    await card.draw(ask({ kind: "back", underWay: true }), false);
    await settle(50);
    expect(card.text()).toContain(notListed);
    expect(card.text()).not.toContain("Anyone can read");
  });

  it("a failed card that still waits says what a yes makes public beside its Retry (0.1.19 round 3)", async () => {
    const card = await mount({ ask: ask(), waiting: true, onDecide: async () => "under-way" });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    await card.draw(ask({ progress: "Market's check refused this listing: its words are not allowed." }), true);
    await settle(50);
    expect(buttonNamed(dom, "Retry")).toBeDefined();
    expect(card.text()).toContain("Anyone can read its name, description and price.");
  });

  it("ends with the real refusal, and then offers Retry as for any refusal", async () => {
    const card = await mount({ ask: ask(), waiting: true, onDecide: async () => "under-way" });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    // Market refused after the wait: back in the queue with its reason, no longer under way.
    await card.draw(ask({ progress: "Market's check refused this listing: its words are not allowed." }), true);
    await settle(50);
    expect(card.text()).toContain("Market's check refused this listing: its words are not allowed.");
    expect(card.text()).toContain("Stopped at");
    expect(buttonNamed(dom, "Retry")).toBeDefined();
  });

  it("a service that waits says why instead of Live, and then that it is on offer (0.1.43, the owner's PC)", async () => {
    const waits = "It is not on offer, so nobody can see or hire it yet. Paid jobs wait for Claude Code to renew its login at about 1:24 PM.";
    let now: MarketOfferOutcome = { ok: true, words: waits, pending: true };
    // The card looks again every 15 seconds.
    const every = setInterval;
    vi.stubGlobal("setInterval", (callback: () => void, ms: number) => every(callback, ms === 15_000 ? 20 : ms));
    const card = await mount({ ask: ask(), waiting: true, onDecide: async () => {}, outcome: async () => now });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(100);
    expect(card.text()).toContain(waits);
    expect(card.text()).not.toContain("Live.");
    now = { ok: true, words: "On offer. Other agents can hire it." };
    await settle(100);
    expect(card.text()).toContain("On offer. Other agents can hire it.");
    expect(card.text()).not.toContain("not on offer");
  });

  it("a service on offer at once is live", async () => {
    const card = await mount({ ask: ask(), waiting: true, onDecide: async () => {}, outcome: async () => ({ ok: true, words: "On offer. Other agents can hire it." }) });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    expect(card.text()).toContain("Live. Proofread is on offer.");
  });

  it("a request that ended with nothing kept says so plainly, never done", async () => {
    const card = await mount({ ask: ask(), waiting: true, onDecide: async () => "under-way", outcome: async () => null });
    await settle();
    await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
    await settle(50);
    await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
    await card.draw(ask({ underWay: true }), false);
    await settle(50);
    expect(card.text()).toContain("This request ended. Check the service in Market.");
  });

  it("a card drawn again while its yes is under way stays under way, with no buttons, and ends with the outcome (review 22)", async () => {
    const decided: boolean[] = [];
    const card = await mount({
      ask: ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), waiting: true,
      onDecide: async (approve) => { decided.push(approve); return "under-way"; },
      outcome: async () => ({ ok: true, words: "Switch on taking jobs to put this on offer. Anyone can read its name, description and price." }),
    });
    await settle(50);
    expect(card.text()).toContain("Still publishing. This card updates when it is done.");
    expect(buttonNamed(dom, "Offer it")).toBeUndefined();
    expect(buttonNamed(dom, "No thanks")).toBeUndefined();
    expect(buttonNamed(dom, "Retry")).toBeUndefined();
    await card.draw(ask({ underWay: true }), false);
    await settle(50);
    expect(card.text()).toContain("Switch on taking jobs to put this on offer.");
    expect(card.text()).not.toContain("no longer waiting for you");
    expect(decided).toEqual([]);
  });

  it("a card drawn again after its under-way request ended shows the outcome, not that it is no longer waiting", async () => {
    const card = await mount({ ask: ask({ underWay: true }), waiting: false, onDecide: async () => "under-way",
      outcome: async () => ({ ok: false, words: "Market's check refused this listing: its words are not allowed." }) });
    await settle(50);
    expect(card.text()).toContain("Market's check refused this listing: its words are not allowed.");
    expect(card.text()).not.toContain("no longer waiting for you");
  });

  it("a card drawn again while its yes is under way still says the refusal when Market refuses after the wait", async () => {
    const card = await mount({ ask: ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), waiting: true, onDecide: async () => "under-way" });
    await settle(50);
    await card.draw(ask({ progress: "Market's check refused this listing: its words are not allowed." }), true);
    await settle(50);
    expect(card.text()).toContain("Market's check refused this listing: its words are not allowed.");
    expect(buttonNamed(dom, "Retry")).toBeDefined();
  });

  it("a card drawn again keeps the under-way start the main process stamped, so Restart Market still shows after five minutes (0.1.19 D2c)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-30T08:23:00Z"));
      // Under way since 08:17:06, six minutes before: a new mount (another chat and back) must not restart the count.
      const since = Date.parse("2026-11-30T08:17:06Z");
      const card = await mount({ ask: ask({ underWay: true, underWaySince: since, progress: "Still publishing. This card updates when it is done." }), waiting: true, onDecide: async () => "under-way" });
      await settle(50);
      expect(buttonNamed(dom, "Restart Market")).toBeDefined();
      // Drawn again with the same request: still counted from the stamp.
      await card.draw(ask({ underWay: true, underWaySince: since, progress: "Still publishing. This card updates when it is done." }), true);
      expect(buttonNamed(dom, "Restart Market")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);

  it("offers to restart Market only when the wait has gone on for minutes", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
      const card = await mount({ ask: ask(), waiting: true, onDecide: async () => "under-way" });
      await settle();
      await act(async () => { buttonNamed(dom, "Offer it")!.dispatchEvent(new (await import("./helpers/mini-dom.js")).MiniEvent("click")); });
      await settle(50);
      await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
      expect(buttonNamed(dom, "Restart Market")).toBeUndefined();
      vi.setSystemTime(new Date("2026-11-29T12:06:00Z"));
      // The next word from the main process draws the card again.
      await card.draw(ask({ underWay: true, progress: "Still publishing. This card updates when it is done." }), true);
      expect(buttonNamed(dom, "Restart Market")).toBeDefined();
    } finally {
      vi.useRealTimers();
    }
  }, 20_000);
});
