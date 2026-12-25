/** What the desk makes of the wallet's words when they come late, in pieces, or about a delivery that lacks something. No wallet and no chain, only the desk. */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import type { Ask, AskInput, BotContext, Quote } from "../contract.js";
import { quoteBody } from "../owner/asks.js";
import { Ui } from "../owner/pages.js";
import { reviewAsk } from "./asks.js";
import { Desk, FOR_AN_ORDER } from "./desk.js";
import { shortId } from "../ids.js";
import { openEvents } from "../store/events.js";
import { openNotices } from "../store/notices.js";
import { routineRuns } from "../routine.js";
import { OrderBook, operationOf, wishDigest, type Order } from "./orders.js";
import { checkPost } from "./wish.js";

const folders: string[] = [];
const stores: { close(): void }[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000, END = NOW + 86_400_000, MINUTE = 60_000;
const CALL = { session: "chat", call: "c", signal: new AbortController().signal };
const job = (status: string, autoApproveAt: number | null = null, more: Partial<JobView> = {}) =>
  ({ id: "job_1", status, autoApproveAt, terms: null, error: null, canAskChanges: true, result: null, ...more }) as unknown as JobView;
const file = (name: string) => ({ name, type: "text/csv", bytes: 1, sha256: "" });
/** A delivery that was read, with these files. */
const read = (...names: string[]) => ({ result: { verified: true, text: "Here.", files: names.map(file) } }) as unknown as Partial<JobView>;

function desk(call: (desk: Desk, method: string) => Promise<unknown> = async () => ({ jobs: [] }), files: string[] = []) {
  const folder = mkdtempSync(join(tmpdir(), "bot-desk-"));
  folders.push(folder);
  const said: string[] = [], asks: Ask[] = [], clock = { now: NOW };
  const turns = new Map<string, Promise<unknown>>(), ids = new Set<string>();
  const events = openEvents(join(folder, "events.jsonl"), () => clock.now);
  const book = openNotices(join(folder, "notices.jsonl"), [], () => clock.now);
  stores.push(events, book);
  const ctx = {
    paths: { home: folder, asks: join(folder, "asks.json") }, agentId: "agent_1", now: () => clock.now, signal: new AbortController().signal, log: () => {},
    events, notices: { ...book, add: (notice: Parameters<typeof book.add>[0]) => { if (!ids.has(notice.id)) said.push(notice.text); ids.add(notice.id); book.add(notice); } },
    asks: { find: () => null, list: () => asks, close: () => {}, open: (input: AskInput<unknown>) => { const ask = { ...input, id: `ask-${asks.length}`, state: "open" } as unknown as Ask; asks.push(ask); return ask; } },
    limits: async () => ({ state: "off", limits: null }), onWallet: () => () => {}, bot: "BotsWallet", finality: async () => ({ state: "finalized" }),
    alone: (key: string, work: () => Promise<unknown>) => {
      const turn = (turns.get(key) ?? Promise.resolve()).then(work, work);
      turns.set(key, turn);
      return turn;
    },
    wallet: { call: (method: string) => call(made, method) }, reader: { call: (method: string) => call(made, method) },
  };
  const made = new Desk(ctx as unknown as BotContext);
  made.book.save({ id: "order-1", operation: "one", digest: "d", state: "taken", since: NOW, createdAt: NOW, step: 3, sends: 1, by: "chat", calls: [], reason: "",
    tries: [{ key: "k", deadline: 0, at: NOW, job: "job_1" }],
    wish: { kind: "post", title: "Haiku", brief: "Haiku", price: { asset: "USDC", units: "1000000" }, deliverSecs: 86_400, reviewSecs: 86_400, checks: [], files } } as Order);
  /** What the next answer brings, and nobody hears twice. */
  const heard = () => { const next = book.pending(20); book.shown(next.map(({ id }) => id)); return next.map(({ text }) => text); };
  return { desk: made, said, asks, clock, heard, see: (view: JobView) => made.see(made.order("order-1"), view) };
}
const settled = () => new Promise(resolve => { setTimeout(resolve, 5); });

it("separates the exact USDC shortfall from the rounded SOL estimate and clears both on refresh", async () => {
  const agent = { id: "agent_1", balanceKnown: true, balance: { lamports: "1090879" }, usdcBalance: { units: "999999" } };
  const costs = [{ asset: "USDC", units: "1000000" }, { asset: "SOL", units: "5000" }] as const;
  const { desk: d } = desk(async () => ({ agents: [agent] }));
  expect(await d.lacks(costs, FOR_AN_ORDER)).toBe(
    "The bot's wallet lacks 0.000001 USDC for this. We estimate the bot needs 0.001 SOL more. The network may require keeping up to 0.001 SOL.");
  agent.balance.lamports = "1095880";
  agent.usdcBalance.units = "1000000";
  expect(await d.lacks(costs, FOR_AN_ORDER, true)).toBeNull();
});

it("never quotes an exact USDC shortage from an old or unread balance", async () => {
  const agent = { id: "agent_1", balanceKnown: true, balance: { lamports: "5000000" }, usdcBalance: { units: "0" } };
  for (const result of [{ agents: [{ ...agent, usdcBalance: null }] }, { agents: [agent], offline: true }, null]) {
    let reads = 0;
    const { desk: d } = desk(async () => ++reads === 1 ? { agents: [agent] } : result);
    expect(await d.lacks([{ asset: "USDC", units: "1000000" }], FOR_AN_ORDER)).toBeNull();
    expect(reads).toBe(2);
  }
});

describe("the files of a delivery", () => {
  const body = "Smoke\nAsh\n", sha256 = createHash("sha256").update(body).digest("hex");
  const delivered = () => desk(async (_desk, method) => method === "jobs.get" ? { job: job("delivered", END) }
    : method === "jobs.delivery" ? { result: { verified: true, hash: "h", text: "Here.", files: [{ name: "names.csv", type: "text/csv", bytes: body.length, sha256 }] } }
    : method === "jobs.file" ? { file: { base64: Buffer.from(body).toString("base64") } } : { jobs: [] }).desk;
  const saved = async (d: Desk) => {
    const read = await d.read("order-1", undefined, CALL);
    return (read.data?.files as { name: string; path: string | null }[])[0];
  };

  it("take the place of whatever has their name, and nothing outside of the order's folder is written", async () => {
    const d = delivered(), { home } = d.ctx.paths, folder = join(home, "orders", "order-1"), path = join(folder, "names.csv"), other = join(home, "other.txt");
    expect(await saved(d)).toMatchObject({ name: "names.csv", path });
    // An archive that was unpacked there can hold a link.
    writeFileSync(other, "mine");
    for (const target of [other, join(home, "not-there.txt")]) {
      rmSync(path);
      symlinkSync(target, path);
      expect(await saved(d)).toMatchObject({ path });
      expect(readFileSync(path, "utf8")).toBe(body);
      expect([lstatSync(path).isFile(), lstatSync(path).mode & 0o777]).toEqual([true, 0o600]);
    }
    expect(readFileSync(other, "utf8")).toBe("mine");
    expect(existsSync(join(home, "not-there.txt"))).toBe(false);
    expect(readdirSync(folder)).toEqual(["names.csv"]);
  });

  it("are not saved where the folder of the order leads elsewhere", async () => {
    for (const link of ["orders", "orders/order-1"]) {
      const d = delivered(), { home } = d.ctx.paths, elsewhere = join(home, "elsewhere");
      mkdirSync(elsewhere);
      if (link !== "orders") mkdirSync(join(home, "orders"));
      symlinkSync(elsewhere, join(home, link));
      expect(await saved(d)).toEqual({ name: "names.csv", type: "text/csv", bytes: body.length, path: null });
      expect(readdirSync(elsewhere)).toEqual([]);
    }
  });
});

it("never moves an order back to what a list said before the order moved on", async () => {
  const { desk: d, said } = desk(async (d, method) => {
    if (method === "jobs.get") return { job: job("delivered", END) };
    // While the wallet writes its list, the chat reads the order and sees the delivery.
    const list = { jobs: [job("working")] };
    await d.turn("order-1", async order => { d.see(order, job("delivered", END)); });
    return list;
  });
  await d.follow(true);
  expect(d.order("order-1").state).toBe("delivered");
  await d.follow(true);
  expect(said.filter(text => text.includes("was delivered"))).toHaveLength(1);
});

it("tells a delivery once, with the time after which it is paid by itself", () => {
  const { said, see } = desk();
  // The first look finds the delivery, but not yet how long its review lasts.
  see(job("delivered"));
  expect(said).toEqual([]);
  see(job("delivered", END));
  see(job("delivered"));
  see(job("delivered", END));
  expect(said).toHaveLength(1);
  expect(said[0]).toContain("Without a decision 1.00 USDC is paid by itself on");
  // Another delivery after changes is told again.
  see(job("delivered", END + 3_600_000));
  expect(said).toHaveLength(2);
});

it("keeps quiet while AgenC sends a delivery without its files back, then says once what happened", async () => {
  const { desk: d, said, asks, see } = desk(undefined, ["names.csv", "notes.md"]);
  expect(d.say(see(job("delivered", END, read("names.csv"))))).toBe("\"Haiku\" was delivered without notes.md. AgenC sends it back by itself. Nothing is paid.");
  await settled();
  expect([said, asks]).toEqual([[], []]);
  see(job("changes_requested", null, { requiredFileNotice: "Asked for changes: notes.md is missing." }));
  see(job("changes_requested", null, { requiredFileNotice: "Asked for changes: notes.md is missing." }));
  expect(said).toEqual(["\"Haiku\" came back. The delivery had no file notes.md. AgenC sent it back. Nothing was paid. 1.00 USDC stays held."]);
  expect(asks).toEqual([]);
});

it.each([
  ["Asked for changes by itself: nothing was uploaded for this delivery, only its fingerprint, and it was about to be paid.", "There was nothing to read in this delivery."],
  ["Asked for changes by itself: what was uploaded for this delivery is not what was recorded, and it was about to be paid.", "What was uploaded for this delivery is not what was recorded."],
  ["Asked for changes. This job asks for a file. The delivery has none.", "The delivery had no file."],
])("says why a delivery went back by itself: %s", (notice, why) => {
  const { said, see } = desk();
  see(job("changes_requested", null, { requiredFileNotice: notice }));
  expect(said).toEqual([`"Haiku" came back. ${why} AgenC sent it back. Nothing was paid. 1.00 USDC stays held.`]);
});

it("says nothing about changes the owner asked for", () => {
  const { said, see } = desk();
  see(job("changes_requested"));
  expect(said).toEqual([]);
});

it("asks to turn a delivery down that lacks a file and cannot go back any more", async () => {
  const { said, asks, see } = desk(undefined, ["names.csv", "notes.md"]);
  see(job("delivered", END, { ...read(), canAskChanges: false }));
  await settled();
  expect(said).toEqual([expect.stringMatching(/^"Haiku" was delivered without names\.csv, notes\.md\. Turn it down, or it is paid all the same\. Without a decision 1\.00 USDC is paid by itself on .+\.$/)]);
  expect(asks).toMatchObject([{ kind: "turn_down", data: { reason: "The delivery has no file names.csv, notes.md." } }]);
});

it("gives a delivery to the owner after all when AgenC could not send it back", async () => {
  const view = job("delivered", END, read());
  const { desk: d, said, asks, clock, see } = desk(async () => ({ jobs: [view] }), ["names.csv", "notes.md"]);
  see(view);
  clock.now += 4 * MINUTE;
  await d.follow(true);
  await settled();
  expect([said, asks]).toEqual([[], []]);
  clock.now += 2 * MINUTE;
  await d.follow(true);
  await d.follow(true);
  await settled();
  expect(said).toEqual([expect.stringMatching(/^"Haiku" was delivered without names\.csv, notes\.md\. AgenC could not send it back by itself yet\. Turn it down, or ask for changes\. Without a decision /)]);
  expect(asks).toHaveLength(1);
});

it("leaves one text for one text file to the owner, because it can be that file", async () => {
  const { said, asks, see } = desk(undefined, ["names.csv"]);
  see(job("delivered", END, read()));
  await settled();
  expect(said).toEqual([expect.stringContaining("\"Haiku\" was delivered. Read it, then pay")]);
  expect(asks).toMatchObject([{ kind: "pay" }]);
});

it("says that it still looks for orders after a restore, never that there are none", async () => {
  let state = "looking";
  const { desk: d } = desk(async (_, method) => method === "overview" ? { restoredOrders: { state, found: 0 } } : { jobs: [] });
  const say = async () => { const answer = await d.list(CALL); return answer.ok && answer.text; };
  d.book.save({ ...d.order("order-1"), state: "paid", receipt: "done" });
  expect(await say()).toBe("AgenC still looks on the marketplace for orders its records do not have. Ask again in a few minutes.");
  state = "done";
  expect(await say()).toBe("No order is open.");
});

it("takes the title of a found order over once its text could be read", () => {
  const { desk: d } = desk();
  d.book.save({ ...d.order("order-1"), step: 0, state: "sending", tries: [{ key: "", deadline: 0, at: NOW, job: "job_1" }] });
  d.see(d.order("order-1"), job("waiting", null, { title: "Order 7xKd...3fQa", request: "" }));
  d.see(d.order("order-1"), job("waiting", null, { title: "Ten names", request: "Ten names\n\nFor a cat." }));
  expect(d.order("order-1").wish).toMatchObject({ title: "Ten names", brief: "Ten names\n\nFor a cat." });
});

it("says once what is missing when a refund waits for its network fee", () => {
  const { desk: d, said, see } = desk();
  const waits = job("waiting", null, { statusText: "Add 0.0021 SOL to the paying agent for the refund fee and any record rent." });
  see(waits);
  expect(d.say(see(waits))).toBe("\"Haiku\" is open for everybody and pays 1.00 USDC. Nobody took it yet. The money cannot come back yet. The bot's wallet needs 0.0021 SOL more for the network.");
  expect(said).toEqual(["\"Haiku\": The money cannot come back yet. The bot's wallet needs 0.0021 SOL more for the network. The AgenC screen shows where to send it. Then the money comes back by itself."]);
  // Once the SOL is there, the sentence goes.
  expect(d.say(see(job("waiting")))).not.toContain("cannot come back");
});

it("counts a long delivery as read only from its first part to its last, before the bot may pay alone", async () => {
  const text = "x".repeat(20_000), hash = createHash("sha256").update(text).digest("hex");
  const { desk: d, asks } = desk(async (_, method) => method === "jobs.get" ? { job: job("delivered", END) }
    : method === "jobs.delivery" ? { result: { verified: true, text, files: [], hash, textTruncated: false } } : method === "jobs.reviewRecord" ? { quote: null } : { jobs: [] });
  d.ctx = { ...d.ctx, limits: async () => ({ state: "on", limits: { buy: { payAlone: true } } }) as never };
  const last = await d.read("order-1", 2, CALL);
  expect(last).toMatchObject({ ok: true, data: { delivery: { part: 2, parts: 2 } } });
  await expect(d.pay("order-1", "")).rejects.toMatchObject({ error: "bad_input", message: expect.stringContaining("Read the delivery first") });
  await d.read("order-1", 1, CALL);
  await expect(d.pay("order-1", "")).rejects.toMatchObject({ error: "bad_input" });
  await d.read("order-1", 2, CALL);
  // Now it gets as far as the wallet. That has no terms here, so the owner is asked.
  expect(await d.pay("order-1", "")).toMatchObject({ ok: true, data: { state: "asked" } });
  expect(asks.at(-1)).toMatchObject({ kind: "pay" });
});

it("shows every word of a delivery with many emoji before the bot may pay alone", async () => {
  // An emoji is one sign and takes two units or more. Parts were cut by signs and shortened by units, so the end of each was missing.
  const posts = Array.from({ length: 400 }, (_, i) => `Post ${i + 1}: \u{1F950}\u{1F35E}\u{2615}\u{FE0F}\u{1F469}\u{200D}\u{1F373} fresh bread, code BREAD${i + 1}.`), text = posts.join("\n");
  // One more letter in front each time, so that the end of a part falls on every place of a sign.
  for (let shift = 0; shift < 12; shift++) {
    const sent = "x".repeat(shift) + text, hash = createHash("sha256").update(sent).digest("hex");
    const { desk: d } = desk(async (_, method) => method === "jobs.get" ? { job: job("delivered", END) }
      : method === "jobs.delivery" ? { result: { verified: true, text: sent, files: [], hash, textTruncated: false } } : method === "jobs.reviewRecord" ? { quote: null } : { jobs: [] });
    const part = async (at: number) => ((await d.read("order-1", at, CALL)) as { data?: Record<string, unknown> }).data!.delivery as { text: string; parts: number; cut?: string[] };
    const parts = [await part(1)];
    while (parts.length < parts[0]!.parts) parts.push(await part(parts.length + 1));
    expect(parts.length).toBeGreaterThan(1);
    for (const one of parts) { expect(one.cut).toBeUndefined(); expect(one.text.length).toBeLessThanOrEqual(12_000); }
    // A space or a line end where one part ends and the next begins is not shown. Every sign is.
    const bare = (words: string) => words.replace(/\s/g, "");
    expect(bare(parts.map(one => one.text).join(""))).toBe(bare(sent));
    d.ctx = { ...d.ctx, limits: async () => ({ state: "on", limits: { buy: { payAlone: true } } }) as never };
    expect(await d.pay("order-1", "")).toMatchObject({ ok: true, data: { state: "asked" } });
  }
});

it("orders nothing new while the wallet still looks for orders its records do not know", async () => {
  let state = "looking";
  const sent: string[] = [];
  const { desk: d } = desk(async (_, method) => {
    sent.push(method);
    if (method === "overview") return { restoredOrders: { state, found: 0 }, agents: [] };
    return method === "market.post" ? { job: job("waiting", null, { id: "job_2" } as Partial<JobView>), approval: null } : { jobs: [] };
  });
  const wish = { action: "post" as const, title: "Ten names", request: "Ten names for a grey cat.", reward_usdc: "1.00" };
  // The same call twice, and the same wish from another chat, all at once.
  const three = () => Promise.all([["chat", "1"], ["chat", "1"], ["other", "1"]].map(([session, call]) =>
    d.place(wish, { session: session!, call: call!, signal: new AbortController().signal }).catch((error: unknown) => error)));
  const busy = { error: "busy", again: "later", message: expect.stringMatching(/^AgenC still looks on the marketplace .* Nothing was ordered, so that nothing is ordered twice\.$/) };
  expect(await three()).toMatchObject([busy, busy, busy]);
  expect(sent).not.toContain("market.post");
  expect(d.book.all()).toHaveLength(1);
  state = "done";
  const placed = await three() as { ok: boolean; data: { order: string; state: string } }[];
  expect(placed.map(({ ok }) => ok)).toEqual([true, true, true]);
  expect(new Set(placed.map(({ data }) => data.order)).size).toBe(1);
  expect(sent.filter(method => method === "market.post")).toHaveLength(1);
  expect(d.book.all()).toHaveLength(2);
});

it("gives the same wish a key of its own each time, also when its older orders are not kept any more", async () => {
  const { desk: before } = desk(async (_, method) => method === "market.post" ? { job: job("waiting", null, { id: "job_2" } as Partial<JobView>), approval: null } : { jobs: [] });
  const wish = { action: "post" as const, title: "Ten names", request: "Ten names for a grey cat.", reward_usdc: "1.00" };
  const checked = checkPost(wish);
  if (!checked.ok) throw new Error("the wish");
  const digest = wishDigest(checked.wish), file = join(before.ctx.paths.home, "orders.json"), used = new Set<string>();
  const ended = (n: number): Order => {
    const operation = operationOf("agent_1", digest, String(n));
    return { ...before.order("order-1"), id: shortId("order", operation), operation, digest, wish: checked.wish, state: "paid", receipt: "done", createdAt: NOW + n };
  };
  // Ordered every day for most of a year. The wallet answers with the old purchase to a key it has seen.
  const orders = Array.from({ length: 200 }, (_, n) => ended(n));
  for (const { operation } of orders) used.add(operation);
  writeFileSync(file, JSON.stringify({ v: 1, orders }) + "\n", { mode: 0o600 });
  const d = new Desk(before.ctx);
  for (let day = 0; day < 3; day += 1) {
    const next = ended(d.book.times(digest));
    expect(used.has(next.operation)).toBe(false);
    used.add(next.operation);
    d.book.save(next);
  }
  expect(d.book.all()).toHaveLength(200);
  const answer = await d.place(wish, { session: "chat", call: "204", signal: new AbortController().signal });
  expect(answer).toMatchObject({ ok: true, data: { state: "placed" } });
  expect(used.has(d.order(answer.data!.order as string).operation)).toBe(false);
  expect(new OrderBook(file).times(digest)).toBe(204);
});

it("does not say that money is in the wallet while the marketplace still holds it, whoever ended the order", async () => {
  const back = { kind: "refund", recipient: "BotsWallet", deferred: true, amount: { units: "1000000" } };
  const { desk: d, said, clock, see } = desk(async (_, method) => method === "jobs.callOutcome" ? { job: job("refunded"), approval: null, receipt: { signatures: {} } }
    : { jobs: [], rows: [{ account: "BotsWallet", signature: "theirs", kind: "credit", delta: "0", failed: false, usdcMovements: [back] }] });
  see(job("in_review"));
  see(job("refunded"));
  clock.now += 11 * MINUTE;
  await d.follow(true);
  expect(said).toEqual(["Money back: 1.00 USDC for \"Haiku\" belongs to the bot's wallet again, but it could not be paid in. It waits at the marketplace, and one yes brings it in."]);
});

it("knows an order that was found on the marketplace when the same is asked for again", async () => {
  const sent: string[] = [];
  const text = "Ten names\n\nTen names for a grey cat.";
  const found = job("waiting", null, { id: "job_7", title: "Ten names", request: text, kind: "request", createdAt: NOW, price: { lamports: "20000000", usdCents: null } } as Partial<JobView>);
  const { desk: d } = desk(async (_, method) => {
    sent.push(method);
    return method === "market.post" ? { job: job("waiting", null, { id: "job_8" } as Partial<JobView>), approval: null } : method === "jobs.get" ? { job: found } : { jobs: [found] };
  });
  await d.start();
  const theirs = d.book.all().find(order => order.tries[0]!.job === "job_7")!;
  const wish = { action: "post" as const, title: "Ten names", request: "Ten names for a grey cat.", reward_sol: "0.02" };
  const call = (id: string) => ({ session: "chat", call: id, signal: new AbortController().signal });
  expect(await d.place(wish, call("1"))).toMatchObject({ ok: true, data: { order: theirs.id, state: "placed", notes: [expect.stringMatching(/^This is the order from before\. Nothing was sent again\./)] } });
  expect(sent).not.toContain("market.post");
  // Another price is another order, and so is one that was asked for a second time by a name of its own.
  for (const other of [{ ...wish, reward_sol: "0.03" }, { ...wish, operation_id: "6f1b2c3d-0000-4000-8000-000000000001" }])
    expect(await d.place(other, call(JSON.stringify(other)))).toMatchObject({ ok: true, data: { state: "placed", order: expect.not.stringContaining(theirs.id) } });
  expect(sent.filter(method => method === "market.post")).toHaveLength(2);
});

it("takes a found order over once when two looks name it at the same moment", async () => {
  const found = job("waiting", null, { id: "job_7", title: "Ten names", request: "Ten names", kind: "request", createdAt: NOW, price: { lamports: "20000000", usdCents: null } } as Partial<JobView>);
  let tell = (_: { type: string; jobId: string }) => {}, looks = 0;
  const { desk: d } = desk(async (_, method) => {
    // The wallet names the order once more while the first look is still about to write it down.
    if (method === "jobs.list" && ++looks === 2) { await new Promise(resolve => { setTimeout(resolve, 1); }); tell({ type: "job", jobId: "job_7" }); }
    return { jobs: [found] };
  });
  const theirs = () => d.book.all().find(order => order.tries[0]!.job === "job_7");
  let marked = false;
  const { notices, alone } = d.ctx;
  d.ctx = { ...d.ctx, onWallet: (listen: never) => { tell = listen; return () => {}; }, alone: (key: string, work: () => Promise<void>) => alone(key, () => settled().then(work)), notices: { ...notices, add: (input: never) => {
    // Something happens to it as soon as it is there, once.
    if (!marked) queueMicrotask(() => { d.book.save({ ...structuredClone(theirs()!), reminded: 1 }); });
    marked = true;
    return notices.add(input);
  } } } as unknown as BotContext;
  await Promise.all([d.start(), d.follow(true)]);
  expect(looks).toBe(2);
  expect(theirs()).toMatchObject({ state: "placed", reminded: 1 });
});

describe("an order that ends by itself, because a time is over", () => {
  const seconds = END / 1_000, BACK = "Your 1.00 USDC come back by themselves.", held = { marketplaceDeadline: seconds } as Partial<JobView>, frozen = { reviewEndsAt: END } as Partial<JobView>;
  const cases: [string, JobView, string][] = [
    ["nobody took it", job("waiting", null, held), `Nobody took "Haiku" in time. ${BACK}`],
    ["nobody delivered", job("working", null, held), `"Haiku" was not delivered in time. ${BACK}`],
    ["nobody decided", job("delivered", END), "The time to decide about \"Haiku\" is over, so 1.00 USDC are paid by themselves."],
    ["nobody disputed", job("in_review", null, frozen), `Nobody disputed that "Haiku" was turned down. ${BACK}`],
    ["the reviewers did not decide", job("in_review", null, { ...frozen, turnDown: { disputed: true } } as Partial<JobView>), `The marketplace's reviewers did not decide about "Haiku" in time. ${BACK}`],
  ];
  const money = { rows: [{ kind: "refund", signature: "back", account: "BotsWallet", delta: "1", payerFee: "0", at: null, failed: false, usdcMovements: [] }] };
  const close = (d: Desk) => d.follow(true);

  it.each(cases)("says so once: %s", async (_, view, words) => {
    const { desk: d, clock, heard, see } = desk(async (_, method) => method === "wallet.moneyHistory" ? money : { jobs: [{ ...job("refunded"), error: "Why." }], receipt: { signatures: { settle: "back" } } });
    see(view);
    heard();
    // This computer slept, and what the wallet service has of the order is from before that. Somebody can have come since.
    clock.now = END + 60 * MINUTE;
    see(view);
    expect(heard()).toEqual([]);
    see({ ...view, timeOver: true });
    expect(d.say(d.order("order-1"))).toBe(words);
    expect(d.standing(d.order("order-1"))).toMatch(/ by itself$/);
    expect(heard()).toEqual([words]);
    see({ ...view, timeOver: true });
    // Why it ended was said with that already. The money itself comes with its receipt, once.
    if (view.status === "delivered") return expect(d.whyPaid("job_1")).toBeNull();
    await close(d);
    expect(heard()).toEqual([expect.stringMatching(/^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\.\nReceipt for "Haiku"\nBack: 1\.00 USDC\nStatus: confirmed on Solana\n/)]);
    await close(d);
    expect(heard()).toEqual([]);
  });

  it.each(cases.filter(([, { status }]) => status !== "delivered"))("says once more when the money is not there ten minutes later, and then its end too: %s", async (_, view, words) => {
    let now = view, looks = 0;
    const { desk: d, clock, heard } = desk(async (_, method) => method === "wallet.moneyHistory" ? money : method === "jobs.get" ? (looks += 1, { job: now }) : method === "jobs.list" ? { jobs: [] } : { job: now, receipt: { signatures: { settle: "back" } } });
    const asks = async (minutes: number) => { clock.now += minutes * MINUTE; looks = 0; await d.news(); return heard(); };
    await asks(0);
    clock.now = END + 60 * MINUTE;
    now = { ...view, timeOver: true };
    expect(await asks(0)).toEqual([words]);
    // It is on its way, so nobody looks and nothing is said.
    expect([await asks(9), looks]).toEqual([[], 0]);
    const late = words.replace(BACK, "Your 1.00 USDC are not back yet. The marketplace still holds them. AgenC tries again by itself, and that takes a little SOL in the bot's wallet.");
    expect(await asks(1)).toEqual([late]);
    expect([d.say(d.order("order-1")), d.standing(d.order("order-1"))]).toEqual([late, "its time is over, the money is not back yet"]);
    expect(await asks(60)).toEqual([]);
    now = { ...view, status: "refunded", timeOver: undefined };
    expect(await asks(60)).toEqual([expect.stringMatching(/^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\./)]);
    await close(d);
    expect(heard()).toEqual([]);
  });

  it("says only the end where that comes before anybody heard of the time", async () => {
    const { desk: d, clock, heard, see } = desk(async (_, method) => method === "wallet.moneyHistory" ? money : { jobs: [{ ...job("refunded"), error: "Why." }], receipt: { signatures: { settle: "back" } } });
    see(job("waiting", null, held));
    clock.now = END + 1;
    see(job("waiting", null, { ...held, timeOver: true }));
    await close(d);
    expect(heard()).toEqual([expect.stringMatching(/^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\. It is final\. Why\.\nReceipt for "Haiku"\nBack: 1\.00 USDC\nStatus: final on Solana\n/)]);
  });

  it("names the deposit of a worker who did not deliver, also after the person heard that the money comes back", async () => {
    const award = { kind: "deposit award", recipient: "BotsWallet", amount: { lamports: "0", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, units: "300000" } };
    const { desk: d, clock, heard, see } = desk(async (_, method) => method === "wallet.moneyHistory" ? { rows: [{ ...money.rows[0], usdcMovements: [award] }] } : { jobs: [job("refunded")], receipt: { signatures: { settle: "back" } } });
    see(job("working", null, held));
    clock.now = END + 3 * MINUTE;
    see(job("working", null, { ...held, timeOver: true }));
    heard();
    await close(d);
    expect(heard()).toEqual([expect.stringMatching(/^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\. The bot's wallet also got 0\.30 USDC, the deposit of the worker who did not deliver\.\nReceipt for "Haiku"\nBack: 1\.00 USDC\nDeposit of the worker: 0\.30 USDC\n/)]);
  });

  it("does not promise the money of an order whose refund waits for its fee", () => {
    const { heard, see } = desk();
    see(job("waiting", null, { ...held, timeOver: true, statusText: "Add 0.0021 SOL to Bot for the refund fee" } as Partial<JobView>));
    expect(heard()).toEqual([expect.stringMatching(/^"Haiku": The money cannot come back yet\. The bot's wallet needs 0\.0021 SOL more for the network\. /)]);
    see(job("waiting", null, { ...held, timeOver: true }));
    expect(heard()).toEqual([]);
  });

  it("tells the end of money that waited for its fee, also when the person heard before that it comes back by itself", async () => {
    const { desk: d, clock, heard, see } = desk(async (_, method) => method === "wallet.moneyHistory" ? money : { jobs: [], job: job("refunded"), receipt: { signatures: { settle: "back" } } });
    const over = job("waiting", null, { ...held, timeOver: true });
    clock.now = END + MINUTE;
    see(over);
    expect(heard()).toEqual([`Nobody took "Haiku" in time. ${BACK}`]);
    see({ ...over, statusText: "Add 0.0021 SOL to Bot for the refund fee" });
    expect(heard()).toEqual([expect.stringMatching(/ The bot's wallet needs 0\.0021 SOL more for the network\. .* Then the money comes back by itself\.$/)]);
    see(over);
    see(job("refunded"));
    await close(d);
    expect(heard()).toEqual([expect.stringMatching(/^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\./)]);
  });

  it("says why a payment went out that nobody said yes to", () => {
    const paid = (minutes: number, ...views: JobView[]) => {
      const made = desk();
      for (const [at, view] of views.entries()) { if (at === views.length - 1) made.clock.now = END + minutes * MINUTE; made.see(view); }
      return made.desk.whyPaid("job_1");
    };
    const LATE = "Nobody decided about the delivery in time.", disputed = job("in_review", null, { ...frozen, turnDown: { disputed: true } } as Partial<JobView>);
    expect(paid(1, job("delivered", END), job("paid"))).toBe(LATE);
    // The computer slept from the work to the payment.
    expect(paid(1, job("working"), job("paid"))).toBe(LATE);
    expect(paid(-60, job("delivered", END), disputed, job("paid"))).toBe("The marketplace's reviewers decided for the worker.");
    // Somebody said yes to it on another computer with the same wallet.
    expect(paid(-60, job("delivered", END), job("paid"))).toBeUndefined();
    expect(desk().desk.whyPaid("another")).toBeUndefined();
  });
});

describe("an order that was given back", () => {
  const hired = (d: Desk) => d.book.save({ ...d.order("order-1"), state: "placed", wish: { ...d.order("order-1").wish, kind: "hire", service: "s", specHash: "h" } } as Order);

  it("is told once for each time, with the one question that follows, also when nobody saw that it was taken", () => {
    const { desk: d, heard, see } = desk();
    hired(d);
    see(job("waiting", null, { givenBack: 1 }));
    const words = "The seller gave \"Haiku\" back. Your 1.00 USDC are still held.";
    expect(heard()).toEqual([`${words} Ask the person: Shall I get them back? After a yes call market_buy with action cancel and order order-1 at once, without another question.`]);
    see(job("waiting", null, { givenBack: 1 }));
    expect(heard()).toEqual([]);
    // Whoever asks later reads how it stands. The question was asked.
    expect(d.say(d.order("order-1"))).toBe(words);
    expect(d.standing(d.order("order-1"))).toBe("given back by the seller, the money is held until the order is cancelled");
    see(job("working"));
    expect(d.say(d.order("order-1"))).toMatch(/^Somebody works on "Haiku"\. /);
    see(job("waiting", null, { givenBack: 2 }));
    expect(heard()).toHaveLength(1);
  });

  it("asks nothing where others can still take it", () => {
    const { desk: d, heard, see } = desk();
    see(job("waiting", null, { givenBack: 1, marketplaceDeadline: END / 1_000 }));
    expect(heard()).toEqual([expect.stringMatching(/^Whoever took "Haiku" gave it back\. It is open for everybody again, and your 1\.00 USDC are still held\. If nobody delivers until .+, they come back\.$/)]);
    expect(d.standing(d.order("order-1"))).toBe("given back, open for everybody again");
  });
});

it("waits for an order in calls of its own, five minutes at most, and then offers a routine, once for this bot", async () => {
  let view = job("working", null, { marketplaceDeadline: END / 1_000 });
  const { desk: d, clock } = desk(async (_, method) => method === "jobs.get" ? { job: view } : { jobs: [] });
  // Such a call has no time to wait itself, so only the clock moves.
  const wait = async (minutes = 0) => { clock.now += minutes * MINUTE; return (await d.wait("order-1", { session: "chat", call: "c", signal: new AbortController().signal, until: performance.now() + 5_020 }) as { text: string }).text; };
  const MORE = "Nothing new yet. Call market_buy with action wait and order order-1 once more now.";
  const over = /^Somebody works on "Haiku"\. 1\.00 USDC is held\. It is due .+\. Do not wait any longer\. Tell the person how it stands, and end your turn\./;
  for (const minutes of [0, 1, 1, 1, 1]) expect(await wait(minutes)).toBe(MORE);
  const last = await wait(1);
  expect(last).toMatch(over);
  expect(last).toMatch(/\nAsk the person this in your answer: .* shall I set up a routine that looks every 2 hours and tells you what is new\?$/);
  // An hour later the person wants it to wait again.
  for (const minutes of [60, 1, 1, 1, 1]) expect(await wait(minutes)).toBe(MORE);
  expect(await wait(1)).toMatch(new RegExp(over.source + "$"));
  // The bot stopped in the middle. What it waited then does not count for the next time.
  expect(await wait()).toBe(MORE);
  expect(await wait(6)).toBe(MORE);
  view = job("waiting", null, { givenBack: 1 });
  expect(await wait(1)).toMatch(/^Whoever took "Haiku" gave it back\. /);
});

it("does not wait for the wallet to bring money back: its list says before that how the order stands", async () => {
  const row = { ...job("working", null, { timeOver: true }), id: "job_1" };
  const { desk: d, heard } = desk((_, method) => method === "jobs.get" ? new Promise(() => {}) : Promise.resolve({ jobs: [row] }));
  expect(await d.look("order-1")).toMatchObject({ state: "taken", over: true });
  expect(heard()).toEqual(['"Haiku" was not delivered in time. Your 1.00 USDC come back by themselves.']);
});

it.each(["read", "list", "cancel"])("keeps for the next answer what this one brings along when nobody gets it any more: %s", async action => {
  const money = { rows: [{ kind: "refund", signature: "back", account: "BotsWallet", delta: "1", payerFee: "0", at: null, failed: false, usdcMovements: [] }] }, back = job("waiting", null, { givenBack: 1 });
  const words = action === "cancel" ? /^Money back: 1\.00 USDC for "Haiku" is in the bot's wallet again\./ : /^Whoever took "Haiku" gave it back\. /;
  // The chat heard the answer, gave the call up, or the computer slept in the middle of it.
  for (const lost of ["", "given up", "slept in"]) {
    const { desk: d, heard, see } = desk(async (_, method) => method === "jobs.get" ? { job: back } : method === "jobs.refund" ? { job: job("refunded") } : method === "wallet.moneyHistory" ? money : { jobs: [], receipt: { signatures: { cancel: "back" } } });
    see(job("working"));
    see(back);
    if (action === "cancel") heard();
    const call = { ...CALL, signal: lost === "given up" ? AbortSignal.abort() : CALL.signal, begun: lost === "slept in" ? NOW - 15 * MINUTE : NOW - MINUTE };
    const { text } = await (action === "read" ? d.read("order-1", undefined, call) : action === "list" ? d.list(call) : d.cancel("order-1", call)) as { text: string };
    expect(heard()).toEqual(lost ? [expect.stringMatching(words)] : []);
    if (!lost) expect(text.replace(/^(?:1 order is open|"Haiku" was cancelled)\. /, "")).toMatch(words);
  }
});

it("does not wait in a run of a routine", async () => {
  const { desk: d } = desk(async () => ({ job: job("working") }));
  routineRuns(d.ctx, "run");
  expect(await d.wait("order-1", { session: "run", call: "c", signal: new AbortController().signal, until: performance.now() + 50_000 })).toMatchObject({ text: expect.stringMatching(/ Do not wait any longer\. [^?]*$/) });
});

it("tells the newest of an order alone: what nobody heard before that is over", () => {
  const { said, heard, see } = desk();
  see(job("delivered", END));
  see(job("changes_requested"));
  see(job("delivered", END + 1));
  see(job("in_review", null, { reviewEndsAt: END, turnDown: { disputed: true } } as Partial<JobView>));
  expect(said).toHaveLength(3);
  expect(said[1]).toMatch(/^The new version of "Haiku" was delivered\. /);
  expect(heard()).toEqual([expect.stringMatching(/^The worker disputes that "Haiku" was turned down\. /)]);
});

describe("a delivery that is settled while something about it is on its way", () => {
  const text = "Here.", result = { verified: true, text, files: [], hash: createHash("sha256").update(text).digest("hex"), textTruncated: false };
  const terms = { id: "terms-1", canPay: true, actions: ["reject", "change"], deliveryHash: result.hash, reviewEndsAt: END, submissionCount: 1, claim: "c", claimGeneration: "1",
    fee: { lamports: "5000" }, rejectionTotal: { lamports: "5000" } };
  /** A desk with a delivery. `meanwhile` runs once, in the middle of that call of the wallet. */
  function delivered() {
    const called: string[] = [], meanwhile = new Map<string, (d: Desk) => unknown>();
    const made = desk(async (d, method) => {
      called.push(method);
      const now = meanwhile.get(method);
      if (now) { meanwhile.delete(method); await now(d); }
      switch (method) {
        case "jobs.get": return { job: job("delivered", END) };
        case "jobs.delivery": return { result };
        case "jobs.reviewRecord": return { quote: terms };
        case "jobs.readDeliveryChunk": return { offset: 0, base64: "", totalBytes: 0 };
        case "jobs.approve": return { job: job("paid") };
        case "overview": return { agents: [] };
        default: return { jobs: [] };
      }
    });
    made.see(job("delivered", END));
    return { ...made, called, meanwhile };
  }
  const paid = (d: Desk) => d.turn("order-1", async order => d.see(order, job("paid")));

  it("opens no request about it", async () => {
    for (const ask of [(d: Desk) => d.propose("order-1", "changes", "There are only two names."), (d: Desk) => d.otherwise("order-1", "changes", "There are only two names."), (d: Desk) => d.pay("order-1", "")]) {
      const { desk: d, asks } = delivered();
      await settled();
      const before = asks.length;
      const { limits } = d.ctx;
      // After the look at the order, while the wallet or the limits are asked.
      let looks = 0;
      d.ctx = { ...d.ctx, limits: async () => { await paid(d); return limits(); }, wallet: { call: async (method: string) => {
        if (method === "jobs.get" && ++looks === 2) await paid(d);
        return { job: job("delivered", END) };
      } } } as unknown as BotContext;
      await expect(ask(d)).rejects.toMatchObject({ error: "gone", message: "\"Haiku\" is paid with 1.00 USDC." });
      expect(asks).toHaveLength(before);
    }
  });

  it("pays nothing alone that nobody has read", async () => {
    const { desk: d, called } = delivered();
    await d.read("order-1", undefined, CALL);
    // Another delivery takes the place of the one that was read.
    d.ctx = { ...d.ctx, limits: async () => {
      await d.turn("order-1", async order => d.see(order, job("delivered", END + 3_600_000)));
      return { state: "on", limits: { buy: { payAlone: true } } };
    } } as unknown as BotContext;
    await expect(d.pay("order-1", "")).rejects.toMatchObject({ error: "bad_input", message: expect.stringContaining("Read the delivery first") });
    expect(called).not.toContain("jobs.approve");
  });

  it("sends no decision about it", async () => {
    const { desk: d, meanwhile } = delivered();
    const handler = reviewAsk("turn_down", () => d);
    const ask = d.openReview(d.order("order-1"), "turn_down", "This is no list of names.") as Parameters<typeof handler.quote>[1];
    const quote = await handler.quote(d.ctx, ask) as Quote;
    expect(quote.quoteId).toMatch(/^[0-9a-f]{64}$/);
    // It takes its turn before the decision does.
    meanwhile.set("jobs.reviewRecord", desk => { void paid(desk); });
    let sent = 0;
    const end = await handler.approve(d.ctx, ask, quote, async () => { sent += 1; return { job: job("in_review") } as never; });
    expect(end).toMatchObject({ state: "gone", outcome: "\"Haiku\" is paid with 1.00 USDC." });
    expect(sent).toBe(0);
  });
});

describe("a request about a delivery of any length", () => {
  const LONG = ["a\n".repeat(130_000) + "end", "word ".repeat(50_000) + "end", "a" + "\n".repeat(200_000) + "end"];
  /** The request as the screen gets it. */
  async function quoted(kind: "pay" | "changes" | "turn_down", text: string): Promise<{ ask: Ask; quote: Quote }> {
    const hash = createHash("sha256").update(text).digest("hex");
    const { desk: d, see } = desk(async (_desk, method) => method === "jobs.get" ? { job: job("delivered", END) }
      : method === "jobs.delivery" ? { result: { verified: true, text, files: [], hash, textTruncated: false } }
      : method === "jobs.reviewRecord" ? { quote: { id: "terms-1", canPay: true, actions: ["reject", "change"], deliveryHash: hash, reviewEndsAt: END, submissionCount: 1, claim: "c", claimGeneration: "1",
        fee: { lamports: "5000" }, rejectionTotal: { lamports: "5000" } } } : method === "overview" ? { agents: [] } : { jobs: [] });
    see(job("delivered", END));
    const ask = d.openReview(d.order("order-1"), kind, "This is no list of names.");
    return { ask, quote: await reviewAsk(kind, () => d).quote(d.ctx, ask as never) as Quote };
  }
  /** How often somebody presses a key in the smallest window until a yes counts. */
  function parts({ ask, quote }: { ask: Ask; quote: Quote }): number {
    let drawn = "";
    const none = () => () => undefined;
    const ui = new Ui({ columns: 60, rows: 18, write: text => { drawn += text; }, onData: none, onResize: none, onGone: none, open() {}, close() {} }, () => ({ wallet: "saved", risk: null, canStop: true }));
    void ui.choose({ title: quote.heading, body: quoteBody(ask, quote, null, NOW), idleMs: null, needsAll: ["yes"], options: ["no", "later", "yes"].map(value => ({ key: value[0]!, label: value, value })) }).catch(() => undefined);
    ui.close();
    return Number(/Part 1 of (\d+)/.exec(drawn)?.[1] ?? 1);
  }

  it("that refuses it is answered after a few parts, with the beginning of what was delivered", async () => {
    for (const text of LONG) for (const kind of ["changes", "turn_down"] as const) {
      const asked = await quoted(kind, text), { lines, text: shown } = asked.quote;
      expect(parts(asked)).toBeLessThanOrEqual(6);
      expect(shown).toMatch(/^(?:a|word)[^]*…$/);
      expect(lines).toContainEqual({ label: "Below", value: "only the beginning of the delivery. Your bot can read you the rest." });
    }
  });
  it("shows all of a short one, and all of every one that is paid", async () => {
    for (const [kind, text] of [["changes", "One.\nTwo."], ["turn_down", "One.\nTwo."], ...LONG.map(text => ["pay", text] as const)] as const) {
      const { quote } = await quoted(kind, text);
      expect(quote.text).toBe(text);
      expect(quote.lines.map(({ label }) => label)).not.toContain("Below");
    }
  });
});

describe("a request about a delivery that can be read only now and then", () => {
  const text = "Smoke, Ash.", hash = createHash("sha256").update(text).digest("hex");
  /** `reads`: what each read of the text brings, one after the other. */
  function asked(kind: "pay" | "changes" | "turn_down", reads: (() => Promise<unknown>)[]) {
    const { desk: d, see } = desk(async (_desk, method) => method === "jobs.get" ? { job: job("delivered", END) } : method === "jobs.delivery" ? reads.shift()!()
      : method === "jobs.reviewRecord" ? { quote: { id: "terms-1", canPay: true, actions: ["reject", "change"], deliveryHash: hash, reviewEndsAt: END, submissionCount: 1, claim: "c", claimGeneration: "1",
        fee: { lamports: "5000" }, rejectionTotal: { lamports: "5000" } } } : method === "overview" ? { agents: [] } : { jobs: [] });
    see(job("delivered", END));
    const handler = reviewAsk(kind, () => d), ask = d.openReview(d.order("order-1"), kind, "This is no list of names.") as never;
    let sent = 0;
    return { quote: () => handler.quote(d.ctx, ask) as Promise<Quote>, sent: () => sent,
      yes: (quote: Quote) => handler.approve(d.ctx, ask, quote, async () => { sent += 1; return { job: job(kind === "pay" ? "paid" : kind === "changes" ? "changes_requested" : "in_review") } as never; }) };
  }
  const there = async () => ({ result: { verified: true, text, files: [], hash, textTruncated: false } }), away = async () => { throw new Error("not there"); };

  it("that refuses it goes through with one yes, whatever its text does meanwhile", async () => {
    for (const kind of ["changes", "turn_down"] as const) for (const reads of [[there, away], [away, there]]) {
      const { quote, yes, sent } = asked(kind, reads);
      expect(await yes(await quote())).toMatchObject({ state: "done" });
      expect(sent()).toBe(1);
    }
  });
  it("that pays it is only for the text that was shown", async () => {
    const { quote, yes, sent } = asked("pay", [there, away]);
    await expect(yes(await quote())).rejects.toMatchObject({ error: "changed" });
    expect(sent()).toBe(0);
  });
  it("that refuses it waits a moment only for a text that does not come", async () => {
    vi.useFakeTimers();
    try {
      const asking = asked("turn_down", [() => new Promise(() => {})]).quote();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await asking).toMatchObject({ text: "", warning: "The text of this delivery could not be read just now." });
    } finally { vi.useRealTimers(); }
  });
});
