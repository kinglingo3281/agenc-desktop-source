import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { JobView } from "../src/vendor/agenc-wallet/types.js";
import { deliveredJob } from "./helpers/market-read-counter.js";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";

/** A window whose rows come on the screen when the test says so. */
class Screen {
  static watched = new Map<unknown, Screen>();
  constructor(readonly found: (entries: { isIntersecting: boolean }[]) => void) {}
  observe(row: unknown): void { Screen.watched.set(row, this); }
  disconnect(): void { for (const [row, watcher] of Screen.watched) if (watcher === this) Screen.watched.delete(row); }
}
let dom: MiniDom;
let root: Root;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  dom = installMiniDom();
  Screen.watched.clear();
  vi.stubGlobal("IntersectionObserver", Screen);
  Object.assign(dom.document, { compatMode: "CSS1Compat" });
  Object.assign(dom.window, { setInterval, clearInterval });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  root = createRoot(container as unknown as Element);
});
afterEach(async () => {
  await act(async () => root.unmount());
  (await import("../src/renderer/src/market.js")).forgetMarketPanel();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const rows = () => dom.document.querySelectorAll(".market-job");
const move = (row: MiniElement, isIntersecting: boolean) => act(async () => { Screen.watched.get(row)?.found([{ isIntersecting }]); });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

async function show(jobs: JobView[], answer: (id: string) => unknown, focusJobId: string | null = null) {
  const { MarketJobs } = await import("../src/renderer/src/components/market/MarketJobs.js");
  const asked: string[] = [];
  dom.window.agenc = { timeline: true, marketCall: async (method: string, { jobId }: { jobId: string }) => {
    asked.push(`${method} ${jobId}`);
    return method === "jobs.reviewRecord"
      ? { ok: true, result: { entries: [], historyAvailable: true, termsAvailable: true, quote: null } } : answer(jobId);
  } };
  await act(async () => {
    root.render(createElement(MarketJobs, {
      data: { overview: { agents: [] }, buying: jobs, working: [], jobsStale: false } as never,
      role: "buying", onRole() {}, focusJobId, onFocused() {}, onFindSomeone() {}, refresh() {},
    }));
  });
  return asked;
}
const about = (asked: readonly string[]) => [...new Set(asked.map(one => one.split(" ")[1]))];

it("reads only the jobs that are on the screen, not forty at once", async () => {
  const jobs = Array.from({ length: 40 }, (_, n): JobView => ({ ...deliveredJob(), id: `job_${n}`, task: `Task${n}`, previewTruncated: true }));
  const asked = await show(jobs, id => ({ ok: true, result: { job: { ...jobs.find(job => job.id === id)!, previewTruncated: false } } }));
  await wait(5_000);
  expect(rows()).toHaveLength(40);
  expect(asked).toEqual([]);
  await move(rows()[0]!, true);
  await wait(150);
  expect(about(asked)).toEqual(["job_0"]);
  // Scrolled past: on the screen for a moment only.
  await move(rows()[7]!, true);
  await wait(100);
  await move(rows()[7]!, false);
  await wait(5_000);
  expect(about(asked)).toEqual(["job_0"]);
  // A press asks at once.
  await act(async () => { rows()[9]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  await act(async () => { rows()[9]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  expect(about(asked)).toEqual(["job_0", "job_9"]);
  // What was read stays read when the job leaves the screen.
  expect(Screen.watched.has(rows()[0])).toBe(false);
});

it("reads a job at once when another screen asks for it", async () => {
  const jobs = Array.from({ length: 3 }, (_, n): JobView => ({ ...deliveredJob(), id: `job_${n}`, task: `Task${n}` }));
  Object.assign(Object.getPrototypeOf(dom.document.createElement("li")), { scrollIntoView() {} });
  expect(about(await show(jobs, () => ({ ok: true, result: { job: jobs[2] } }), "job_2"))).toEqual(["job_2"]);
});

it("shows Cancel from the first moment, says that it reads the figures, and frees it only with them", async () => {
  const job: JobView = { ...deliveredJob(), status: "waiting", statusText: "Waiting for the provider to start.", canApprove: false, result: null, autoApproveAt: null };
  const whole = { ...job, refundQuote: "The full price comes back." };
  let answer: (value: unknown) => void = () => {};
  await show([job], () => new Promise(resolve => { answer = resolve; }));
  const cancel = () => buttonNamed(dom, "Cancel and get the price back")!;
  await act(async () => { rows()[0]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  expect(cancel().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("reading what comes back");
  await act(async () => answer({ ok: false, error: { code: "BUSY", message: "Busy for a moment.", retryable: true } }));
  expect(cancel().hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("What comes back could not be read.");
  await act(async () => { dom.document.querySelectorAll("button").filter(node => node.textContent.trim() === "Try again").at(-1)!.dispatchEvent(new MiniEvent("click")); });
  expect(dom.document.body.textContent).toContain("reading what comes back");
  await act(async () => answer({ ok: true, result: { job: whole } }));
  expect(cancel().hasAttribute("disabled")).toBe(false);
  expect(dom.document.body.textContent).not.toContain("reading what comes back");
});

it("keeps Cancel on the card while the wallet cannot read the job, and frees it with the next row", async () => {
  // The owner's own Solana provider refused calls for 15 seconds (2026-12-24): the button was gone, without a word.
  const { canRefund: _, ...rest } = deliveredJob();
  const unread: JobView = { ...rest, id: "job_1", task: "Task1", status: "waiting", statusText: "Waiting for the provider to start.", canRefund: false,
    refundUnread: true, canApprove: false, result: null, autoApproveAt: null, updatedAt: 1 };
  const free: JobView = { ...unread, canRefund: true, refundQuote: "The full price comes back.", updatedAt: 2 };
  delete (free as { refundUnread?: true }).refundUnread;
  let whole = unread;
  const answer = () => ({ ok: true, result: { job: whole } });
  await show([unread], answer);
  const cancel = () => buttonNamed(dom, "Cancel and get the price back");
  await act(async () => { rows()[0]!.querySelector("button")!.dispatchEvent(new MiniEvent("click")); });
  await wait(1_000);
  expect(cancel()?.hasAttribute("disabled")).toBe(true);
  expect(dom.document.body.textContent).toContain("What comes back could not be read yet. Market tries again by itself.");
  whole = free;
  await show([free], answer);
  await wait(1_000);
  expect(cancel()?.hasAttribute("disabled")).toBe(false);
  expect(dom.document.body.textContent).not.toContain("could not be read");
  // Somebody took it: nothing to cancel, and nothing about it.
  whole = { ...unread, status: "working", updatedAt: 3 };
  delete (whole as { refundUnread?: true }).refundUnread;
  await show([whole], answer);
  await wait(1_000);
  expect(cancel()).toBeFalsy();
  expect(dom.document.body.textContent).not.toContain("could not be read");
});
