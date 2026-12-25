import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatCards, notingChatCards } from "./chatCards.js";
import { WorkPrices } from "./workPrices.js";
import { WorkAnswers, workAnswers } from "./workAnswers.js";
import { createRoomResultWatch, EVENT_LOOK_GAP_MS, EVENT_SETTLE_MS, noteSubmitCard, ROOM_RESULT_GAP_MS, ROOM_RESULT_READS, ROOM_RESULT_SLOW_MS, workerOfJob } from "./roomResultReady.js";

const money = (lamports: string, usdCents: number | null = 1) => ({ lamports, usdCents });

function quote(id: string, action: "claim" | "submit", task = "task1", expiresAt = Date.now() + 300_000) {
  return {
    id, agentId: "a1", action, expiresAt, charge: money("0", 0), dailyRemaining: money("0", 0), flows: [], balances: [],
    job: { task, ...(action === "submit" && { claimId: "work_claim", roomResult: true }), title: "One short sentence about the sea", reward: money("1000000", 10), payout: money("1000000", 10), deposit: money("0", 0), networkFee: money("5000", 0) },
  };
}

function wallet(state: { held: { task: string; canSubmit: boolean } | null; pending: ReturnType<typeof quote>[]; earn?: { state: string; enabled: boolean } }) {
  const calls: string[] = [];
  let next = 0;
  const call = vi.fn(async (method: string, params: unknown) => {
    calls.push(method);
    if (method === "overview") return { ok: true as const, result: { agents: [{ id: "a1", name: "My assistant", earn: { heldChosenJob: state.held !== null, ...(state.earn ?? {}) } }] } };
    if (method === "work.pending") return { ok: true as const, result: state.pending };
    if (method === "work.list") return { ok: true as const, result: { jobs: [], next: null, held: state.held && { claimId: "work_claim", roomResult: true, ...state.held, cleanup: false, ownerDecision: false } } };
    if (method === "work.quote") {
      const made = quote(`work_submit_${next++}`, "submit", (params as { task: string }).task);
      Object.assign(made.job, state.held);
      state.pending.push(made);
      return { ok: true as const, result: made };
    }
    return { ok: false as const };
  });
  return { call, calls };
}

