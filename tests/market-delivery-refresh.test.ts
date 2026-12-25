import { createHash } from "node:crypto";
import { act, createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installDraftDB } from "./helpers/market-draft-db.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";

let db: ReturnType<typeof installDraftDB>;
let dom: ReturnType<typeof installMiniDom>;
const scope = "sandbox:buyer";
const roots: (() => void)[] = [];
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (node: MiniElement) => act(async () => { node.dispatchEvent(new MiniEvent("click")); });
const file = { name: "result.md", type: "text/markdown", bytes: 42, sha256: "b".repeat(64) };
const caption = "  Notes as written.\n";
const hash = "c".repeat(64);
const proof = createHash("sha256").update(JSON.stringify([caption, [[file.name, file.type, file.bytes, file.sha256]]])).digest("hex");
beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  db = installDraftDB();
  dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set(value) { node.value = value; } });
    return node;
  };
});
afterEach(async () => {
  await act(async () => roots.splice(0).forEach(stop => stop()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function view() {
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  roots.push(() => root.unmount());
  const button = (text: string) => box.querySelectorAll("button").find(node => node.textContent.startsWith(text))!;
  const field = () => box.querySelector("textarea")!;
  const type = (text: string) => act(async () => {
    field().value = text;
    field().dispatchEvent(new MiniEvent("input"));
  });
  return { root, box, button, type, field, leave: () => act(async () => root.render(null)) };
}

async function jobs(options: { refusal?: string; covered?: boolean; partial?: boolean; delay?: Promise<void>; shortened?: boolean; initiallyUnavailable?: boolean } = {}) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const job = { ...deliveredJob(), canAskChanges: true, result: { ...deliveredJob().result!, hash, files: [file], text: caption } };
  const costs = { id: "offer", claim: "claim", claimGeneration: "4", submissionCount: 2, reviewEndsAt: job.autoApproveAt,
    actions: ["change", "reject"], payer: "buyer", bond: job.price, disputeRent: job.price, disputeTotal: job.price, fee: job.price, rejectionTotal: job.price, rejectionRent: job.price,
    deliveryHash: hash, canPay: true };
  const calls: unknown[] = [];
  let visible = !options.covered;
  let terms = 0, pages = 0, details = 0;
  dom.window.agenc = { timeline: true, windowVisible: () => visible,
    marketCall: async (method: string, params: { termsOnly?: boolean }) => {
      if (method === "jobs.get") { details++; return { ok: true, result: { job } }; }
      if (method === "jobs.reviewRecord") {
        if (params.termsOnly) { terms++; await options.delay; }
        else pages++;
        return { ok: true, result: { quote: { ...costs }, termsAvailable: true, entries: [], historyAvailable: !options.partial } };
      }
      calls.push(params);
      if (options.refusal && calls.length === 1) return { ok: false, error: { code: options.refusal, message: "Review again." } };
      return { ok: true, result: {} };
    },
  };
  const mount = async () => {
    const panel = await view();
    const draw = (changes: Partial<JobView> = {}, funds = "10000000") => act(async () => panel.root.render(createElement(MarketJobs, {
      data: { overview: { network: "sandbox", main: { address: "buyer", balanceKnown: true, balance: { lamports: funds, usdCents: 0 } }, agents: [] }, working: [],
        buying: [{ ...job, previewTruncated: !!options.shortened, ...changes }] } as never,
      role: "buying", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
    })));
    await draw(options.initiallyUnavailable ? { canApprove: false } : {});
    return { ...panel, draw, ask: () => click(panel.button("Ask for changes")), pay: () => panel.button("Approve and pay") };
  };
  const show = (next: boolean) => act(async () => {
    visible = next;
    dom.document.dispatchEvent(new MiniEvent("visibilitychange"));
  });
  return { ...await mount(), mount, job, costs, show, calls, counts: () => [terms, pages, details] };
}

it("reads costs for a delivery that opens under cover, defers history and pays for the exact text and files", async () => {
  const f = await jobs({ covered: true });
  expect.soft(f.counts()).toEqual([1, 0, 0]);
  expect.soft(f.pay()?.hasAttribute("disabled")).toBe(false);
  await f.show(true);
  expect(f.counts()).toEqual([1, 1, 0]);
  expect(f.box.textContent).toContain(caption);
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  expect(f.calls).toEqual([{ jobId: f.job.id, quoteId: "offer", shown: {
    jobId: f.job.id, claim: "claim", generation: "4", round: 2, hash, displayHash: proof,
  } }]);
});

it.each(["partial history", "shortened row"])("keeps an unchanged delivery payable through a new look with %s", async mode => {
  const f = await jobs({ partial: mode === "partial history", shortened: mode === "shortened row" });
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await f.show(false);
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await f.draw({ updatedAt: f.job.updatedAt + 2, price: { ...f.job.price, lamports: "7000000" } });
  expect(f.pay()?.hasAttribute("disabled")).toBe(true);
  expect(f.calls).toEqual([]);
});

it("recovers an early note after a timestamp-only list refresh, then forgets it on Never mind", async () => {
  const pending = Promise.withResolvers<void>();
  const f = await jobs({ delay: pending.promise });
  await f.ask();
  await f.type("Update row 3");
  await f.leave();
  await act(async () => pending.resolve());
  await f.draw({ updatedAt: f.job.updatedAt + 100 });
  await f.ask();
  expect.soft(f.field().value).toBe("Update row 3");
  await f.type("Discard these edits");
  await click(f.button("Never mind"));
  await f.leave();
  const next = await f.mount();
  await next.ask();
  expect(next.field().value).toBe("");
  expect(JSON.stringify(db.books.get(scope))).not.toMatch(/Update row 3|Discard these edits/);
});

it("does not erase another window's newer note when the first Send answers", async () => {
  const a = await jobs();
  const b = await a.mount();
  await a.ask();
  await a.type("Earlier");
  await b.ask();
  await b.type("My later edits");
  await click(a.button("Send"));
  await a.leave();
  await b.leave();
  const back = await a.mount();
  await back.ask();
  expect(back.field().value).toBe("My later edits");
});

it("leaves a note visible when Cancel cannot commit", async () => {
  const f = await jobs();
  await f.ask();
  await f.type("Keep until discarded");
  db.failCommit = true;
  await click(f.button("Never mind"));
  expect(f.field()?.value).toBe("Keep until discarded");
  expect(f.box.textContent).toMatch(/could not/i);
  db.failCommit = false;
  await click(f.button("Never mind"));
  expect(f.field()).toBeNull();
  expect(JSON.stringify(db.books.get(scope))).not.toContain("Keep until discarded");
});

it.each(["winner", "release"])("binds a contest %s press to the quote throughout display verification", async action => {
  const { ContestEntries } = await import("../src/renderer/src/components/market/ContestEntries.js");
  const panel = await view();
  const job = deliveredJob();
  const entry = { id: "entrant", hash, text: caption, files: [file], status: "submitted", worker: "w", recipient: "r", submittedAt: 1800000000 };
  const quote = { entryId: entry.id, proof: hash, action, claim: "claim", claimGeneration: "4", submissionCount: 2,
    expiresAt: Date.now() + 60_000, recordCost: job.price, prize: job.price, networkFee: job.price, recipient: "r", payer: "p", treasury: "t" };
  const draw = (id: string) => act(async () => panel.root.render(createElement(ContestEntries, {
    job: { ...job, terms: { contest: { releaseAt: 2000000000 } }, contestEntries: [entry], contestQuote: { ...quote, id } } as never,
    refresh() {},
  })));
  const call = vi.fn(async () => ({ ok: true, result: { job } }));
  dom.window.agenc = { timeline: true, marketCall: call };
  const digest = Promise.withResolvers<ArrayBuffer>();
  const spy = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => digest.promise);
  const pay = () => panel.button(action === "winner" ? "Confirm and pay winner" : "Confirm and release share");
  await draw("old");
  const button = pay();
  await click(button);
  expect(spy).toHaveBeenCalledOnce();
  await draw("new");
  await act(async () => digest.resolve(new ArrayBuffer(32)));
  expect.soft(button === pay()).toBe(false);
  expect.soft(call).not.toHaveBeenCalled();
  call.mockClear();
  await click(pay());
  await vi.waitFor(() => expect(call).toHaveBeenCalledOnce());
  expect(call).toHaveBeenCalledWith("jobs.decideContest", { jobId: job.id, approve: true, quoteId: "new", shown: {
    jobId: job.id, entryId: entry.id, claim: "claim", generation: "4", round: 2, hash, displayHash: proof,
  } });
});

it("shows missing-file advice only for named files, including private purchases, and checks the named payer", async () => {
  const { requiredFileSettlementNote } = await import("../src/renderer/src/components/market/chatCardWords.js");
  const { outputAgreementCriterion } = await import("../src/vendor/agenc-wallet/job-exchange.js");
  const { reviewShortfall, reviewPayerWords } = await import("../src/renderer/src/components/market/reviewMoney.js");
  const criterion = outputAgreementCriterion({ requiredFiles: ["example.md"], allowTextOnly: false });
  const fee = { lamports: "5000", usdCents: 1 };
  const costs = { payer: "agent", rejectionTotal: fee, disputeTotal: fee, fee };
  const payers = [
    { agentId: null, name: "Main", address: "owner", balanceKnown: true, balance: { ...fee, lamports: "90000000" } },
    { agentId: "a", name: "Editor", address: "agent", balanceKnown: true, balance: { ...fee, lamports: "4999" } },
  ];
  expect(reviewPayerWords(costs, payers)).toContain("Editor");
  expect(reviewShortfall("reject", costs, payers)?.agentId).toBe("a");
  expect(reviewShortfall("reject", { ...costs, payer: "owner" }, payers)).toBeNull();
  for (const terms of [undefined, { admission: { privateInputs: { required: true } } } as never]) {
    expect(requiredFileSettlementNote({ acceptance: [criterion], terms })).toMatch(/required files/);
    expect(requiredFileSettlementNote({ acceptance: ["Plain text"], terms }) ?? "").not.toMatch(/missing|automatic request/);
  }
});

it("rechecks the payer's funds if they change while reading turn-down evidence", async () => {
  const f = await jobs();
  await click(f.button("Turn it down"));
  await f.type("This needs a correction.");
  const gate = Promise.withResolvers<ArrayBuffer>();
  const input = f.box.querySelector('input')!;
  const read = vi.fn(() => gate.promise);
  Object.assign(input, { type: "file", files: [{ name: "notes.txt", size: 2, arrayBuffer: read }] });
  await act(async () => { input.dispatchEvent(new MiniEvent("change")); });
  await click(f.button("Yes, turn it down"));
  expect(read).toHaveBeenCalledOnce();
  await f.draw({}, "1");
  expect(f.box.textContent).toContain("main balance");
  await act(async () => gate.resolve(new TextEncoder().encode("Hi").buffer));
  expect(f.calls).toEqual([]);
});

it("requires a fresh press for a changed review fee even with the same quote ID", async () => {
  const f = await jobs();
  const old = f.pay();
  f.costs.fee = { lamports: "8000000", usdCents: 80 };
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect(f.box.textContent).toContain("$0.80");
  expect(old === f.pay()).toBe(false);
  await click(old);
  expect(f.calls).toEqual([]);
});

it("refreshes changed costs once under cover while the history read waits", async () => {
  const f = await jobs({ covered: true });
  await f.draw({ price: { ...f.job.price, lamports: "9000000" } });
  expect(f.pay()?.hasAttribute("disabled")).toBe(true);
  await tick(10_000);
  expect(f.counts()).toEqual([2, 0, 0]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await tick(60_000);
  expect(f.counts()).toEqual([2, 0, 0]);
  await f.show(true);
  expect(f.counts()).toEqual([2, 1, 0]);
});

it("reserves the automatic missing-file notice for named files in the job terms", async () => {
  const { TermsSummary } = await import("../src/renderer/src/components/market/JobTerms.js");
  const { outputAgreementCriterion } = await import("../src/vendor/agenc-wallet/job-exchange.js");
  const p = await view();
  const draw = (requiredFiles: string[]) => act(async () => p.root.render(createElement(TermsSummary, {
    terms: { deadline: 1800000000, reviewWindowSecs: 3600, listingDurationSecs: null } as never,
    acceptance: [outputAgreementCriterion({ requiredFiles, allowTextOnly: false })],
  })));
  await draw(["result.md"]);
  expect(p.box.textContent).toContain("ask for missing files automatically");
  await draw([]);
  expect(p.box.textContent).not.toContain("ask for missing files automatically");
});

it("clears the last saved note when storage recovers after an unsaved edit", async () => {
  const f = await jobs();
  await f.ask();
  await f.type("On disk");
  db.failCommit = true;
  await f.type("Unsaved correction");
  expect(f.box.textContent).toMatch(/could not keep/);
  db.failCommit = false;
  await click(f.button("Never mind"));
  await f.leave();
  vi.resetModules();
  const another = await jobs();
  await another.ask();
  expect(another.field().value).toBe("");
  expect(JSON.stringify(db.books.get(scope))).not.toContain("On disk");
});

it("starts the parked cost read when a covered delivery first becomes payable", async () => {
  const f = await jobs({ covered: true, initiallyUnavailable: true });
  if (!f.button("Ask for changes")) await click(f.box.querySelector(".market-job-row")!);
  expect(f.counts()).toEqual([0, 0, 0]);
  await f.draw({ canApprove: true, updatedAt: f.job.updatedAt + 1 });
  await tick(10_000);
  expect(f.counts()).toEqual([1, 0, 0]);
  expect(f.pay()?.hasAttribute("disabled")).toBe(false);
  await f.show(true);
  expect(f.counts()).toEqual([1, 1, 0]);
});

it("does not overwrite a later edit when the first window finally learns the round", async () => {
  const wait = Promise.withResolvers<void>();
  const a = await jobs({ delay: wait.promise });
  await a.ask();
  await a.type("Earlier, while waiting");
  const b = await jobs();
  await b.ask();
  expect(b.field().value).toBe("Earlier, while waiting");
  await b.type("Updated in the second window");
  await b.leave();
  await act(async () => wait.resolve());
  await a.leave();
  vi.resetModules();
  const next = await jobs();
  await next.ask();
  expect(next.field().value).toBe("Updated in the second window");
});

it("replays the preview dispute after a refusal, a fresh estimate and funding", async () => {
  const { createMockMarket } = await import("../src/renderer/src/devMockMarket.js");
  const { marketCall } = await import("../src/renderer/src/market.js");
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const mock = createMockMarket();
  const api = vi.fn(mock.marketCall);
  dom.window.agenc = { ...mock, timeline: true, marketCall: api };
  const page = dom.window as unknown as { __mockMarketTurnedDown(): void; __mockMarketRule(pay: boolean): void };
  const fund = (usdCents: number) => marketCall("agents.fund", { agentId: "agent_1", amount: { usdCents } });
  await fund(72);
  page.__mockMarketTurnedDown();
  const f = await view();
  const draw = async () => {
    const overview = await marketCall("overview", {});
    const { jobs: working } = await marketCall("jobs.list", { role: "working" });
    await act(async () => f.root.render(createElement(MarketJobs, {
      data: { overview, working, buying: [] } as never, role: "working", onRole() {}, focusJobId: null,
      onFocused() {}, onFindSomeone() {}, refresh() {},
    })));
    return working[0]!;
  };
  const job = await draw();
  if (f.button("Look at it")) await click(f.button("Look at it"));
  await click(f.button("Dispute this turn-down"));
  expect(f.box.textContent).toContain("My assistant's own money puts up a bond of $1.00");
  const evidence = "The delivered file contains the requested opening line.";
  const costs = async () => (await marketCall("jobs.reviewRecord", { jobId: job.id })).quote!;
  const before = await costs();
  await f.type(evidence);
  const yes = () => f.button("Yes, dispute it");
  await tick(1_000);
  await click(yes());
  const after = await costs();
  expect(after.estimatedResubmitBy).not.toBe(before.estimatedResubmitBy);
  expect({ ...after, estimatedResubmitBy: before.estimatedResubmitBy }).toEqual(before);
  const refused = /Disputing this turn-down needs 0\.0117 SOL.*Add at least 0\.0045 SOL/;
  expect(f.box.textContent).toMatch(refused);
  expect.soft(f.box.textContent).not.toContain("Reopen this decision");
  await fund(1);
  await draw();
  expect(f.box.textContent).toMatch(/Disputing this turn-down needs/);
  await fund(200);
  await draw();
  expect(f.field().value).toBe(evidence);
  expect.soft(f.box.textContent).not.toMatch(/Disputing this turn-down needs/);
  expect(yes().hasAttribute("disabled")).toBe(false);
  await click(yes());
  expect(api.mock.calls.filter(([method]) => method === "jobs.confirmReview")).toHaveLength(2);
  expect((await draw()).turnDown?.disputed).toBe(true);
  expect(f.box.textContent).toContain("You disputed the buyer's turn-down.");
  page.__mockMarketRule(true);
  await draw();
  expect(f.box.textContent).toContain("Your agent earned $0.40.");
});

it("names the fee payer and separates the exact debit from held money on the pay button", async () => {
  const f = await jobs();
  f.costs.fee = { lamports: "5000", usdCents: 0.05 };
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  const pay = f.pay();
  expect(pay.textContent).toContain("your main balance");
  expect(pay.getAttribute("aria-label")).toContain("0.005 SOL held");
  expect(pay.getAttribute("aria-label")).toContain("0.000005 SOL now");
  f.costs.payer = "different";
  await f.draw({ updatedAt: f.job.updatedAt + 2 });
  expect(f.pay().getAttribute("aria-label")).toContain("different");
  await click(pay);
  expect(f.calls).toEqual([]);
});

it("names one limit for the fee on the pay button, however small the fee is", async () => {
  const f = await jobs();
  for (const [usdCents, fee] of [[0.05, "fee less than $0.01"], [2, "fee up to $0.02"]] as const) {
    f.costs.id = `fee-${usdCents}`;
    f.costs.fee = { lamports: String(usdCents * 100_000), usdCents };
    await f.draw({ updatedAt: f.job.updatedAt + usdCents });
    expect(f.pay().textContent).toMatch(new RegExp(`^Approve and pay [^·]+ · ${fee.replace("$", "\\$")} from your main balance$`));
  }
});

it.each(["Ask for changes", "Turn it down", "Approve and pay"])("keeps %s usable through estimates and binds the next press to fresh costs", async label => {
  const f = await jobs();
  const pay = label === "Approve and pay";
  const send = () => f.button(pay ? label : label === "Turn it down" ? "Yes, turn it down" : "Send");
  if (!pay) {
    await click(f.button(label));
    await f.type("Please check the file.");
    const input = f.box.querySelector("input")!;
    Object.assign(input, { type: "file", files: [{ name: "notes.txt", size: 2, arrayBuffer: async () => new TextEncoder().encode("Hi").buffer }] });
    await act(async () => { input.dispatchEvent(new MiniEvent("change")); });
  }
  const first = send();
  Object.assign(f.costs, { estimatedResubmitBy: Date.now() + 86400000, fee: { ...f.costs.fee, usdCents: 51 } });
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect.soft(first === send()).toBe(true);
  expect.soft(send().hasAttribute("disabled")).toBe(false);
  expect.soft(f.box.textContent).not.toMatch(/costs changed|Reopen this decision/i);
  f.costs.id = "renewed";
  await f.draw({ updatedAt: f.job.updatedAt + 2 });
  const renewed = send();
  expect.soft(renewed.hasAttribute("disabled")).toBe(false);
  expect.soft(f.box.textContent).not.toMatch(/costs changed|Reopen this decision/i);
  f.costs.fee = { lamports: "8000000", usdCents: 80 };
  f.costs.payer = "different";
  f.costs.reviewEndsAt = f.job.autoApproveAt! + 60000;
  await f.draw({ updatedAt: f.job.updatedAt + 3 });
  expect(f.box.textContent).toContain("$0.80");
  expect(f.box.textContent).toMatch(/costs changed/i);
  expect(f.box.textContent).toMatch(/payer changed/i);
  expect(f.box.textContent).toMatch(/deadline changed/i);
  expect(renewed === send()).toBe(false);
  await click(renewed);
  expect(f.calls).toEqual([]);
  if (!pay) expect(f.field().value).toBe("Please check the file.");
  expect(send().hasAttribute("disabled")).toBe(false);
  await click(send());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  expect(f.calls[0]).toMatchObject(pay ? { quoteId: "renewed", shown: { hash, displayHash: proof } }
    : { review: { quoteId: "renewed", note: "Please check the file.", files: [{ name: "notes.txt", base64: "SGk=" }] } });
});

it("keeps a bound change request open for a replacement delivery and needs a fresh press", async () => {
  const f = await jobs();
  await f.ask();
  await f.type("Revise this.");
  const old = f.button("Send");
  f.costs.deliveryHash = "d".repeat(64);
  f.costs.submissionCount++;
  f.costs.id = "next";
  await f.draw({ result: { ...f.job.result!, hash: f.costs.deliveryHash, text: "Next version" } });
  expect(f.field()?.value).toBe("Revise this.");
  expect(f.box.textContent).toContain("Next version");
  expect(f.box.textContent).toMatch(/delivery changed/i);
  await click(old);
  expect(f.calls).toEqual([]);
  await click(f.button("Send"));
  expect(f.calls[0]).toMatchObject({ review: { quoteId: "next", note: "Revise this." } });
  expect(JSON.stringify(db.books.get(scope))).not.toContain("Revise this.");
});

it("updates a contest decision without losing the reason or warning on a new dollar estimate", async () => {
  const { ContestEntries } = await import("../src/renderer/src/components/market/ContestEntries.js");
  const f = await view();
  const job = deliveredJob();
  const entry = { id: "entry", hash, text: caption, files: [file], status: "submitted", worker: "w", recipient: "r", submittedAt: 1800000000 };
  const quote = { entryId: entry.id, proof: hash, action: "reject", claim: "claim", claimGeneration: "4", submissionCount: 2,
    expiresAt: Date.now() + 60_000, recordCost: job.price, prize: job.price, networkFee: job.price, recipient: "r", payer: "p", treasury: "t", reason: "Missing chapter" };
  const draw = (id: string, balance = "1") => act(async () => f.root.render(createElement(ContestEntries, {
    job: { ...job, terms: { contest: { releaseAt: 2000000000 } }, contestEntries: [entry], contestQuote: { ...quote, id } } as never,
    payers: [{ name: "Writer", address: "second", agentId: "writer", balanceKnown: true, balance: { lamports: balance, usdCents: 0 } }],
    refresh() {},
  })));
  const call = vi.fn(async () => ({ ok: true, result: { job } }));
  dom.window.agenc = { timeline: true, marketCall: call };
  const yes = () => f.button("Confirm rejection");
  await draw("one");
  await f.type(quote.reason);
  const old = yes();
  quote.networkFee = { ...job.price, usdCents: 51 };
  await draw("one");
  expect.soft(old === yes()).toBe(true);
  expect(f.box.textContent).not.toMatch(/costs changed/i);
  quote.networkFee = { lamports: "9000000", usdCents: 90 };
  quote.payer = "second";
  await draw("two");
  expect(f.field().value).toBe(quote.reason);
  expect(f.box.textContent).toMatch(/costs changed/i);
  expect(f.box.textContent).toMatch(/payer changed/i);
  await click(old);
  expect(call).not.toHaveBeenCalled();
  call.mockResolvedValueOnce({ ok: false, error: { code: "NOT_ENOUGH_MONEY", message: "Cannot cover these fees." } } as never);
  await click(yes());
  expect(f.box.textContent).toContain("Cannot cover these fees.");
  await draw("two", "10000000");
  expect(f.box.textContent).toContain("Cannot cover these fees.");
  await draw("two", "20000000");
  expect(f.box.textContent).not.toContain("Cannot cover these fees.");
  expect(call).toHaveBeenCalledTimes(1);
  await click(yes());
  expect(call).toHaveBeenCalledWith("jobs.decideContest", { jobId: job.id, approve: true, quoteId: "two" });
});

it("keeps a turn-down press available on a timestamp refresh with partial history", async () => {
  const f = await jobs({ partial: true, initiallyUnavailable: true });
  await click(f.button("Turn it down"));
  await f.type("This needs a correction.");
  await f.draw({ canApprove: false, updatedAt: f.job.updatedAt + 1 });
  expect(f.button("Yes, turn it down").hasAttribute("disabled")).toBe(false);
});

it("drops an outstanding evidence read on a new quote, then accepts one fresh press", async () => {
  const f = await jobs();
  await click(f.button("Turn it down"));
  await f.type("See file");
  const gate = Promise.withResolvers<ArrayBuffer>();
  const input = f.box.querySelector("input")!;
  Object.assign(input, { type: "file", files: [{ name: "notes.txt", size: 2, arrayBuffer: () => gate.promise }] });
  await act(async () => { input.dispatchEvent(new MiniEvent("change")); });
  await click(f.button("Yes, turn it down"));
  f.costs.id = "new";
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  await act(async () => gate.resolve(new TextEncoder().encode("Hi").buffer));
  expect(f.calls).toEqual([]);
  const next = f.button("Yes, turn it down");
  expect(next.hasAttribute("disabled")).toBe(false);
  await click(next);
  expect(f.calls).toEqual([{ jobId: f.job.id, review: { action: "reject", quoteId: "new", note: "See file", attachments: [], files: [{ name: "notes.txt", base64: "SGk=" }] } }]);
});

it("reads costs again after a refused payment without resending the approval", async () => {
  const f = await jobs({ refusal: "NOT_ALLOWED" });
  f.costs.id = "new terms";
  f.costs.fee = { lamports: "1200000", usdCents: 12 };
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  expect(f.calls[0]).toMatchObject({ quoteId: "offer" });
  expect(f.box.textContent).toMatch(/costs changed/i);
  expect(f.box.textContent).toContain("$0.12");
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(2));
  expect(f.calls[1]).toMatchObject({ quoteId: "new terms" });
});

it("says only that it pays until the job is paid, whatever the wallet says about the delivery meanwhile", async () => {
  const f = await jobs();
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  // The wallet has sent it: it can no longer be paid for, and the list still has the delivery.
  Object.assign(f.costs, { id: "sent", canPay: false });
  for (const updatedAt of [1, 2]) {
    await f.draw({ updatedAt: f.job.updatedAt + updatedAt });
    expect(f.box.textContent).not.toContain("Payment is unavailable.");
    expect(f.button("Paying…").hasAttribute("disabled")).toBe(true);
    expect(f.pay()).toBeUndefined();
  }
  await f.draw({ status: "paid", statusText: "Paid to the provider.", canApprove: false, canAskChanges: false, updatedAt: f.job.updatedAt + 3 });
  expect(f.box.textContent).not.toMatch(/Payment is unavailable|checking this job again|Paying…/);
  expect(f.calls).toHaveLength(1);
});

it("says again what it knows when a payment went out and the job never says so", async () => {
  const f = await jobs();
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
  Object.assign(f.costs, { id: "sent", canPay: false });
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect(f.box.textContent).not.toContain("Payment is unavailable.");
  await tick(21_000);
  expect(f.box.textContent).toContain("Payment is unavailable.");
  // Offered again, it can be paid again.
  Object.assign(f.costs, { id: "again", canPay: true });
  await click(f.button("Check the delivery again"));
  expect(f.pay().hasAttribute("disabled")).toBe(false);
});

it.each(["Ask for changes", "Turn it down", "Approve and pay"])("clears the wallet's refusal for %s only once the payer has enough", async label => {
  const f = await jobs({ refusal: "NOT_ENOUGH_MONEY" });
  if (label !== "Approve and pay") {
    await click(f.button(label));
    await f.type("Try this again.");
  }
  await click(label === "Approve and pay" ? f.pay() : f.button(label === "Turn it down" ? "Yes, turn it down" : "Send"));
  await vi.waitFor(() => expect(f.box.textContent).toContain("Review again."));
  await f.draw({}, "2000000");
  expect(f.box.textContent).toContain("Review again.");
  await f.draw({}, "12000000");
  expect(f.box.textContent).not.toContain("Review again.");
  expect(f.calls).toHaveLength(1);
});

it("does not revive an old payment press when the first fee returns during verification", async () => {
  const f = await jobs();
  const gate = Promise.withResolvers<ArrayBuffer>();
  const digest = vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(() => gate.promise);
  await click(f.pay());
  expect(digest).toHaveBeenCalledOnce();
  f.costs.fee = { ...f.job.price, lamports: "5000001" };
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect.soft(f.box.textContent).toContain("0.005000001 SOL");
  f.costs.fee = f.job.price;
  await f.draw({ updatedAt: f.job.updatedAt + 2 });
  await act(async () => gate.resolve(new ArrayBuffer(32)));
  expect(f.calls).toEqual([]);
  await click(f.pay());
  await vi.waitFor(() => expect(f.calls).toHaveLength(1));
});

it("takes a new dispute bond and payer in the open question, keeping evidence and checking both balances", async () => {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  const ends = Date.now() + 86400000;
  const job = { ...deliveredJob(), role: "working", status: "in_review", canApprove: false, canRefund: false, canDispute: true,
    autoApproveAt: null, reviewEndsAt: ends, turnDown: { disputable: true, disputeEndsAt: ends, bond: deliveredJob().price, disputed: false } };
  const costs = { id: "first", actions: ["dispute"], payer: "one", fee: job.price, bond: job.price, disputeRent: job.price,
    disputeTotal: job.price, canPay: false, reviewEndsAt: ends, deliveryHash: job.result!.hash, submissionCount: 1 };
  const sent: unknown[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, params: unknown) => {
    if (method === "jobs.confirmReview") sent.push(params);
    return { ok: true, result: { quote: { ...costs }, termsAvailable: true, entries: [], historyAvailable: true } };
  } };
  const f = await view();
  const token = (units: string) => ({ units, lamports: units, decimals: 6, mint: USDC_MINT, usdCents: null });
  const draw = (step: number, sol = "10000000", usdc = "0") => act(async () => f.root.render(createElement(MarketJobs, {
    data: { overview: { agents: [
      { id: job.agentId, name: "Writer", earn: { retired: false }, address: "one", balanceKnown: true, balance: { lamports: "30000000", usdCents: 300 } },
      { id: "agent_2", name: "Editor", earn: { retired: false }, address: "two", balanceKnown: true, balance: { lamports: sol, usdCents: 0 }, usdcBalance: token(usdc) },
    ] }, buying: [], working: [{ ...job, updatedAt: job.updatedAt + step }] } as never,
    role: "working", onRole() {}, focusJobId: null, onFocused() {}, onFindSomeone() {}, refresh() {},
  })));
  await draw(0);
  if (!f.button("Dispute this turn-down")) await click(f.box.querySelector(".market-job-row")!);
  await click(f.button("Dispute this turn-down"));
  await f.type("My evidence");
  const yes = () => f.button("Yes, dispute it");
  const old = yes();
  Object.assign(costs, { id: "second", payer: "two", bond: token("1500000"), reviewEndsAt: ends + 60000 });
  await draw(1);
  expect(f.field().value).toBe("My evidence");
  expect(f.box.textContent).toContain("Editor's own money puts up a bond of 1.50 USDC");
  expect(f.box.textContent).toMatch(/costs changed.*payer changed.*deadline changed/i);
  expect(yes().hasAttribute("disabled")).toBe(true);
  await draw(1, "1", "1500000");
  expect(yes().hasAttribute("disabled")).toBe(true);
  await draw(1, "10000000", "1500000");
  expect(yes().hasAttribute("disabled")).toBe(false);
  await click(old);
  expect(sent).toEqual([]);
  await click(yes());
  expect(sent).toEqual([{ jobId: job.id, review: { action: "dispute", quoteId: "second", note: "My evidence", attachments: [], files: [] } }]);
});

it("restores edits made after a round change against the new submission only", async () => {
  const f = await jobs();
  await f.ask();
  await f.type("On the earlier delivery");
  f.costs.submissionCount++;
  f.costs.id = "resubmitted";
  await f.draw({ updatedAt: f.job.updatedAt + 1 });
  expect(f.field()?.value).toBe("On the earlier delivery");
  await f.type("On the revised delivery");
  await f.leave();
  const next = await f.mount();
  await next.ask();
  expect(next.field().value).toBe("On the revised delivery");
  await next.leave();
  f.costs.submissionCount--;
  const earlier = await f.mount();
  await earlier.ask();
  expect(earlier.field().value).not.toBe("On the revised delivery");
});

it("keeps the newer saved note when a stale window continues typing", async () => {
  const a = await jobs();
  const b = await a.mount();
  await a.ask();
  await a.type("Earlier");
  await b.ask();
  await b.type("Updated in the second window");
  await a.type("Conflicting edit in the first window");
  expect(a.field().value).toContain("Conflicting edit");
  expect.soft(a.box.textContent).toMatch(/another window|copy it/i);
  await a.leave();
  await b.leave();
  const back = await a.mount();
  await back.ask();
  expect(back.field().value).toBe("Updated in the second window");
});

it("keeps a bound note when another window has not learned the delivery round", async () => {
  const a = await jobs();
  await a.ask();
  await a.type("For this round");
  const wait = Promise.withResolvers<void>();
  const b = await jobs({ delay: wait.promise });
  await b.ask();
  await b.type("Waiting for the price");
  await act(async () => wait.resolve());
  expect(b.field().value).toBe("Waiting for the price");
  expect.soft(b.box.textContent).toMatch(/another window|copy it/i);
  await b.leave();
  await a.leave();
  const back = await a.mount();
  await back.ask();
  expect(back.field().value).toBe("For this round");
});

it("retires the pay button when a legacy review's fallback payer changes", async () => {
  const first = await jobs();
  Object.assign(first.job, { approvalInMarket: true });
  Object.assign(first.costs, { payer: undefined });
  await first.leave();
  const f = await first.mount();
  const pay = f.pay();
  expect(pay.textContent).toContain("your main balance");
  await f.draw({ approvalInMarket: false });
  expect(f.pay()?.hasAttribute("disabled")).toBe(true);
  await click(pay);
  expect(first.calls).toEqual([]);
});

it("shows the main payer for a chat request and recovers when a legacy review omits it", async () => {
  const first = await jobs({ refusal: "NOT_ENOUGH_MONEY" });
  const { USDC_MINT } = await import("../src/vendor/agenc-wallet/format.js");
  Object.assign(first.job, { kind: "request", approvalInMarket: true, agentId: "editor",
    price: { mint: USDC_MINT, units: "1234567", decimals: 6, lamports: "1234567", usdCents: null } });
  Object.assign(first.costs, { payer: undefined });
  await first.leave();
  const f = await first.mount();
  expect.soft(f.box.textContent).toMatch(/1\.234567 USDC from your main balance/i);
  await click(f.pay());
  await vi.waitFor(() => expect(f.box.textContent).toContain("Review again."));
  await f.draw({}, "2000000");
  expect(f.box.textContent).toContain("Review again.");
  await f.draw({}, "12000000");
  expect(f.box.textContent).not.toContain("Review again.");
  expect(first.calls).toHaveLength(1);
});
