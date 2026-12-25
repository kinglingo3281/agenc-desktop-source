/** The first page of a wallet that is there, the key that stops everything, and the pages that are needed rarely. */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BotFailure, type BotStatus, type LimitsInput, type LimitsView } from "../contract.js";
import { COMMAND } from "../words.js";
import { makeBackup } from "./backup.js";
import { backupNeed, type BackupNote } from "./backups.js";
import { more } from "./more.js";
import { Interrupted, Ui, type Status } from "./pages.js";
import { noteRestore, restoreWaits } from "./restored.js";
import { ownerSecret } from "./secret.js";
import { riskWords } from "./bar.js";
import { start } from "./start.js";
import { Talk } from "./talk.js";
import { askOf, CONFIG, Desk, PASS } from "./testing/desk.js";
import { Seat } from "./testing/person.js";
import type { App } from "./yes.js";

vi.setConfig({ testTimeout: 60_000 });

const NEXT = "a new long phrase 11";
let desk: Desk;
let seat: Seat;
let ui: Ui;
let app: App;
/** What stands in the backup's note, for pages that look at it. */
const home = { path: () => "/nothing/here", config: () => CONFIG } as unknown as App["home"];
const purse: NonNullable<BotStatus["purse"]> = { known: true, sol: "0.10 SOL", usdc: "3.00 USDC", heldSol: "0.00 SOL", heldUsdc: "0.00 USDC" };
const status = (more: Partial<BotStatus> = {}): BotStatus => ({
  version: "0", setup: true, ready: true, offline: false, network: "mainnet", purse, limits: desk.limits, jobs: [], orders: [], services: [],
  asks: [], paid: [], deposits: [], backup: null, screen: true, ...more,
});
/** What the wallet service says about its keys and services. */
const view = { backup: { upToDate: false }, agents: [], main: { address: CONFIG.owner } };

function sit(columns = 70, rows = 24): void {
  seat = new Seat(columns, rows);
  ui = new Ui(seat.port, (): Status => app.status);
  app = { ui, now: Date.now, log: vi.fn(), talk: new Talk(desk.client, 1_500), config: CONFIG, home, replace: null as never,
    status: { wallet: "saved", risk: null, canStop: true } };
}
beforeEach(() => {
  desk = new Desk();
  desk.other = (method) => {
    if (method === "status") return status();
    if (method === "owner.read") return view;
    throw new Error(method);
  };
  sit();
});
afterEach(() => ui.close());
const left = (pages: Promise<unknown>) => pages.catch((error: unknown) => { if (!(error instanceof Interrupted)) throw error; });

