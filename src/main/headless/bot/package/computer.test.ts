import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AGENC_CONNECTION_URL, SOLANA_PUBLIC_URL } from "../../../market/marketConnection.js";
import { takeLock } from "../background/lock.js";
import { serveChannel, type ChannelServer } from "../channel/server.js";
import { answerAsDisplay } from "../owner/testing/display.mjs";
import { thisComputer as windowSystem } from "../owner/windows.js";
import { botPaths, prepareFolders } from "../paths.js";
import { BWRAP } from "../work/room.js";
import { checkComputer, checkLines, MARKET_SITES, wrap, type Computer } from "./computer.js";
import { placesIn } from "./places.js";

let root: string, computer: Computer;
let silent: string[], skew: number, solana: { status: number; body: string };
const open: { close(): unknown }[] = [];
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-check-test-")));
  mkdirSync(join(root, "home"), { mode: 0o700 });
  standIn('case " $* " in *" --unshare-all "*" --bind "*"/out /job/out "*" /usr/bin/true ") ;; *) exit 9 ;; esac\nwhile [ "$1" != "--" ]; do shift; done; shift; exec "$@"');
  silent = [];
  skew = 0;
  solana = { status: 200, body: '{"jsonrpc":"2.0","id":1,"result":{"context":{"slot":1},"value":{"blockhash":"x","lastValidBlockHeight":2}}}' };
  const now = Date.parse("2026-12-22T10:00:00Z");
  computer = {
    places: placesIn(join(root, "home"), undefined), nodeVersion: "24.24.0", bwrap: join(root, "bwrap"), workspace: join(root, "workspace"), now: () => now,
    screen: { terminal: () => ({ kind: "xfce4-terminal", file: "" }), displays: async () => [{ display: ":1", size: { width: 1920, height: 1200 }, manager: "Xfwm4", windows: [] }] },
    fetch: (async (url: string | URL, options?: RequestInit) => {
      if (silent.includes(new URL(url).hostname)) throw new TypeError("fetch failed");
      // A stored answer to a plain read carries the time it was made at.
      if (options?.method !== "POST") return new Response("{}", { status: 404, headers: { date: new Date(now - 3_600_000).toUTCString() } });
      return new Response(solana.body, { status: solana.status, headers: { date: new Date(now - skew).toUTCString() } });
    }) as typeof fetch,
  };
});
afterEach(async () => {
  for (const thing of open.splice(0)) await thing.close();
  rmSync(root, { recursive: true, force: true });
});

const standIn = (text: string) => writeFileSync(join(root, "bwrap"), "#!/bin/sh\n" + text + "\n", { mode: 0o755 });
const lines = async (changes: Partial<Computer> = {}) => checkLines("0.1.39", await checkComputer({ ...computer, ...changes }));

it("fits on a phone when everything works", async () => {
  const shown = await lines();
  expect(shown.map(line => line.replace(/\d+ GB/, "118 GB"))).toEqual([
    "AgenC Market 0.1.39 on this computer", "",
    "  ok  Node.js 24.24.0",
    "  ok  Closed room for programs (bubblewrap)",
    "  ok  Private folder for the wallet (no keyring needed)",
    "  ok  Local sockets",
    `  ok  Data in ${computer.places.state}`,
    "  ok  Disk, 118 GB free",
    "  ok  AgenC Market answers",
    "  ok  Solana answers",
    "  ok  Clock", "",
    "Everything AgenC needs works.",
  ]);
  // Only the folder is longer here than on a bot's computer.
  expect(shown.map(line => line.replace(join(root, "home"), "/home/box")).filter(line => line.length > 70)).toEqual([]);
});

it("leaves nothing behind", async () => {
  await lines();
  expect(existsSync(join(root, "home/.agenc-market"))).toBe(false);
  expect(existsSync(join(root, "home/.local"))).toBe(false);
});

/** A wallet as the setup leaves it. `kept`: AgenC keeps its passphrase, so the person decides in the chat. */
function wallet(kept: boolean): void {
  const paths = botPaths(computer.places.state);
  prepareFolders(paths);
  writeFileSync(paths.config, "{}");
  if (kept) writeFileSync(paths.ownerKey, "invented", { mode: 0o600 });
}

it("asks for no display and no terminal program where the person decides in the chat", async () => {
  const asked: string[] = [];
  const screen: Computer["screen"] = { terminal: () => { asked.push("terminal"); return null; }, displays: async () => { asked.push("displays"); return []; } };
  for (const make of [() => {}, () => wallet(true)]) {
    make();
    const findings = await checkComputer({ ...computer, screen });
    expect(findings.map(finding => finding.id)).not.toContain("screen");
    expect(checkLines("0.1.39", findings).at(-1)).toBe("Everything AgenC needs works.");
  }
  expect(asked).toEqual([]);
});