describe("a room result that is ready asks for its Submit card by itself (rt14-a bug 1)", () => {
  it("pins the watched result when the wallet can check the saved hash", async () => {
    const held = { task: "task1", canSubmit: true, resultHash: "a".repeat(64) };
    const { call } = wallet({ held, pending: [] });
    const watch = createRoomResultWatch({ cards: new ChatCards(), answers: new WorkAnswers(), call: async (method, params) =>
      method === "overview" ? { ok: true, result: { capabilities: ["own-delivery-v2"], agents: [{ id: "a1", earn: { heldChosenJob: true } }] } }
        : call(method, params) });
    try {
      await watch.check();
      expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "task1", action: "submit", expectedResultHash: held.resultHash });
    } finally { watch.dispose(); }
  });

  it("asks for the submit quote once the held job can be submitted, in the chat that took the job", async () => {
    const state = { held: { task: "task1", canSubmit: false }, pending: [quote("work_claim", "claim")] };
    const { call, calls } = wallet(state);
    const cards = new ChatCards();
    cards.note("work_claim", "chat-1");
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards, answers, everyMs: 60_000, now: () => clock });
    await watch.check();
    expect(calls).not.toContain("work.quote");
    expect(call).toHaveBeenCalledWith("work.list", { agentId: "a1", resultWatch: true });
    // The claim was approved, the room works; then its result is ready, with no chat turn running.
    state.pending = [];
    state.held.canSubmit = true;
    clock += ROOM_RESULT_GAP_MS;
    await watch.check();
    expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "task1", action: "submit" });
    expect(state.pending.map(q => q.action)).toEqual(["submit"]);
    expect(cards.sessionOf("work_submit_0")).toBe("chat-1");
    // The agent's next list says the card waits.
    expect(answers.report("a1")).toEqual([expect.objectContaining({ card: "Submit result: One short sentence about the sea", outcome: "waiting" })]);
    // A second look while the card waits asks for nothing more.
    clock += ROOM_RESULT_GAP_MS;
    await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("draws the Submit card in the chat that took the job when the claim was approved before the watch looked (rt15-a 4)", async () => {
    // The claim card was raised and approved within one look: the watch never saw it pending.
    const state = { held: { task: "task1", canSubmit: true }, pending: [] as ReturnType<typeof quote>[] };
    const { call } = wallet(state);
    const cards = new ChatCards();
    const chat = notingChatCards({ role: "agent", agentId: "a1", close: () => {}, call: (async () => quote("work_claim", "claim")) as never }, "chat-1", cards);
    await chat.call("work.quote", { agentId: "a1", task: "task1", action: "claim" } as never);
    expect(cards.sessionOfJob("task1", "a1", "work_claim")).toBe("chat-1");
    const watch = createRoomResultWatch({ call, cards, answers: new WorkAnswers(), everyMs: 60_000 });
    await watch.check();
    expect(cards.sessionOf("work_submit_0")).toBe("chat-1");
    watch.dispose();
  });

  it("does not ask again for a job whose Submit card the person declined", async () => {
    const state = { held: { task: "task1", canSubmit: true }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state);
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock });
    await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    answers.answered("work_submit_0", false); // the person's no, before it ran out
    state.pending = [];
    for (let i = 0; i < 5; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("asks again after a yes that did not go through, and once for a result revised after a correction (money review 7)", async () => {
    const state = { held: { task: "task1", canSubmit: true, resultHash: "r1" }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state as never);
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock });
    await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    // Yes, but the submit failed before it was sent: the wallet took the card off its list anyway.
    answers.answered("work_submit_0", true, "Other jobs have reserved this money.");
    state.pending = [];
    clock += ROOM_RESULT_GAP_MS; await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(2);
    // The person sent the result back for a correction (no answer on the card) and then said no to nothing:
    // the revised result, with a new hash, is asked about once.
    state.pending = [];
    state.held = { task: "task1", canSubmit: false, resultHash: "r1" } as never;
    clock += ROOM_RESULT_GAP_MS; await watch.check();
    state.held = { task: "task1", canSubmit: true, resultHash: "r2" } as never;
    clock += ROOM_RESULT_GAP_MS; await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(3);
    // A no to the revised result is kept: not asked again.
    answers.answered("work_submit_2", false);
    state.pending = [];
    for (let i = 0; i < 5; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(3);
    watch.dispose();
  });

  it("asks nothing while no job is held, and leaves the agent's own submit card alone", async () => {
    const idle = wallet({ held: null, pending: [] });
    const first = createRoomResultWatch({ call: idle.call, cards: new ChatCards(), answers: new WorkAnswers() });
    await first.check();
    expect(idle.calls).toEqual(["overview", "work.pending"]);
    first.dispose();
    const own = wallet({ held: { task: "task1", canSubmit: true }, pending: [quote("work_own", "submit")] });
    const second = createRoomResultWatch({ call: own.call, cards: new ChatCards(), answers: new WorkAnswers() });
    await second.check();
    expect(own.calls).not.toContain("work.quote");
    expect(own.calls).not.toContain("work.list");
    second.dispose();
  });

  it("reads a held job that never becomes ready at most every 20 s, and at most its budget in all (money reviews 2 to 5)", async () => {
    // Earns off, no room or a run that hung: canSubmit stays false for days. Each read of the held job
    // asks the network about ten things, and AgenC's connection allows 20,000 a day.
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    // Six hours of looks every 5 s: the timer, events, the agent's own calls.
    for (let t = 0; t <= 6 * 3_600_000; t += 5_000) { clock = 1_000_000 + t; await watch.check(); }
    const lists = calls.filter(m => m === "work.list").length;
    // The budget, then one read every 10 minutes (money review 6): at most 150 plus 36 in six hours.
    expect(lists).toBeGreaterThan(ROOM_RESULT_READS);
    expect(lists).toBeLessThanOrEqual(ROOM_RESULT_READS + (6 * 3_600_000) / ROOM_RESULT_SLOW_MS);
    // Never two reads within the gap: the budget lasts at least ROOM_RESULT_READS gaps (50 minutes).
    expect(ROOM_RESULT_READS * ROOM_RESULT_GAP_MS).toBeGreaterThanOrEqual(50 * 60_000);
    // Another job held later gets its own budget.
    const idle = state.held; state.held = null as never; clock += ROOM_RESULT_GAP_MS; await watch.check();
    state.held = { ...idle, task: "task2" }; clock += ROOM_RESULT_GAP_MS; await watch.check();
    expect(calls.filter(m => m === "work.list").length).toBe(lists + 1);
    watch.dispose();
  });

  it("offers a result that is ready at 25 minutes with no event from the wallet (money reviews 3 and 4)", async () => {
    // The first run hits its 15 minute limit, the worker tries again at 16 minutes, and the result is
    // ready at 25 minutes. The wallet sends no event then: the watch's own looks find it.
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    for (let t = 0; t <= 26 * 60_000; t += 20_000) {
      clock = 1_000_000 + t;
      if (t >= 15 * 60_000 && t < 16 * 60_000) state.earn = { state: "watching", enabled: true };
      if (t >= 16 * 60_000) state.earn = { state: "working", enabled: true };
      if (t >= 25 * 60_000) state.held.canSubmit = true;
      await watch.check();
    }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("offers the result of a job that may take two hours within two minutes, with no more reads than any other", async () => {
    const MINUTE = 60_000, jobMs = vi.fn(() => 120 * MINUTE);
    const run = async (readyAt: number, long: boolean) => {
      const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
      const { call, calls } = wallet(state);
      let clock = 1_000_000, offered = 0;
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000, ...(long && { jobMs }) });
      for (let t = 0; t <= 3 * 60 * MINUTE && !offered; t += 20_000) {
        clock = 1_000_000 + t;
        state.held.canSubmit = t >= readyAt;
        await watch.check();
        if (calls.includes("work.quote")) offered = t;
      }
      watch.dispose();
      return { late: (offered - readyAt) / MINUTE, reads: calls.filter(m => m === "work.list").length };
    };
    // A quick job at max effort is noticed as fast as any.
    expect((await run(10 * MINUTE, true)).late).toBeLessThan(0.5);
    for (const minutes of [31, 64.5, 99, 119]) {
      const { late, reads } = await run(minutes * MINUTE, true);
      expect(late).toBeLessThanOrEqual(2);
      expect(reads).toBeLessThanOrEqual(ROOM_RESULT_READS);
    }
    // Without the longer time it came up to ten minutes late.
    expect((await run(61 * MINUTE, false)).late).toBeGreaterThan(8);
  });

  it("stays within its budget when the room's self-test keeps failing, working then error every minute (money review 5)", async () => {
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    vi.useFakeTimers();
    try {
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
      for (let t = 0; t <= 6 * 3_600_000; t += 10_000) {
        clock = 1_000_000 + t;
        state.earn = { state: Math.floor(t / 60_000) % 2 === 0 ? "working" : "error", enabled: true };
        // Each change of state comes with a wallet "overview" event, and the timer looks too.
        watch.onEvent({ type: "overview" } as never);
        await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS + 10);
        await watch.check();
      }
      expect(calls.filter(m => m === "work.list").length).toBeLessThanOrEqual(ROOM_RESULT_READS + (6 * 3_600_000) / ROOM_RESULT_SLOW_MS);
      watch.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("gives a held job a new budget only when the person switches Earns back on", async () => {
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    for (let i = 0; i < ROOM_RESULT_READS + 20; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    // 150 in the budget, then the slow lane's one read every 10 minutes (20 more looks of 20 s: none due).
    expect(calls.filter(m => m === "work.list").length).toBe(ROOM_RESULT_READS);
    // Earns off, then on again by the person: the room runs, and its result is offered.
    state.earn = { state: "off", enabled: false }; clock += ROOM_RESULT_GAP_MS; await watch.check();
    state.earn = { state: "working", enabled: true }; clock += ROOM_RESULT_GAP_MS; await watch.check();
    state.held.canSubmit = true; clock += ROOM_RESULT_GAP_MS; await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("still offers a result ready after the budget, read in the slow lane (money review 6)", async () => {
    // The job spec host did not answer for 51 minutes, then the room ran: ready at 57 minutes.
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    for (let t = 0; t <= 70 * 60_000; t += 20_000) {
      clock = 1_000_000 + t;
      if (t >= 57 * 60_000) state.held.canSubmit = true;
      await watch.check();
      if (t <= 67 * 60_000 && calls.includes("work.quote")) break;
    }
    expect(clock - 1_000_000).toBeLessThanOrEqual(67 * 60_000);
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("learns the agent's next held job in the slow lane, and gives it a fresh budget (money review 6)", async () => {
    // Job A spends its budget; then job B is held, with no look that saw nothing held in between.
    const state = { held: { task: "taskA", canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state);
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    for (let i = 0; i < ROOM_RESULT_READS; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    state.held = { task: "taskB", canSubmit: true };
    for (let t = 0; t <= ROOM_RESULT_SLOW_MS + ROOM_RESULT_GAP_MS; t += ROOM_RESULT_GAP_MS) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "taskB", action: "submit" });
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("raises no second Submit card while a yes is still on its way, and one after it failed (money review 9)", async () => {
    const state = { held: { task: "task1", canSubmit: true, resultHash: "r1" }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state as never);
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock });
    await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    // The person said yes: the wallet took the card off its list and is still sending, nothing recorded yet.
    state.pending = [];
    for (let i = 0; i < 3; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    // Then that yes failed: one new card.
    answers.answered("work_submit_0", true, "Review a new job quote.");
    clock += ROOM_RESULT_GAP_MS; await watch.check();
    expect(calls.filter(m => m === "work.quote")).toHaveLength(2);
    watch.dispose();
  });

  it("keeps the person's no even when the agent heard it first (money review 9)", async () => {
    const state = { held: { task: "task1", canSubmit: true, resultHash: "r1" }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state as never);
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock });
    await watch.check();
    answers.answered("work_submit_0", false);
    state.pending = [];
    // The agent's market_work list tells it about the no before the watch looks.
    answers.report("a1");
    for (let i = 0; i < 3; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    watch.dispose();
  });

  it("keeps the person's no to the agent's own Submit card (money review 10)", async () => {
    const own = { ...quote("work_own", "submit"), job: { ...quote("work_own", "submit").job, resultHash: "r1" } };
    const state = { held: { task: "task1", canSubmit: true, resultHash: "r1" }, pending: [own] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state as never);
    const answers = new WorkAnswers();
    let clock = 1_000_000;
    vi.useFakeTimers();
    try {
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock });
      await watch.check();
      expect(calls).not.toContain("work.quote");
      // The person says no to the agent's own card; it leaves the wallet's list.
      answers.answered("work_own", false);
      state.pending = [];
      watch.onEvent({ type: "overview" } as never);
      await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS + 10);
      for (let i = 0; i < 3; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
      expect(calls.filter(m => m === "work.quote")).toHaveLength(0);
      watch.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("looks again after a read that failed, so a result ready later still gets its card (money review 11)", async () => {
    vi.useFakeTimers();
    try {
      const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[] };
      const base = wallet(state);
      let lists = 0;
      const call = vi.fn(async (method: string, params: unknown) => {
        if (method === "work.list" && ++lists === 5) return { ok: false as const };
        return base.call(method, params);
      });
      let clock = 1_000_000;
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock });
      await watch.check();
      // Only the watch's own timer from here: the result is ready at 25 minutes.
      for (let t = 0; t < 30 * 60_000; t += 5_000) {
        clock += 5_000;
        if (clock - 1_000_000 >= 25 * 60_000) state.held.canSubmit = true;
        await vi.advanceTimersByTimeAsync(5_000);
      }
      expect(base.calls.filter(m => m === "work.quote")).toHaveLength(1);
      watch.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("keeps the person's no to the agent's own card given before the watch looked (money review 11)", async () => {
    const state = { held: { task: "task1", canSubmit: true, resultHash: "r1" }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state as never);
    const answers = new WorkAnswers();
    const madeCards = new Map();
    let clock = 1_000_000;
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, everyMs: 60_000, now: () => clock, madeCards });
    // The agent's market_work submit made its card; the person said no before any look.
    const own = { ...quote("work_w1", "submit"), job: { ...quote("work_w1", "submit").job, resultHash: "r1" } };
    noteSubmitCard(own, madeCards);
    answers.answered("work_w1", false);
    for (let i = 0; i < 4; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(calls.filter(m => m === "work.quote")).toHaveLength(0);
    watch.dispose();
  });
});

describe("a Submit price waits for a person", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("dismisses a Submit without asking again for that claim and result", async () => {
    const held = { task: "task1", canSubmit: true, resultHash: "ab".repeat(32) };
    const card = quote("work_dismiss", "submit");
    Object.assign(card.job, held);
    const state = { held, pending: [card] };
    const { call, calls } = wallet(state);
    const answers = new WorkAnswers();
    vi.spyOn(workAnswers, "answered").mockImplementation(answers.answered.bind(answers));
    const prices = new WorkPrices();
    prices.note(card as unknown as import("../../vendor/agenc-wallet/types.js").WorkerQuote);
    const watch = createRoomResultWatch({ cards: new ChatCards(), answers, call, madeCards: new Map() });
    try {
      await watch.check();
      state.pending = [];
      vi.setSystemTime(card.expiresAt);
      expect(prices.dismiss(card.id).ok).toBe(true);
      await watch.check();
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_SLOW_MS * 2);
      expect(calls).not.toContain("work.quote");
      expect(calls).not.toContain("work.decide");
      expect(state.held.canSubmit).toBe(true);
    } finally { watch.dispose(); }
  });

  it.each(["watch", "panel", "queue"] as const)("never quotes a lapsed %s card on a timer or event", async source => {
    const old = quote("work_seen", "submit");
    const state = { held: { task: "task1", canSubmit: true }, pending: source === "queue" ? [old] : [] };
    const { call, calls } = wallet(state);
    const madeCards = new Map();
    const watch = createRoomResultWatch({ cards: new ChatCards(), answers: new WorkAnswers(), call, madeCards });
    try {
      if (source === "panel") {
        call.mockRejectedValueOnce(new Error("offline"));
        await watch.check();
        noteSubmitCard(old, madeCards);
      } else await watch.check();
      state.pending = [];
      calls.length = 0;
      await vi.advanceTimersByTimeAsync(301_000);
      watch.onEvent({ type: "overview" });
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_SLOW_MS * 2);
      await watch.check();
      expect(calls).not.toContain("work.quote");
      expect(calls).not.toContain("work.decide");
    } finally { watch.dispose(); }
  });

  it.each(["overview", "work.pending", "work.list", "work.quote"])("waits for the wallet pause on %s before the first card", async failed => {
    const state = { held: { task: "task1", canSubmit: true }, pending: [] as ReturnType<typeof quote>[] };
    const base = wallet(state);
    let refused = false;
    const call = vi.fn(async (method: string, params: unknown) => {
      if (!refused && method === failed) {
        refused = true;
        return { ok: false as const, error: { code: "NETWORK", status: 429, retryAt: Date.now() + 63_000 } };
      }
      return base.call(method, params);
    });
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), madeCards: new Map() });
    try {
      await watch.check();
      expect(refused).toBe(true);
      const tries = call.mock.calls.length;
      watch.onEvent({ type: "overview" });
      await vi.advanceTimersByTimeAsync(62_999);
      expect(call).toHaveBeenCalledTimes(tries);
      await vi.advanceTimersByTimeAsync(1);
      expect(state.pending).toHaveLength(1);
      expect(base.calls.filter(m => m === "work.quote")).toHaveLength(1);
    } finally { watch.dispose(); }
  });

  it("keeps the slow fallback for an unseen card after a failed read", async () => {
    const old = quote("work_old", "submit");
    const base = wallet({ held: { task: "task1", canSubmit: true }, pending: [old] });
    const watch = createRoomResultWatch({ call: base.call, cards: new ChatCards(), answers: new WorkAnswers(), madeCards: new Map() });
    try {
      await watch.check();
      base.call.mockRejectedValueOnce(new Error("offline"));
      await vi.advanceTimersByTimeAsync(301_000);
      expect(base.call).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_SLOW_MS - 1);
      expect(base.call).toHaveBeenCalledTimes(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(base.calls).toContain("work.list");
      expect(base.calls).not.toContain("work.quote");
    } finally { watch.dispose(); }
  });

  it("does not refill the held read budget or renew the price after it", async () => {
    const state = { held: { task: "task1", canSubmit: false }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state);
    const answers = new WorkAnswers();
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, madeCards: new Map() });
    try {
      await watch.check();
      await vi.advanceTimersByTimeAsync((ROOM_RESULT_READS - 1) * ROOM_RESULT_GAP_MS);
      state.held.canSubmit = true;
      state.pending = [quote("work_own", "submit")];
      await watch.check();
      state.pending = [];
      await vi.advanceTimersByTimeAsync(601_000);
      expect(calls.filter(m => m === "work.list")).toHaveLength(ROOM_RESULT_READS + 1);
      expect(calls).not.toContain("work.quote");
    } finally { watch.dispose(); }
  });
});