describe("the first page", () => {
  it.each([[84, 24], [70, 24], [60, 18]])("says what waits, that a backup is missing, and what is at risk, in %i x %i", async (columns, rows) => {
    ui.close();
    sit(columns, rows);
    desk.asks = [askOf("1"), askOf("2")];
    const pages = start(app);
    await seat.see("2 things wait for you.");
    expect(seat.prose).toContain("No backup yet. If this computer is deleted, the money is gone.");
    expect(seat.prose).toContain("At risk now: nothing. Limits off.");
    expect(seat.prose).toContain("S stops everything");
    expect(seat.glass.picked()).toBe("> 1  Decide: 2 waiting");
    expect(seat.prose).not.toContain("too small");
    await seat.choose("q");
    await pages;
  });

  it("counts an order that still waits for its yes as a request, and as under way once it was sent", async () => {
    const order = (id: string, state: string) => ({ order: id, title: `Order ${id}`, state, price: "1.00 USDC", until: null });
    desk.asks = [askOf("1", { kind: "post" }), askOf("2")];
    // The second one was delivered, and its payment waits.
    desk.status = () => status({ orders: [order("1", "waits for a yes"), order("2", "delivered, a decision is missing")] });
    const pages = start(app);
    await seat.see("2 things wait for you. 1 order is under way.");
    desk.asks = [askOf("1", { kind: "post", state: "done" }), askOf("2")];
    await seat.see("1 thing waits for you. 2 orders are under way.", 10_000);
    await seat.choose("q");
    await pages;
  });

  it("says by itself that something waits, also when it came while the page stood there", async () => {
    const pages = start(app);
    await seat.see("Nothing waits for you.");
    desk.asks = [askOf("1")];
    await seat.see("1 thing waits for you.", 10_000);
    expect(seat.prose).toContain("1 Decide: 1 waiting");
    // What was marked stays marked.
    expect(seat.glass.picked()).toBe("> 4  Backup: none yet");
    await seat.choose("q");
    await pages;
  });

  describe("with a folder of its own", () => {
    let folder: string;
    let own: App["home"];
    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), "agenc-start-"));
      own = { path: (...parts: string[]) => join(folder, ...parts), config: () => CONFIG } as unknown as App["home"];
    });
    afterEach(() => rmSync(folder, { recursive: true, force: true }));

    it.each([["after your backup", true], ["before this computer was replaced", false]])("says that orders from %s are looked for, then how many were found, and nothing once they are over", async (from, restored) => {
      // The owner has said long ago that the old computer is gone.
      if (restored) noteRestore(own, Date.now(), 1);
      let restoredOrders: object = { state: "looking", found: 0 };
      let orders: BotStatus["orders"] = [];
      const placed = (count: number) => Array.from({ length: count }, (_, at) => ({ order: `${at}`, title: `Order ${at}`, state: "open", price: "1.00 USDC", until: null }));
      const { other } = desk;
      desk.status = () => status({ orders });
      desk.other = (method, params) => method !== "owner.read" ? other(method, params) : params.method === "business.status" ? null : { ...view, restoredOrders };
      const pages = start({ ...app, home: own });
      await seat.see(`AgenC still looks for orders from ${from}.`);
      expect(seat.prose).not.toContain("No order");
      [restoredOrders, orders] = [{ state: "done", found: 1 }, placed(1)];
      await seat.see(`1 order is under way. 1 order from ${from} was found.`, 10_000);
      [restoredOrders, orders] = [{ state: "done", found: 2 }, placed(3)];
      await seat.see(`3 orders are under way. 2 orders from ${from} were found.`, 10_000);
      orders = [];
      await vi.waitFor(() => expect(seat.prose).not.toContain(from), { timeout: 10_000 });
      await seat.choose("q");
      await pages;
    });

    it.each([[84, 24], [60, 18], [46, 30]])("has room for everything a replaced computer has to say, in %i x %i", async (columns, rows) => {
      ui.close();
      sit(columns, rows);
      const note = "The records on this computer were older than the marketplace, so the limits were switched off. Look at the orders and jobs, then set the limits again.";
      desk.limits = { state: "off", limits: null, endedBy: null, left: null, note };
      desk.asks = [askOf("1"), askOf("2")];
      desk.status = () => status({ orders: ["1", "2"].map((order) => ({ order, title: `Order ${order}`, state: "delivered", price: "1.00 USDC", until: null })),
        jobs: [{ job: "job-1", title: "Three ropes", state: "in work", deliverBy: null, pay: "1.90 USDC" }] });
      const { other } = desk;
      desk.other = (method, params) => method !== "owner.read" ? other(method, params) : params.method === "business.status" ? null : { ...view, restoredOrders: { state: "looking", found: 0 } };
      const pages = start({ ...app, home: own });
      await seat.see("Your bot in AgenC Market");
      let read = "";
      const parts = Number(/\(1\/(\d+)\)/.exec(seat.text)?.[1] ?? 1);
      for (let part = 1; part <= parts; part += 1) {
        if (part > 1) {
          await new Promise((resolve) => setTimeout(resolve, 450));
          seat.send(" ");
          await seat.see(`(${part}/${parts})`);
        }
        read += ` ${seat.prose}`;
        // Every way on stands under every part.
        for (const label of ["1 Decide: 2 waiting", "2 Limits: off", "3 Money", "4 Backup: none yet", "5 More", "Q Close"]) expect(seat.prose).toContain(label);
      }
      for (const words of ["No backup yet.", note, "2 things wait for you.", "Your bot works on 1 job.", "2 orders are under way.", "AgenC still looks for orders from before this computer was replaced."]) expect(read).toContain(words);
      await seat.choose("q");
      await pages;
    });

    it("asks no more about the old computer once the bot's own request has settled it", async () => {
      noteRestore(own, Date.now(), 1);
      let requiresConsent = true;
      const { other } = desk;
      desk.other = (method, params) => method === "owner.read" && params.method === "business.status" ? { restoredAt: 1, requiresConsent, obligations: [] } : other(method, params);
      const pages = start({ ...app, home: own });
      await seat.see("Your bot takes no job here until you say that the old computer is gone.");
      requiresConsent = false;
      await vi.waitFor(() => expect(seat.prose).not.toContain("came from a backup"), { timeout: 10_000 });
      expect(restoreWaits(own)).toBe(false);
      await seat.choose("q");
      await pages;
    });
  });

  it("turns everything off with one key, without a question and without a passphrase", async () => {
    desk.limits = { state: "on", endedBy: null, limits: { id: "l", setAt: 1, until: Date.now() + 9e6, networkLamports: "1", work: { kinds: ["text"], jobs: 3, perJobCents: 100, totalCents: 200, minPayCents: 50 }, buy: null },
      left: { ms: 9e6, networkLamports: "1", jobs: 2, riskCents: 170, orders: 0, spendCents: 0 } } as LimitsView;
    const pages = start(app);
    await seat.see("Limits: on");
    expect(seat.prose).toContain("At risk now 0.30 USDC of 2.00 USDC");
    await seat.choose("s");
    await seat.see("Everything is off");
    expect(desk.log).toEqual(["off"]);
    expect(desk.secrets.size).toBe(0);
    await seat.choose(" ");
    await seat.see("Limits: off");
    await seat.choose("q");
    await pages;
  });

  it("says first why the wallet service does not open, and nothing of it once it does", async () => {
    const words = "The key file of the bot's wallet is damaged. Restore the backup.";
    let opens = false;
    desk.status = () => opens ? status() : status({ ready: false, purse: null, limits: null });
    desk.before = (method) => { if (!opens && (method === "owner.state" || method === "owner.read")) throw new BotFailure("failed", words); };
    const pages = start(app);
    await seat.see(`Your bot in AgenC Market ${words} No backup yet.`);
    opens = true;
    await seat.see("Limits: off", 10_000);
    expect(seat.prose).not.toContain("damaged");
    await seat.choose("q");
    await pages;
  });

  it("does not say that the limits are off while the wallet service has still to start", async () => {
    desk.limits = { state: "on", endedBy: null, limits: { id: "l", setAt: 1, until: Date.now() + 9e6, networkLamports: "1", work: { kinds: ["text"], jobs: 3, perJobCents: 100, totalCents: 200, minPayCents: 50 }, buy: null },
      left: { ms: 9e6, networkLamports: "1", jobs: 2, riskCents: 170, orders: 0, spendCents: 0 } } as LimitsView;
    let ready = false;
    desk.status = () => ready ? status() : status({ ready, purse: null, limits: null });
    desk.before = (method) => { if (!ready && (method === "owner.state" || method === "owner.read")) throw new BotFailure("starting", "AgenC is starting. Try again in a few seconds.", "later"); };
    const pages = start(app);
    await seat.see("AgenC is starting. Try again in a few seconds.");
    expect(seat.prose).toContain("Nothing waits for you.");
    expect(seat.prose).toMatch(/2 Limits 3 Money/);
    expect(seat.prose).not.toMatch(/limits(:| are)? off/i);
    ready = true;
    await seat.see("Limits: on", 10_000);
    expect(seat.prose).toContain("At risk now 0.30 USDC of 2.00 USDC");
    await seat.choose("q");
    await pages;
  });

  it("offers four kinds of work, and none that needs a login somewhere else", async () => {
    const pages = start(app);
    await seat.see("Limits: off");
    await seat.choose("2");
    await seat.see("You could allow this:");
    await seat.choose("1");
    await seat.see("Kinds: 2 of 4");
    await seat.choose("5");
    await seat.see("[x] answers in words");
    expect(seat.prose).toMatch(/1 \[x\] answers in words 2 \[ \] answers with files 3 \[ \] contests, where only one is paid 4 \[x\] orders for its own services > B Back/);
    expect(seat.prose).not.toMatch(/pull request/i);
    await seat.choose("2");
    await seat.see("[x] answers with files");
    await seat.choose("b");
    await seat.see("Kinds: 3 of 4");
    await seat.choose("b");
    await seat.see("Kinds: answers in words, answers with files, orders for its own services");
    await seat.choose("b");
    await seat.see("Limits: off");
    await seat.choose("q");
    await pages;
  });

  it("shows new limits in the bar in the same moment as the word Saved, and none of them once they are off", async () => {
    /** Every page as it was drawn, from its first letter on. */
    const drawn: string[] = [];
    const { write } = seat.port;
    Object.assign(seat.port, { write: (text: string) => { write(text); if (drawn.at(-1) !== seat.prose) drawn.push(seat.prose); } });
    const pages = start(app);
    await seat.see("Your bot in AgenC Market");
    await seat.choose("2");
    await seat.see("Your bot may do nothing alone. You could allow this:");
    expect(seat.prose).toContain("At risk now: nothing. Limits off.");
    await seat.choose("a");
    await seat.see("Let your bot do this alone");
    await seat.enter(PASS);
    await seat.see("Saved. The S key stops everything at any time.");
    await seat.choose("o");
    await seat.see("Everything is off. Your bot starts nothing new.");
    const after = (words: string) => drawn.filter((page) => page.includes(words));
    expect(after("Saved. The S key").length).toBeGreaterThan(0);
    for (const page of after("Saved. The S key")) expect(page).toContain("At risk now 0.00 USDC of 2.00 USDC");
    for (const page of after("Everything is off.")) expect(page).toContain("At risk now: nothing. Limits off.");
    await seat.choose("b");
    await seat.see("Limits: off");
    await seat.choose("q");
    await pages;
  });

  it.each([["time", "Their time is over."], ["jobs", "All their jobs were taken."]] as const)("says that limits have ended by %s, and starts from the same figures for as long again", async (endedBy, words) => {
    const setAt = Date.now() - 5 * 3_600_000;
    const work = { kinds: ["text"] as const, jobs: 7, perJobCents: 150, totalCents: 450, minPayCents: 80 };
    desk.limits = { state: "ended", endedBy, limits: { id: "l", setAt, until: setAt + 3 * 3_600_000, networkLamports: "30000000", work: { ...work, kinds: [...work.kinds] }, buy: null }, left: null };
    const pages = start(app);
    await seat.see("Limits: off");
    await seat.choose("2");
    await seat.see(`Your limits have ended. ${words} Your bot may do nothing alone. You could allow the same once more:`);
    // The figures hold for what the bot does with AgenC. More than that can be lost, and the page says how much.
    expect(seat.prose).toContain("These limits put at most 4.50 USDC and 0.03 SOL at risk. What the bot's wallet holds is the most your bot can ever lose.");
    expect(seat.prose).toContain("up to 7 jobs that pay 0.80 USDC or more.");
    await seat.choose("a");
    await seat.see("Let your bot do this alone");
    expect(seat.prose).toContain("These limits put at most 4.50 USDC and 0.03 SOL at risk.");
    await seat.enter(PASS);
    await seat.see("Saved. The S key stops everything at any time.");
    const set = JSON.parse(desk.log.find((line) => line.startsWith("limits "))!.slice(7)) as { until: number };
    expect(set).toMatchObject({ networkLamports: "30000000", work });
    expect(Math.abs(set.until - Date.now() - 3 * 3_600_000)).toBeLessThan(60_000);
    await seat.choose("b");
    await seat.see("Limits: on");
    await seat.choose("q");
    await pages;
  });

  it.each([["are saved", true, "Saved. The S key stops everything at any time. Your bot may do this alone:"], ["are not", false, "AgenC did not answer. Nothing was changed. Your bot may do nothing alone. You could allow this:"]] as const)("looks up what holds when the answer to new limits was lost, and they %s", async (_name, arrived, words) => {
    const pages = start(app);
    await seat.see("Limits: off");
    await seat.choose("2");
    await seat.see("Your bot may do nothing alone.");
    await seat.choose("a");
    await seat.see("Let your bot do this alone");
    desk.before = (method, params) => {
      if (method !== "limits.set") return;
      // The wallet service has its fields in another order.
      const { until, networkLamports, ...rest } = params.limits as LimitsInput;
      if (arrived) desk.limits = { state: "on", endedBy: null, limits: { id: "l", setAt: 1, ...rest, networkLamports, until }, left: { ms: 9e6, networkLamports, jobs: 3, riskCents: 200, orders: 0, spendCents: 0 } };
      throw new BotFailure("unknown_outcome", "AgenC did not answer in time.", "later");
    };
    await seat.enter(PASS);
    await seat.see(words, 10_000);
    await seat.choose("b");
    await seat.see(arrived ? "Limits: on" : "Limits: off");
    await seat.choose("q");
    await pages;
  });

  it("says why the wallet switched the limits off by itself, until the owner sets new ones", async () => {
    const note = "The records on this computer were older than the marketplace, so the limits were switched off.";
    desk.limits = { state: "off", limits: null, endedBy: null, left: null, note };
    const pages = start(app);
    await seat.see(note);
    expect(seat.prose).toContain("Limits: off");
    await seat.choose("2");
    await seat.see(`${note} Your bot may do nothing alone. You could allow this:`);
    await seat.choose("a");
    await seat.see("Let your bot do this alone");
    await seat.enter(PASS);
    await seat.see("Saved. The S key stops everything at any time.");
    expect(seat.prose).not.toContain("older than the marketplace");
    await seat.choose("b");
    await seat.see("Limits: on");
    expect(seat.prose).not.toContain("older than the marketplace");
    await seat.choose("q");
    await pages;
  });

  it("says that it is not off when nobody answers, and how to stop all of it", async () => {
    const pages = start(app);
    await seat.see("Your bot in AgenC Market");
    desk.before = (method) => { if (method === "limits.off") throw new BotFailure("starting", "AgenC is starting. Try again in a few seconds.", "later"); };
    await seat.choose("s");
    await seat.see("It could not be turned off", 10_000);
    expect(seat.prose).toContain(`${COMMAND} stop`);
    seat.hangUp();
    await left(pages);
  });

  it("goes back to its page after something went wrong, and says what", async () => {
    let broken = true;
    desk.before = (method) => { if (method === "asks.list" && broken) throw new BotFailure("failed", "The list of requests is damaged.", "never"); };
    const pages = start(app);
    await seat.see("That did not work");
    expect(seat.prose).toContain("The list of requests is damaged.");
    broken = false;
    await seat.choose("1");
    await seat.see("Nothing waits for you.");
    await seat.choose("q");
    await pages;
  });

  it("names no address on any page before the passphrase", async () => {
    const pages = start(app);
    await seat.see("Your bot in AgenC Market");
    for (const [key, words] of [["4", "A backup is a file"], ["b", "Nothing waits"], ["5", "These are needed rarely"], ["b", "Nothing waits"], ["2", "What your bot may do alone"], ["b", "Nothing waits"]] as const) {
      await seat.choose(key);
      await seat.see(words);
    }
    expect(seat.raw).not.toContain(CONFIG.owner);
    expect(seat.raw).not.toContain(CONFIG.bot);
    await seat.choose("q");
    await pages;
  });
});