describe("the owner's screen, for a wallet with a passphrase of its owner", () => {
  beforeEach(() => wallet(false));
  /** Displays as sockets of this test, looked at by the owner's screen's own code. */
  const displays = async (...all: Parameters<typeof answerAsDisplay>[1][]) => {
    const folder = join(root, "x");
    mkdirSync(folder);
    await Promise.all(all.map((setting, index) => new Promise<void>(resolve => {
      const server: Server = createServer(socket => answerAsDisplay(socket, setting)).listen(join(folder, `X${index + 1}`), resolve);
      open.push(server);
    })));
    return { displays: windowSystem(folder).displays, terminal: () => ({ kind: "xterm" as const, file: "" }) };
  };
  const facts = async (screen: Computer["screen"]) => (await checkComputer({ ...computer, screen })).find(finding => finding.id === "screen")!.facts;

  it("with one display", async () => {
    const screen = await displays({ size: [1280, 800] });
    expect(await lines({ screen })).toContain("  ok  AgenC screen (xterm, 1 display 1280x800)");
    expect(await facts(screen)).toEqual({ terminal: "xterm", displays: [{ display: ":1", size: "1280x800", manager: "Xfwm4" }] });
  });
  it("with two displays, of which the person sees one", async () => {
    const screen = await displays({ size: [1920, 1200], manager: null }, { size: [1280, 800], manager: null });
    const shown = await lines({ screen });
    expect(shown).toContain("  ok  AgenC screen (xterm, 2 displays)");
    expect(flat(shown)).toContain(":1 1920x1200, :2 1280x800. AgenC asks which one the person sees. No window manager answers, so a window may not take keys.");
    expect((await facts(screen))!.displays).toHaveLength(2);
  });
  it("without a display, and without a terminal program", async () => {
    const none = await displays();
    expect(flat(await lines({ screen: none }))).toContain("NO AgenC screen: no display answers The setup and every yes about money happen in a window on this computer. " +
      `Open Computer in the Grok app, take control, open a terminal there and type: ${computer.places.command} owner`);
    expect(flat(await lines({ screen: { ...none, terminal: () => null } }))).toContain("NO AgenC screen: there is no terminal program");
  });
});

describe("AgenC itself", () => {
  const paths = () => botPaths(computer.places.state);
  const said = async () => { const [first] = await checkComputer(computer); return first!; };
  beforeEach(() => {
    prepareFolders(paths());
    writeFileSync(paths().config, "{}");
  });
  const log = (...rows: string[]) => appendFileSync(paths().log, rows.join("\n") + "\n");

  it("is stopped after a sleep, and that is fine", async () => {
    expect(await said()).toMatchObject({ id: "program", works: true, line: "AgenC is stopped. It starts with the next question", facts: { state: "stopped", since: null } });
    log("2026-12-22T09:00:00.000Z running, version 0.1.39, process 7", "2026-12-22T09:20:00.000Z a connection to the wallet service ended");
    expect(await said()).toMatchObject({ works: true, facts: { state: "stopped", since: "2026-12-22T09:00:00.000Z", trouble: null } });
  });
  it("says why it did not start, without a path or an address", async () => {
    const address = "cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
    log("2026-12-22T09:00:00.000Z running, version 0.1.39, process 7", "2026-12-22T09:00:09.000Z stopped", `AgenC stopped: ${paths().events} of ${address} is damaged.`);
    const finding = await said();
    expect(finding).toMatchObject({ works: false, line: "AgenC did not start the last time", help: ["events.jsonl of (address left out) is damaged.", expect.any(String)], facts: { state: "failed" } });
    expect(JSON.stringify(finding)).not.toContain(root);
  });
  it("runs, or runs without its wallet, or does not answer", async () => {
    const release = takeLock(paths().lock)!;
    open.push({ close: release });
    let ready = true;
    const channel: ChannelServer = await serveChannel(paths(), async () => ({ version: "0.1.39", setup: true, ready }));
    log("2026-12-22T09:00:00.000Z running, version 0.1.39, process 7");
    expect(await said()).toMatchObject({ works: true, line: "AgenC runs since Dec 22, 09:00 UTC", facts: { state: "running", version: "0.1.39" } });
    ready = false;
    log("2026-12-22T09:00:30.000Z wallet service: This wallet service does not fit this version of AgenC (owner-guard-v1).");
    expect(await said()).toMatchObject({ works: false, line: "AgenC runs, but its wallet is not open", help: ["This wallet service does not fit this version of AgenC (owner-guard-v1)."] });
    await channel.close();
    expect(await said()).toMatchObject({ works: false, line: "AgenC runs, but it does not answer", facts: { state: "silent" } });
  });
  it("is not spoken of before the setup", async () => {
    rmSync(paths().config);
    expect((await checkComputer(computer)).map(finding => finding.id)).not.toContain("program");
  });
});