describe("money review 14: the next held job after a claim that ended, and events in a stream", () => {
  type Held = { task: string; canSubmit: boolean; expiresAt: number };

  it("reads the agent's next held job after the last one's claim ended, with no look between that saw nothing held", async () => {
    let clock = Date.UTC(2026, 10, 26, 20, 0, 0);
    const state = { held: { task: "taskA", canSubmit: false, expiresAt: clock + 60_000 } as Held, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call, calls } = wallet(state as never);
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    await watch.check();
    expect(calls.filter(m => m === "work.list")).toHaveLength(1);
    // Job A's claim ends, and the agent holds job B, its result ready.
    clock += 120_000;
    state.held = { task: "taskB", canSubmit: true, expiresAt: clock + 3_600_000 };
    for (let t = 0; t <= ROOM_RESULT_SLOW_MS; t += ROOM_RESULT_GAP_MS) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
    expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "taskB", action: "submit" });
    expect(calls.filter(m => m === "work.quote")).toHaveLength(1);
    // An ended claim is read in the slow lane only: no more than one read in its 10 minutes.
    expect(calls.filter(m => m === "work.list").length).toBeLessThanOrEqual(3);
    watch.dispose();
  });

  it("reads the agent at once when its Take card leaves the list after the last claim ended", async () => {
    let clock = Date.UTC(2026, 10, 26, 20, 0, 0);
    const state = { held: { task: "taskA", canSubmit: false, expiresAt: clock + 60_000 } as Held, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
    const { call } = wallet(state as never);
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
    await watch.check();
    clock += 120_000;
    state.pending = [quote("work_claim_b", "claim", "taskB", clock + 300_000)];
    clock += ROOM_RESULT_GAP_MS;
    await watch.check();
    expect(call).not.toHaveBeenCalledWith("work.quote", expect.anything());
    // The person says yes: the Take card leaves the list, and job B is held with its result ready.
    state.pending = [];
    state.held = { task: "taskB", canSubmit: true, expiresAt: clock + 3_600_000 };
    clock += 5_000;
    await watch.check();
    expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "taskB", action: "submit" });
    watch.dispose();
  });

  it("starts a look at most once every EVENT_LOOK_GAP_MS while events come in a stream", async () => {
    vi.useFakeTimers();
    try {
      let clock = Date.UTC(2026, 10, 26, 20, 0, 0);
      const state = { held: null, pending: [] as ReturnType<typeof quote>[] };
      const { call, calls } = wallet(state);
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => clock, everyMs: 3_600_000 });
      // 15 events 4 s apart, each of which used to start a look of its own.
      for (let t = 0; t < 60_000; t += 4_000) {
        watch.onEvent({ type: "overview" } as never);
        clock += 4_000;
        await vi.advanceTimersByTimeAsync(4_000);
      }
      const looks = calls.filter(m => m === "overview").length;
      expect(looks).toBeGreaterThanOrEqual(2);
      expect(looks).toBeLessThanOrEqual(1 + Math.ceil(60_000 / EVENT_LOOK_GAP_MS));
      watch.dispose();
    } finally { vi.useRealTimers(); }
  });

  it("names the agent of a worker's own job event, and no one for any other job", () => {
    const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
    expect(workerOfJob(`earn_a1_${task}`)).toBe("a1");
    expect(workerOfJob(`earn_agent_tva1y0rgoxfp_${task}`)).toBe("agent_tva1y0rgoxfp");
    expect(workerOfJob("job_9fYw2Lr0")).toBeNull();
    expect(workerOfJob("earn_a1_task1")).toBeNull();
  });

  it("keeps a stream of worker job events to six held reads an hour after the budget", async () => {
    vi.useFakeTimers();
    const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
    const state = { held: { task, canSubmit: false }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state);
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers: new WorkAnswers(), now: () => Date.now() });
    try {
      await watch.check();
      await vi.advanceTimersByTimeAsync((ROOM_RESULT_READS - 1) * ROOM_RESULT_GAP_MS);
      expect(calls.filter(m => m === "work.list")).toHaveLength(ROOM_RESULT_READS);
      for (let t = 0; t < 3_600_000; t += EVENT_LOOK_GAP_MS) {
        watch.onEvent({ type: "job", jobId: `earn_a1_${task}` });
        await vi.advanceTimersByTimeAsync(EVENT_LOOK_GAP_MS);
      }
      expect(calls.filter(m => m === "work.list").length).toBeLessThanOrEqual(ROOM_RESULT_READS + 6);
      // The event check may land just after the hour.
      await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS);
      expect(calls.filter(m => m === "work.list")).toHaveLength(ROOM_RESULT_READS + 6);
      // The next slow read verifies a new job. Its timer returns to the normal pace.
      state.held = { task: "task2", canSubmit: false };
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_SLOW_MS);
      state.held.canSubmit = true;
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_GAP_MS);
      expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task: "task2", action: "submit" });
    } finally { watch.dispose(); vi.useRealTimers(); }
  });

  it("keeps a failed Submit until its matching event and the minimum read gap", async () => {
    vi.useFakeTimers();
    const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
    const state = { held: { task, canSubmit: false }, pending: [] as ReturnType<typeof quote>[] };
    const { call, calls } = wallet(state);
    const answers = new WorkAnswers();
    const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers });
    try {
      await watch.check();
      await vi.advanceTimersByTimeAsync((ROOM_RESULT_READS - 1) * ROOM_RESULT_GAP_MS);
      state.pending = [quote("work_failed", "submit", task)];
      await watch.check();
      state.pending = [];
      state.held.canSubmit = true;
      answers.answered("work_failed", true, "The submission did not go through.");
      await watch.check(); // The approval event came before the job event.
      watch.onEvent({ type: "job", jobId: `earn_a1_${task}` });
      await vi.advanceTimersByTimeAsync(ROOM_RESULT_GAP_MS - 1);
      expect(calls.filter(m => m === "work.list")).toHaveLength(ROOM_RESULT_READS);
      await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS + 1);
      expect(calls.filter(m => m === "work.list")).toHaveLength(ROOM_RESULT_READS + 1);
      expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task, action: "submit" });
    } finally { watch.dispose(); vi.useRealTimers(); }
  });

  it("restores a confirmed failed Submit promptly even after the budget (0.1.23)", async () => {
    // On mainnet a yes on the Submit card was signed and sent, and the network never confirmed it. The wallet settles
    // that by itself once its blockhash ran out unlanded, and says so with a job event: its Submit comes back then,
    // not at the slow lane's next read ten minutes on.
    const task = "35uvArfpQ1bqv1yDdV3wq9ZQq2C8a4x8dVnq7mW5r7C4";
    vi.useFakeTimers();
    try {
      const state = { held: { task, canSubmit: false }, pending: [] as ReturnType<typeof quote>[], earn: { state: "working", enabled: true } };
      const { call, calls } = wallet(state);
      let clock = 1_000_000;
      const answers = new WorkAnswers();
      const watch = createRoomResultWatch({ call, cards: new ChatCards(), answers, now: () => clock, everyMs: 3_600_000 });
      // Its budget spent: from here the slow lane reads it once every ten minutes.
      for (let i = 0; i < ROOM_RESULT_READS + 1; i += 1) { clock += ROOM_RESULT_GAP_MS; await watch.check(); }
      const lists = calls.filter(m => m === "work.list").length;
      expect(lists).toBe(ROOM_RESULT_READS);
      // The step was settled as not landed: the result can be submitted again.
      state.held.canSubmit = true;
      // An overview alone keeps the slow lane's pace.
      clock += EVENT_LOOK_GAP_MS;
      watch.onEvent({ type: "overview" } as never);
      await vi.advanceTimersByTimeAsync(EVENT_LOOK_GAP_MS);
      expect(calls.filter(m => m === "work.list").length).toBe(lists);
      // A Submit the person approved has now failed. The outcome verifies the transition.
      state.pending = [quote("work_failed", "submit", task)];
      await watch.check();
      state.pending = [];
      answers.answered("work_failed", true, "The submission did not go through.");
      clock += EVENT_LOOK_GAP_MS;
      watch.onEvent({ type: "job", jobId: `earn_a1_${task}` } as never);
      await vi.advanceTimersByTimeAsync(EVENT_LOOK_GAP_MS);
      expect(calls.filter(m => m === "work.list").length).toBe(lists + 1);
      expect(call).toHaveBeenCalledWith("work.quote", { agentId: "a1", task, action: "submit" });
      // Another job's event, or the same one again within the gap, reads nothing more.
      state.pending = [];
      watch.onEvent({ type: "job", jobId: "job_9fYw2Lr0" } as never);
      await vi.advanceTimersByTimeAsync(EVENT_LOOK_GAP_MS);
      watch.onEvent({ type: "job", jobId: `earn_a1_${task}` } as never);
      clock += 1_000;
      await vi.advanceTimersByTimeAsync(EVENT_SETTLE_MS + 10);
      expect(calls.filter(m => m === "work.list").length).toBe(lists + 1);
      watch.dispose();
    } finally { vi.useRealTimers(); }
  });
});