describe("what is at risk", () => {
  it("counts what is out of the limits, or what is held when there are none", () => {
    const off: LimitsView = { state: "off", limits: null, endedBy: null, left: null };
    expect(riskWords(off, null)).toBe("Limits are off.");
    expect(riskWords(off, { ...purse, heldUsdc: "1.50 USDC", heldSol: "0.01 SOL" })).toBe("At risk now: 1.50 USDC and 0.01 SOL. Limits off.");
  });
});

describe("a backup", () => {
  const note: BackupNote = { v: 1, owner: CONFIG.owner, file: "x", mark: "KQRT", madeAt: 1, sha256: "", services: ["offer_1"], confirmedAt: 2 };
  const seen = (upToDate: boolean, offers: string[]) => ({ backup: { upToDate }, agents: [{ earn: { offers: offers.map((id) => ({ id })) } }] }) as never;
  it("is older than a new service or a new wallet, and good only on another device", () => {
    expect(backupNeed(null, seen(true, []))).toBe("none");
    expect(backupNeed(note, seen(true, ["offer_1"]))).toBe("good");
    expect(backupNeed({ ...note, confirmedAt: null }, seen(true, ["offer_1"]))).toBe("unconfirmed");
    expect(backupNeed(note, seen(true, ["offer_1", "offer_2"]))).toBe("older");
    expect(backupNeed(note, seen(false, ["offer_1"]))).toBe("older");
  });
});

