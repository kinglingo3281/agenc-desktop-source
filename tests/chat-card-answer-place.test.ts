/**
 * Real test 12, tester B: after the person answered a Market card, the card moved below the agent's reply. Cards
 * were drawn after the whole turn, so the answer the agent wrote after the yes landed above the card. A card stays
 * where the agent asked for it: under the turn's work (the "Worked for" fold, or the running steps), above the
 * turn's answer, while it waits, after it is answered and as its one-line record after a relaunch. Core chats and
 * outside agents' chats alike. With the timeline switch off the cards stay after the turn, as before.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ApprovalView } from "../src/vendor/agenc-wallet/types.js";
import type { MarketOfferAsk, WorkerSetupCard } from "../src/shared/market.js";
import type { WireChatTurn } from "../src/shared/chatTurn.js";
import type { TranscriptItem } from "../src/renderer/src/store.js";
import { Transcript } from "../src/renderer/src/components/Transcript.js";
import { timelineStepTitle } from "../src/renderer/src/components/TimelineWork.js";
import { outsideTurnView } from "../src/renderer/src/outsideTurns.js";
import { ChatMarketCards, MarketChatCardsContext, type MarketChatCards } from "../src/renderer/src/components/market/ChatMarketCard.js";
import { noteChatCardOutcome, resetChatCardRecordsForTest } from "../src/renderer/src/components/market/chatCardRecords.js";

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return { get length() { return data.size; }, clear: () => data.clear(), getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null, removeItem: (key) => { data.delete(key); },
    setItem: (key, value) => { data.set(key, String(value)); } };
}

const usd = (amount: string, lamports: string) => ({ lamports, usdCents: Number(amount) * 100, quotedUsd: amount });
const post = (id: string): ApprovalView => ({
  id, jobId: `job_${id}`, agentId: "a1", agentName: "Claude Code", kind: "post", request: "One short sentence about the sea.", service: null,
  price: usd("0.1", "1000000"), deposits: usd("0", "0"), fees: usd("0.001", "10000"), fromMain: usd("0.101", "1010000"),
  createdAt: Date.now(), expiresAt: Date.now() + 600_000, terms: { reviewWindowSecs: 86_400 },
} as unknown as ApprovalView);
const offer = (id: string): MarketOfferAsk => ({
  id, kind: "new", agentId: "a1", agentName: "My assistant", name: "Sea haiku", description: "One haiku about the sea.",
  priceCents: 20, createdAt: Date.now(), funding: null, quote: null, note: null, chatSessionId: "chat-1",
} as unknown as MarketOfferAsk);

const u1: TranscriptItem = { kind: "user", id: "u1", text: "On the Market, post a request for one short sentence about the sea.", delivery: "committed" };
const note: TranscriptItem = { kind: "assistant", id: "n1", text: "I will post it now." } as TranscriptItem;
const call = (state: "running" | "done"): TranscriptItem => ({ kind: "tool", id: "t1", requestId: "t1", toolName: "market_post",
  input: { request: "One short sentence about the sea." }, state, ...(state === "done" ? { settled: true, output: "posted" } : {}) } as TranscriptItem);
const answer: TranscriptItem = { kind: "assistant", id: "a1", text: "Posted. The request is live on the Market. Anyone can take it now; when someone hands in the sentence, it comes back here for you to look at before anything is paid, and if nobody takes it in seven days the reward comes back to your balance by itself." } as TranscriptItem;
const r1: TranscriptItem = { kind: "turn-result", id: "r1", ok: true, text: "", turnId: "t1", stopReason: "completed", durationMs: 4_000 };
const u2: TranscriptItem = { kind: "user", id: "u2", text: "Thanks, that is all.", delivery: "committed" };
const a2: TranscriptItem = { kind: "assistant", id: "a2", text: "You are welcome." } as TranscriptItem;
const r2: TranscriptItem = { kind: "turn-result", id: "r2", ok: true, text: "", turnId: "t2", stopReason: "completed" };

function cardsValue(cards: Partial<MarketChatCards>): MarketChatCards {
  return { approvals: [], offerAsks: [], workAsks: [], workerSetup: [], chats: {},
    decide: async () => {}, decideOffer: async () => {}, openMarket: () => {}, ...cards };
}

function render(items: readonly TranscriptItem[], cards: Partial<MarketChatCards>, options: { streaming?: boolean; timeline?: boolean } = {}): string {
  const userIds = items.filter((item) => item.kind === "user").map((item) => item.id);
  return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cardsValue(cards) }, createElement(Transcript, {
    items, streaming: options.streaming ?? false, timeline: options.timeline ?? true,
    marketCards: createElement(ChatMarketCards, { sessionId: "chat-1" }),
    marketCardsAt: (at: string | null, last: boolean) => createElement(ChatMarketCards, { key: `cards-${at ?? ""}`, sessionId: "chat-1", at, last, userIds }),
  })));
}

const at = (html: string, text: string): number => {
  const index = html.indexOf(text);
  expect(index, text).toBeGreaterThan(-1);
  return index;
};

beforeEach(() => { vi.stubGlobal("localStorage", memoryStorage()); resetChatCardRecordsForTest(); });
afterEach(() => { vi.unstubAllGlobals(); resetChatCardRecordsForTest(); });

describe("a Market card stays above the agent's answer", () => {
  const card = post("ap_1");
  const chats = { ap_1: "chat-1" };

  it("waits under the running steps of the turn that asked", () => {
    const html = render([u1, note, call("running")], { approvals: [card], chats }, { streaming: true });
    expect(at(html, "data-chat-market-card=\"ap_1\"")).toBeGreaterThan(at(html, "On the Market, post a request"));
  });

  it("after the yes, the reply the agent writes comes below the card, while the turn runs and once it ended", () => {
    const running = render([u1, note, call("done"), answer], { approvals: [card], chats }, { streaming: true });
    expect(at(running, "data-chat-market-card=\"ap_1\"")).toBeLessThan(at(running, "Posted. The request is live"));
    // The turn ended: its work folds under "Worked for", the card comes under that line and over the answer.
    const ended = render([u1, note, call("done"), answer, r1], { approvals: [card], chats });
    const cardAt = at(ended, "data-chat-market-card=\"ap_1\"");
    expect(cardAt).toBeGreaterThan(at(ended, "Worked for"));
    expect(cardAt).toBeLessThan(at(ended, "Posted. The request is live"));
    expect(ended.split("data-chat-market-card=\"ap_1\"").length).toBe(2);
  });

  it("an AgenC chat's offer card keeps the same place, and a later turn does not move it", () => {
    render([u1, call("done"), answer, r1], { offerAsks: [offer("offer_1")] });
    const html = render([u1, call("done"), answer, r1, u2, a2, r2], { offerAsks: [offer("offer_1")] });
    const cardAt = at(html, "data-chat-market-card=\"offer_1\"");
    expect(cardAt).toBeGreaterThan(at(html, "Worked for"));
    expect(cardAt).toBeLessThan(at(html, "Posted. The request is live"));
    expect(cardAt).toBeLessThan(at(html, "Thanks, that is all."));
  });

  it("after a relaunch the card's one-line record is in the same place", () => {
    render([u1, call("done"), answer, r1], { approvals: [card], chats });
    noteChatCardOutcome("ap_1", "declined", "You said no. Nothing was paid.");
    resetChatCardRecordsForTest();
    const html = render([u1, call("done"), answer, r1, u2, a2, r2], {});
    const recordAt = at(html, "Claude Code asked to post a request for $0.10: One short sentence about the sea. You said no. Nothing was paid.");
    expect(recordAt).toBeGreaterThan(at(html, "Worked for"));
    expect(recordAt).toBeLessThan(at(html, "Posted. The request is live"));
    expect(recordAt).toBeLessThan(at(html, "Thanks, that is all."));
  });

  it("with the timeline switch off, cards stay after the turn as before", () => {
    render([u1, call("done"), answer, r1], { approvals: [card], chats }, { timeline: false });
    const html = render([u1, call("done"), answer, r1, u2, a2, r2], { approvals: [card], chats }, { timeline: false });
    const cardAt = at(html, "data-chat-market-card=\"ap_1\"");
    expect(cardAt).toBeGreaterThan(at(html, "Posted. The request is live"));
    expect(cardAt).toBeLessThan(at(html, "Thanks, that is all."));
  });
});

describe("an outside agent's chat", () => {
  const head = { id: "t1", source: "outside" as const, agent: { kind: "claude-code" }, startedAt: 1, usage: { mark: "missing" as const } };
  const user = { type: "message" as const, id: "user-c1", role: "user" as const, text: "On the Market, post a request for one sentence.", final: true };
  const step = (state: "running" | "done") => ({ type: "step" as const, id: "s1", kind: "market" as const, tool: "mcp__agenc_market__market_post",
    state, input: { request: "One sentence." }, ...(state === "done" ? { output: "posted" } : {}) });
  const reply = { type: "message" as const, id: "a1", role: "agent" as const, text: "Posted it. It is open on the Market now. Anyone can take it now; when someone hands in the sentence, it comes back here for you to look at before anything is paid, and if nobody takes it in seven days the reward comes back to your balance by itself.", final: true };

  function draw(turns: readonly WireChatTurn[], streaming: boolean): string {
    const view = outsideTurnView(turns, streaming, timelineStepTitle);
    const userIds = view.items.filter((item) => item.kind === "user").map((item) => item.id);
    return renderToStaticMarkup(createElement(MarketChatCardsContext.Provider, { value: cardsValue({ approvals: [post("ap_9")], chats: { ap_9: "oa-1" } }) },
      createElement(Transcript, { items: view.items, streaming, sessionKey: "oa-1", timeline: true, timelineTurns: view.turns,
        marketCardsAt: (at: string | null, last: boolean) => createElement(ChatMarketCards, { key: `cards-${at ?? ""}`, sessionId: "oa-1", at, last, userIds }) })));
  }

  it("draws the agent's reply after the yes below the card", () => {
    const waiting = draw([{ ...head, parts: [user, step("running")] } as unknown as WireChatTurn], true);
    expect(at(waiting, "data-chat-market-card=\"ap_9\"")).toBeGreaterThan(at(waiting, "On the Market, post a request"));
    const live = draw([{ ...head, parts: [user, step("done"), reply] } as unknown as WireChatTurn], true);
    expect(at(live, "data-chat-market-card=\"ap_9\"")).toBeLessThan(at(live, "Posted it. It is open"));
    const ended = draw([{ ...head, endedAt: 9, end: { state: "done" }, parts: [user, step("done"), reply] } as unknown as WireChatTurn], false);
    expect(at(ended, "data-chat-market-card=\"ap_9\"")).toBeLessThan(at(ended, "Posted it. It is open"));
  });
});

describe("a second setup card of the same agent, for another model", () => {
  const setup = (id: string): WorkerSetupCard => ({ agentId: "a1", name: "My assistant", recipient: "R", network: "mainnet", funding: null, id, room: { downloadBytes: 0, switchOn: false },
    paid: { agent: "claude-code", name: "Claude Code", roomMissing: false, roomBytes: 0, choose: false, uses: "Paid jobs use your Claude Code login on this computer." } });
  const chats = { "setup:a1": "chat-1" };

  it("stands in the turn that asked for it, not where the first one was answered", () => {
    const first = render([u1, note, call("done"), answer, r1], { workerSetup: [setup("paid:a1:claude-code:1")], chats });
    expect(at(first, "data-chat-market-card=\"setup:a1\"")).toBeLessThan(at(first, "Posted. The request is live"));
    noteChatCardOutcome("setup:a1", "answered", "Claude Code is set up for paid jobs.");
    const second = render([u1, note, call("done"), answer, r1, u2, a2, r2], { workerSetup: [setup("paid:a1:claude-code:2")], chats });
    expect(at(second, "data-chat-market-card=\"setup:a1\"")).toBeGreaterThan(at(second, "Thanks, that is all."));
    expect(second).toContain("Approve worker setup");
    // It stays there once it is drawn, as every card does.
    const u3: TranscriptItem = { kind: "user", id: "u3", text: "And one thing more.", delivery: "committed" };
    const later = render([u1, note, call("done"), answer, r1, u2, a2, r2, u3], { workerSetup: [setup("paid:a1:claude-code:2")], chats });
    expect(at(later, "data-chat-market-card=\"setup:a1\"")).toBeLessThan(at(later, "And one thing more."));
  });
});