it("says where the data lies and whether the lasting folder can be written", async () => {
  const facts = async () => (await checkComputer(computer)).find(finding => finding.id === "data")!.facts;
  expect(await facts()).toEqual({ folder: computer.places.state, exists: false, workspace: { folder: join(root, "workspace"), exists: false, writable: false, sameDisk: null } });
  mkdirSync(join(root, "workspace"));
  expect(flat(await lines())).toContain(`ok Data in ${computer.places.state} ${join(root, "workspace")} can be written, on the same disk as the home folder.`);
  chmodSync(join(root, "workspace"), 0o500);
  expect(flat(await lines())).toContain(`${join(root, "workspace")} cannot be written.`);
  expect(await facts()).toMatchObject({ workspace: { exists: true, writable: false, sameDisk: true } });
});

it("says what an old Node.js means and what to do", async () => {
  const shown = await lines({ nodeVersion: "24.9.0" });
  expect(shown).toContain("  NO  Node.js 24.9.0 is too old");
  expect(shown.join(" ").replace(/\s+/g, " ")).toContain("AgenC needs Node.js 24.24 or newer. Install it, then run the AgenC installer again.");
  expect(shown.at(-1)).toBe("One thing does not work. See above.");
  expect(await lines({ nodeVersion: "25.1.0" })).toContain("  ok  Node.js 25.1.0");
});

it("refuses a Node.js that lacks an important security repair", async () => {
  for (const nodeVersion of ["26.0.0", "26.12.1", "26.15.0"]) {
    const shown = await lines({ nodeVersion });
    expect(shown).toContain(`  NO  Node.js ${nodeVersion} lacks a security repair`);
    expect(shown.join(" ").replace(/\s+/g, " ")).toContain("AgenC needs Node.js 26.15.1 or newer. Install it, then run the AgenC installer again.");
  }
  for (const nodeVersion of ["26.15.1", "26.16.0", "27.0.0"]) expect(await lines({ nodeVersion })).toContain(`  ok  Node.js ${nodeVersion}`);
});

describe("the closed room for programs", () => {
  it("is tried with the arguments a job gets", async () => {
    const genuine = (await lines({ bwrap: BWRAP })).includes("  ok  Closed room for programs (bubblewrap)");
    console.info(`bubblewrap: ${genuine ? "the genuine program ran" : "this computer refuses it, only the stand-in ran"}`);
    expect(await lines()).toContain("  ok  Closed room for programs (bubblewrap)");
  });
  it("says what the bot cannot do without it", async () => {
    standIn('echo "bwrap: No permissions to create a new namespace" >&2; exit 1');
    expect(flat(await lines())).toContain("NO Closed room for programs: bubblewrap does not start Your bot can take jobs, but it cannot run a program for them. This computer does not allow it.");
    rmSync(join(root, "bwrap"));
    expect(flat(await lines())).toContain("NO Closed room for programs: bubblewrap is missing Your bot can take jobs, but it cannot run a program for them. Installing");
  });
});

it("wants the wallet's folder to be private", async () => {
  mkdirSync(computer.places.state, { mode: 0o755 });
  chmodSync(computer.places.state, 0o755);
  const shown = await lines();
  expect(shown).toContain("  NO  Private folder for the wallet: open to others");
  expect(shown.join(" ").replace(/\s+/g, " ")).toContain(`To close it, run: chmod go-rwx ${computer.places.state}`);
  chmodSync(computer.places.state, 0o700);
  expect(await lines()).toContain("  ok  Private folder for the wallet (no keyring needed)");
});

it("tries sockets where AgenC has them", async () => {
  const run = join(computer.places.state, "run");
  mkdirSync(run, { recursive: true, mode: 0o700 });
  expect(await lines()).toContain("  ok  Local sockets");
  expect(readdirSync(run)).toEqual([]);
  // The temporary folder still takes them here.
  chmodSync(run, 0o500);
  const shown = await lines();
  chmodSync(run, 0o700);
  expect(shown).toContain("  NO  Local sockets do not work in the home folder");
  expect(flat(shown)).toContain(`Only browsing works. AgenC needs to write to ${run}, on a disk of this computer and not on a network folder.`);
});

const flat = (shown: string[]) => shown.join(" ").replace(/\s+/g, " ");