describe("a backup while AgenC does not answer", () => {
  let away: boolean;
  let asked: number;
  let pages: Promise<unknown>;
  beforeEach(async () => {
    [away, asked] = [true, 0];
    const talk = new Talk(async () => {
      asked += 1;
      if (away) throw new BotFailure("failed", "AgenC cannot start now. The disk is full.", "later");
      return desk.client();
    }, 1_500);
    pages = makeBackup({ ...app, talk });
    pages.catch(() => undefined);
    await seat.see("Write this code on paper now.");
    await seat.choose("1");
    await seat.see("AgenC cannot start now. The disk is full.");
  });

  it("says so, waits for the person, and goes on once it answers", async () => {
    const before = asked;
    await new Promise((resolve) => setTimeout(resolve, 500));
    // It used to ask itself again without an end, and no key and no closed window came through.
    expect(asked).toBe(before);
    away = false;
    await seat.choose("a");
    await seat.see("Type your passphrase to make the backup.");
    expect(seat.prose).not.toContain("The disk is full.");
    seat.hangUp();
    await expect(pages).rejects.toMatchObject({ reason: "gone" });
  });

  it("goes back when the person wants to, and ends with its window", async () => {
    await seat.choose("b");
    await expect(pages).resolves.toBeNull();
    pages = makeBackup({ ...app, talk: new Talk(async () => { throw new BotFailure("failed", "AgenC was removed from this computer."); }, 1_500) });
    pages.catch(() => undefined);
    await seat.see("Write this code on paper now.");
    await seat.choose("1");
    await seat.see("AgenC was removed from this computer.");
    seat.hangUp();
    await expect(pages).rejects.toMatchObject({ reason: "gone" });
  });
});