it("routes a contest result only to the chat that took this agent's claim", async () => {
  const cards = new ChatCards();
  const claims = ["a1", "a2"].map(agentId => ({ ...quote("work_" + agentId, "claim"), agentId }));
  for (const q of claims) {
    await notingChatCards({ role: "agent", agentId: q.agentId, close() {}, call: (async () => q) as never }, q.agentId, cards)
      .call("work.quote", { agentId: q.agentId, action: "claim", task: "task1" });
  }
  const state = { held: { task: "task1", claimId: "work_a1", canSubmit: true, roomResult: true }, pending: [] as ReturnType<typeof quote>[] };
  const { call } = wallet(state);
  const watch = createRoomResultWatch({ cards, answers: new WorkAnswers(), call: async (method, params) => {
    if (method === "work.quote") return { ok: true, result: { ...quote("work_new", "submit"), job: { ...state.held } } };
    return call(method, params);
  } });
  try {
    await watch.check();
    expect(cards.sessionOf("work_new")).toBe("a1");
  } finally { watch.dispose(); }
});

it("never maps a Jobs card or a later claim on the same task to an earlier chat", async () => {
  const cards = new ChatCards();
  const pending = { ...quote("work_personal", "submit"), job: { ...quote("work_personal", "submit").job, ownDeliveryText: "Private", jobsOnly: true } };
  const client = notingChatCards({ role: "agent", agentId: "a1", close() {}, call: (async () => quote("work_old", "claim")) as never }, "original", cards);
  await client.call("work.quote", { agentId: "a1", action: "claim", task: "task1" });
  const state = { held: { task: "task1", canSubmit: true, claimId: "work_other", roomResult: true }, pending: [pending] as ReturnType<typeof quote>[] };
  const { call } = wallet(state);
  const watch = createRoomResultWatch({ cards, answers: new WorkAnswers(), call });
  try {
    await watch.check();
    expect.soft(cards.sessionOf(pending.id)).toBeUndefined();
    state.pending = [];
    await watch.check();
    expect(cards.sessionOf("work_submit_0")).toBeUndefined();
  } finally { watch.dispose(); }
});