it("names the site that does not answer, and says offline only when nothing does", async () => {
  silent = ["attest.agenc.ag"];
  let shown = await lines();
  expect(shown).toContain("  NO  AgenC Market does not answer");
  expect(flat(shown)).toContain("No answer from attest.agenc.ag. Try again in a few minutes. If this computer only allows listed sites, allow it.");
  expect(shown).toContain("  ok  Solana answers");
  expect(shown).toContain("  ok  Clock");
  silent = [...MARKET_SITES, AGENC_CONNECTION_URL, SOLANA_PUBLIC_URL].map(url => new URL(url).hostname);
  shown = await lines();
  expect(flat(shown)).toContain("This computer has no internet connection right now. Check it, then run this again.");
  expect(shown).toContain("  NO  Clock could not be compared");
  expect(shown.length).toBeLessThanOrEqual(24);
});

it("goes on over the connection that steps in, and names the one that a list of allowed sites lacks", async () => {
  const allow = "If this computer only allows listed sites, allow it.";
  silent = ["api.mainnet-beta.solana.com"];
  let shown = await lines();
  expect(shown).toContain("  ok  Solana answers");
  expect(flat(shown)).toContain(`api.mainnet-beta.solana.com gave no usable answer. AgenC needs it only while AgenC's own connection is away. ${allow}`);
  expect(shown.at(-1)).toBe("Everything AgenC needs works.");
  // None of AgenC's servers answers. The computer is online all the same, and the wallet goes on.
  silent = [...MARKET_SITES, AGENC_CONNECTION_URL].map(url => new URL(url).hostname);
  shown = await lines();
  expect(flat(shown)).not.toContain("no internet connection");
  expect(shown).toContain("  ok  Solana answers through api.mainnet-beta.solana.com");
  expect(flat(shown)).toContain(`marketplace.agenc.tech gave no usable answer. Try again in a few minutes. ${allow} AgenC goes on without it until then.`);
  expect(shown).toContain("  ok  Clock");
  // Beside the owner's own connection it is AgenC's.
  wallet(false);
  writeFileSync(botPaths(computer.places.state).connection, JSON.stringify({ url: "https://solana.example.com/?api-key=invented-key" }), { mode: 0o600 });
  silent = ["solana.example.com"];
  shown = await lines();
  expect(shown).toContain("  ok  Solana answers through marketplace.agenc.tech");
  expect(flat(shown)).toContain("Your own connection at solana.example.com gave no usable answer. Change it on the AgenC screen under More. AgenC goes on without it until then.");
  expect(flat(shown)).not.toContain("invented-key");
  for (const line of shown) expect(line.replace(join(root, "home"), "/home/box").length).toBeLessThanOrEqual(70);
});

it("takes a busy Solana connection as an answer and an error as none, and never shows an own address", async () => {
  solana = { status: 429, body: "" };
  expect(await lines()).toContain("  ok  Solana answers, but it is busy right now");
  solana = { status: 200, body: '{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"no"}}' };
  expect(flat(await lines())).toContain("NO Solana does not answer marketplace.agenc.tech gave no usable answer.");
  wallet(false);
  const { connection, ownerKey } = botPaths(computer.places.state);
  writeFileSync(connection, JSON.stringify({ url: "https://solana.example.com/?api-key=invented-key" }), { mode: 0o600 });
  let shown = flat(await lines());
  expect(shown).toContain("Your own connection at solana.example.com gave no usable answer. Change it on the AgenC screen under More.");
  expect(shown).not.toContain("invented-key");
  // It came along with a backup. The chat has no page to change it on.
  writeFileSync(ownerKey, "invented", { mode: 0o600 });
  shown = flat(await lines());
  expect(shown).toContain(`Your own connection at solana.example.com gave no usable answer. To use the one of AgenC, delete ${connection} and run: ${computer.places.command} stop`);
  expect(shown).not.toContain("invented-key");
});

it("compares the clock with an answer made just now, never with a stored one", async () => {
  skew = 5_000;
  expect(await lines()).toContain("  ok  Clock");
  skew = -3 * 3_600_000;
  const shown = await lines();
  expect(shown).toContain("  NO  Clock is 3 hours behind");
  expect(shown.join(" ").replace(/\s+/g, " ")).toContain("This can happen after the computer slept. Wait a minute and run this again.");
  skew = 90_000;
  expect(await lines()).toContain("  NO  Clock is 90 seconds ahead");
});

it("wraps long sentences below their own start", () => {
  expect(wrap("one two three four", "    ", 14)).toEqual(["    one two", "    three four"]);
  expect(wrap("averyveryverylongword", "  ", 10)).toEqual(["  averyveryverylongword"]);
});