describe("a new passphrase", () => {
  /** The wallet has one lock. `lose`: the answer to the change gets lost, after it was made or before. */
  function lock(lose: "after" | "before" | null = null): { now: () => Promise<string>; changes: () => number } {
    let opens = desk.secret();
    let changes = 0;
    const before = desk.other;
    desk.check = async (secret: unknown) => {
      desk.secrets.add(String(secret));
      if (secret !== await opens) throw new BotFailure("bad_input", "No.", "now", { passphrase: true });
    };
    desk.other = async (method, params) => {
      if (method === "owner.change") {
        await desk.check(params.secret);
        if (lose !== "before") {
          opens = Promise.resolve(String(params.next));
          changes += 1;
        }
        if (lose !== null) throw new BotFailure("starting", "The connection ended.", "later");
        return {};
      }
      if (method === "owner.run") {
        await desk.check(params.secret);
        return view;
      }
      return before(method, params);
    };
    return { now: () => opens, changes: () => changes };
  }
  /** Up to the last question. The promise ends with the pages. */
  const change = async (): Promise<unknown> => {
    const pages = more(app);
    await seat.see("These are needed rarely");
    await seat.choose("1");
    await seat.see("Your passphrase, first time");
    await seat.enter(NEXT);
    await seat.see("Your passphrase, second time");
    await seat.enter(NEXT);
    await seat.see("Your passphrase until now");
    return pages;
  };
  const secretOf = async (phrase: string) => (await ownerSecret(Buffer.from(phrase), CONFIG.ownerSalt)).toString("base64");

  it("counts only after the old one was typed, and was tried out before the page says so", async () => {
    const wallet = lock();
    const pages = change();
    await seat.see("Your passphrase until now");
    await seat.enter("not the old one");
    await seat.see("That is not your passphrase.");
    expect(wallet.changes()).toBe(0);
    await seat.enter(PASS);
    await seat.see("Your new passphrase counts");
    expect(await wallet.now()).toBe(await secretOf(NEXT));
    seat.hangUp();
    await left(pages);
  });
  it.each([["after", "Your new passphrase counts", NEXT], ["before", "The passphrase was not changed", PASS]] as const)(
    "is told right when the answer was lost %s the change", async (lose, words, phrase) => {
      const wallet = lock(lose);
      const pages = change();
      await seat.see("Your passphrase until now");
      await seat.enter(PASS);
      await seat.see(words, 15_000);
      expect(await wallet.now()).toBe(await secretOf(phrase));
      seat.hangUp();
      await left(pages);
    });
});

describe("an own Solana connection", () => {
  it("is entered from the clipboard, checked under the passphrase, and shown by its host only", async () => {
    let now = { own: false, host: "api.example.test" };
    const before = desk.other;
    desk.other = async (method, params) => {
      if (method === "connection.get") return now;
      if (method === "connection.set") {
        await desk.check(params.secret);
        if (String(params.url).includes("bad")) throw new BotFailure("bad_input", "That address did not answer.", "now");
        now = params.url === null ? { own: false, host: "api.example.test" } : { own: true, host: new URL(String(params.url)).host };
        return now;
      }
      return before(method, params);
    };
    const pages = more(app);
    await seat.see("These are needed rarely");
    await seat.choose("2");
    await seat.see("It is free and shared by many people.");
    expect(seat.prose).toContain("If it does not answer, the bot goes on through Solana's public connection until it does.");
    // What is no address needs no passphrase to say so.
    await seat.choose("1");
    await seat.see("Paste a Helius key");
    await seat.enter("ftp://mine.example.test");
    await seat.see("Paste a Helius key or an address that starts with https://.");
    for (const [url, words] of [["https://bad.example.test/?api-key=SECRETKEY", "That address did not answer."], ["https://mine.example.test/?api-key=SECRETKEY", "In use now: mine.example.test"]] as const) {
      await seat.choose("1");
      await seat.see("Paste a Helius key");
      seat.send(`\x1b[200~${url}\x1b[201~\r`);
      await seat.see("Change the Solana connection");
      expect(seat.prose).toContain(`AgenC checks the connection to ${new URL(url).host} first, then uses it for everything.`);
      expect(seat.text).not.toContain("SECRETKEY");
      await seat.enter(PASS);
      await seat.see(words);
    }
    await seat.choose(" ");
    await seat.see("These are needed rarely");
    await seat.choose("b");
    await pages;
  });
});
