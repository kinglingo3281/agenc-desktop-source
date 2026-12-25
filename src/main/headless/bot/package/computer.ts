/** What works on this computer, in words for the person. Reads only: no wallet, no account, nothing is changed. */
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { MARKET_DELIVERY_STORE } from "../../../../shared/deliveryStore.js";
import { AGENC_CONNECTION_URL, SOLANA_PUBLIC_URL } from "../../../market/marketConnection.js";
import { connectBot } from "../channel/client.js";
import type { BotStatus } from "../contract.js";
import { letters } from "../owner/text.js";
import type { WindowSystem } from "../owner/windows.js";
import { botPaths } from "../paths.js";
import { decidedInChat } from "../store/key.js";
import { readWhole } from "../store/lines.js";
import { LEFT_OUT, plain, when } from "../words.js";
import { BWRAP, jobPlace, runInRoom } from "../work/room.js";
import { lockHeld } from "./background.js";
import type { Places } from "./places.js";

export const NEEDED_NODE = [24, 24] as const;
/** Every older Node.js of this line can be broken by a text from outside (CVE-2026-143945), and AgenC reads texts of strangers. */
const REPAIRED_NODE = [26, 15, 1] as const;
const NEEDED_DISK = 300 * 1024 * 1024;
/** A price is only good for a minute, so a clock that is further off makes AgenC refuse work. */
const CLOCK_LIMIT_MS = 45_000;
const ANSWER_MS = 12_000;

export interface Finding {
  readonly id: "program" | "screen" | "data" | "node" | "room" | "key" | "sockets" | "disk" | "market" | "solana" | "clock";
  readonly works: boolean;
  /** What it is and what was found, on one line. */
  readonly line: string;
  /** What it means and what to do, when it does not work. Else what is good to know. */
  readonly help: readonly string[];
  /** The same for `--check --json`, so that somebody can help from afar with one message. */
  readonly facts?: Readonly<Record<string, unknown>>;
}

export interface Computer {
  readonly places: Places;
  readonly nodeVersion: string;
  readonly bwrap: string;
  /** Its displays and terminal programs, looked up by the owner's screen itself (owner/windows.ts). */
  readonly screen: Pick<WindowSystem, "displays" | "terminal">;
  /** The folder Grok names for files that have to last. */
  readonly workspace: string;
  readonly now: () => number;
  readonly fetch: typeof fetch;
}

export const thisComputer = (places: Places, screen: Computer["screen"]): Computer =>
  ({ places, nodeVersion: process.versions.node, bwrap: BWRAP, screen, workspace: "/workspace", now: Date.now, fetch });

interface Ran { readonly code: number | null; readonly out: string }

/** Run a small system program with a time limit. A missing program answers with null. */
export function run(program: string, args: readonly string[], ms = 5_000): Promise<Ran> {
  return new Promise(resolve => {
    const child = spawn(program, args, { env: { LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"], timeout: ms, killSignal: "SIGKILL" });
    let out = "";
    const take = (chunk: Buffer) => { if (out.length < 4096) out += chunk.toString("utf8"); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    child.once("error", () => resolve({ code: null, out }));
    child.once("close", code => resolve({ code, out }));
  });
}

const works = (id: Finding["id"], line: string, ...help: string[]): Finding => ({ id, works: true, line, help });
const fails = (id: Finding["id"], line: string, ...help: string[]): Finding => ({ id, works: false, line, help });

function node({ nodeVersion }: Computer): Finding {
  const [major = 0, minor = 0, patch = 0] = nodeVersion.split(".").map(Number);
  if (major === REPAIRED_NODE[0] && (minor < REPAIRED_NODE[1] || (minor === REPAIRED_NODE[1] && patch < REPAIRED_NODE[2])))
    return fails("node", `Node.js ${nodeVersion} lacks a security repair`, `AgenC needs Node.js ${REPAIRED_NODE.join(".")} or newer. Install it, then run the AgenC installer again.`);
  if (major > NEEDED_NODE[0] || (major === NEEDED_NODE[0] && minor >= NEEDED_NODE[1])) return works("node", `Node.js ${nodeVersion}`);
  return fails("node", `Node.js ${nodeVersion} is too old`,
    `AgenC needs Node.js ${NEEDED_NODE.join(".")} or newer. Install it, then run the AgenC installer again.`);
}

const LOG_TAIL = 64 * 1024;
const STARTING_MS = 60_000;

/** One sentence of AgenC's own log. It is private to the account, so no path and no address of it leaves it. */
const sentence = (text: string) => plain(text, 160).replace(/\/(?:[^\s/]+\/)+/g, "").replace(/[1-9A-HJ-NP-Za-km-z]{32,}/g, LEFT_OUT);

/** When AgenC started the last time, and what it said since about a start that failed. */
function lastStart(file: string): { since: number | null; trouble: string | null } {
  let since: number | null = null, trouble: string | null = null;
  const lines = existsSync(file) ? readFileSync(file).subarray(-LOG_TAIL).toString("utf8").trimEnd().split("\n") : [];
  for (const line of lines) {
    const [, at, said] = /^(\d{4}-\S+Z) (.*)$/.exec(line) ?? [];
    if (said?.startsWith("running, version")) { since = Date.parse(at!); trouble = null; }
    else if (said?.startsWith("wallet service: ")) trouble = said.slice("wallet service: ".length);
    else if (said === "stopped") trouble = null;
    // A program that ends at once writes one line for people, without a time.
    else if (at === undefined && line !== "" && line !== "AgenC is already running.") trouble = line.replace(/^AgenC stopped: /, "");
  }
  return { since, trouble: trouble === null ? null : sentence(trouble) };
}

/** AgenC itself, once somebody set it up. It is not started for this. */
async function program({ places, now }: Computer): Promise<Finding | null> {
  const paths = botPaths(places.state);
  if (!existsSync(paths.config)) return null;
  const { since, trouble } = lastStart(paths.log);
  const found = (state: string, finding: Finding, version: string | null = null): Finding =>
    ({ ...finding, facts: { state, version, since: since === null ? null : new Date(since).toISOString(), trouble } });
  if (!lockHeld(paths.lock)) {
    return trouble === null ? found("stopped", works("program", "AgenC is stopped. It starts with the next question"))
      : found("failed", fails("program", "AgenC did not start the last time", trouble, "Ask it something in the chat to try again."));
  }
  let status: BotStatus | null = null;
  const client = await connectBot(paths, "cli", 3_000).catch(() => null);
  try {
    status = client && await Promise.race([client.call("status", {}), new Promise<null>(resolve => { setTimeout(() => resolve(null), 10_000).unref(); })]);
  } catch { /* It ended just now. */ } finally { client?.close(); }
  const version = status?.version ?? null;
  if (status?.ready) return found("running", works("program", `AgenC runs${since === null ? "" : ` since ${when(since)}`}`), version);
  if (since !== null && now() - since < STARTING_MS) return found("starting", works("program", "AgenC is starting"), version);
  return status === null ? found("silent", fails("program", "AgenC runs, but it does not answer", `To start it anew, run: ${places.command} stop`))
    : found("no wallet", fails("program", "AgenC runs, but its wallet is not open", trouble ?? "It gave no reason."), version);
}

/** Where the setup happens and every yes is given, for a wallet with a passphrase of its owner. Everybody else decides in the chat, and nothing of this has to be there. */
async function ownScreen({ places, screen }: Computer): Promise<Finding | null> {
  if (decidedInChat(botPaths(places.state))) return null;
  const terminal = screen.terminal()?.kind ?? null;
  const displays = (await screen.displays()).map(({ display, size, manager }) =>
    ({ display, size: size === null ? null : `${size.width}x${size.height}`, manager: manager === null ? null : letters(manager, 24) }));
  const facts = { terminal, displays };
  const needed = "The setup and every yes about money happen in a window on this computer.";
  if (terminal === null) return { ...fails("screen", "AgenC screen: there is no terminal program", needed, "Install xfce4-terminal or xterm. That needs admin rights."), facts };
  if (displays.length === 0) {
    return { ...fails("screen", "AgenC screen: no display answers", needed,
      `Open Computer in the Grok app, take control, open a terminal there and type: ${places.command} owner`), facts };
  }
  const one = displays.length === 1 ? displays[0]! : null;
  return { ...works("screen", `AgenC screen (${terminal}, ${one ? `1 display${one.size ? ` ${one.size}` : ""}` : `${displays.length} displays`})`), facts, help: [
    ...(one ? [] : [`${displays.map(({ display, size }) => `${display} ${size ?? "without a size"}`).join(", ")}. AgenC asks which one the person sees.`]),
    ...(displays.some(({ manager }) => manager !== null) ? [] : ["No window manager answers, so a window may not take keys."]),
  ] };
}

/** Grok can replace the computer. What lies in these two folders is what matters then. */
function data({ places, workspace }: Computer): Finding {
  const disk = (path: string) => statSync(path, { throwIfNoEntry: false })?.dev ?? null;
  const exists = existsSync(workspace);
  let writable = exists;
  try { accessSync(workspace, constants.W_OK | constants.X_OK); } catch { writable = false; }
  const sameDisk = exists ? disk(workspace) === disk(places.home) : null;
  return { ...works("data", `Data in ${places.state}`),
    help: !exists ? [] : [writable ? `${workspace} can be written, ${sameDisk ? "on the same disk as" : "on another disk than"} the home folder.` : `${workspace} cannot be written.`],
    facts: { folder: places.state, exists: existsSync(places.state), workspace: { folder: workspace, exists, writable, sameDisk } } };
}

/** The room `agenc-market room` opens for a program of a job, here around an empty job. */
async function room({ bwrap }: Computer): Promise<Finding> {
  const cannot = "Your bot can take jobs, but it cannot run a program for them.";
  if (!existsSync(bwrap)) {
    return fails("room", "Closed room for programs: bubblewrap is missing", cannot,
      "Installing bubblewrap needs admin rights. Ask whoever runs this computer.");
  }
  const job = mkdtempSync(join(tmpdir(), "agenc-room-"));
  try {
    writeFileSync(join(job, "JOB.md"), "");
    mkdirSync(join(job, "in"));
    const { code, why } = await runInRoom(jobPlace(job), ["/usr/bin/true"], { bwrap, limitMs: 5_000 });
    if (why === "ended" && code === 0) return works("room", "Closed room for programs (bubblewrap)");
  } finally { rmSync(job, { recursive: true, force: true }); }
  return fails("room", "Closed room for programs: bubblewrap does not start", cannot,
    "This computer does not allow it. Ask whoever runs this computer to allow user namespaces.");
}

/** Two ends of a socket in this place, and an answer through it. */
async function socketAnswers(place: string): Promise<boolean> {
  let folder: string | null = null;
  const server = createServer(socket => socket.end("ok"));
  try {
    folder = mkdtempSync(join(place, ".check-"));
    const file = join(folder, "s");
    return await new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => resolve(false), 3_000);
      timer.unref();
      server.once("error", reject);
      server.listen(file, () => {
        const client = connect(file);
        let text = "";
        client.on("data", chunk => { text += chunk.toString("utf8"); });
        client.once("error", reject);
        client.once("end", () => { clearTimeout(timer); resolve(text === "ok"); });
      });
    });
  } catch { return false; } finally {
    server.close();
    if (folder !== null) rmSync(folder, { recursive: true, force: true });
  }
}

/** Tried where AgenC has its sockets. Before the setup that folder is not there yet, then the one above it counts. */
async function sockets({ places }: Computer): Promise<Finding> {
  let place = botPaths(places.state).run;
  while (!existsSync(place)) place = dirname(place);
  if (await socketAnswers(place)) return works("sockets", "Local sockets");
  const cannot = "The parts of AgenC cannot talk to each other. Only browsing works.";
  // The temporary folder tells whether it is this place or the whole computer.
  return await socketAnswers(tmpdir())
    ? fails("sockets", "Local sockets do not work in the home folder", cannot, `AgenC needs to write to ${place}, on a disk of this computer and not on a network folder.`)
    : fails("sockets", "Local sockets do not work", cannot, "Start AgenC outside of a sandbox that blocks Unix sockets.");
}

/** The bot's key lies in a private folder. The system's keyring is not used, so it need not be open. */
export async function keyFolder({ places }: Computer): Promise<Finding> {
  const mine = process.getuid?.();
  for (const [folder, others] of [[places.home, 0o022], [places.state, 0o077]] as const) {
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (stat === undefined) continue;
    if (!stat.isDirectory() || stat.uid !== mine) {
      return fails("key", "Private folder for the wallet: not yours", `${folder} belongs to somebody else. AgenC does not start a wallet there.`);
    }
    if ((stat.mode & others) !== 0) {
      return fails("key", "Private folder for the wallet: open to others",
        `Other users of this computer can ${folder === places.home ? "write to" : "open"} ${folder}. To close it, run:`,
        `chmod go-${folder === places.home ? "w" : "rwx"} ${folder}`);
    }
  }
  return works("key", "Private folder for the wallet (no keyring needed)");
}

const amount = (bytes: number) => bytes >= 1e9 ? `${Math.floor(bytes / 1e9)} GB` : `${Math.floor(bytes / 1e6)} MB`;

function disk({ places }: Computer): Finding {
  const { bavail, bsize } = statfsSync(places.home);
  const free = bavail * bsize;
  if (free >= NEEDED_DISK) return works("disk", `Disk, ${amount(free)} free`);
  return fails("disk", `Disk is nearly full, ${amount(free)} free`,
    `AgenC needs ${amount(NEEDED_DISK)} for updates and for the files of a job. Delete files you no longer need.`);
}

/** What was asked, whether anything came back, and what. */
interface Answer { readonly host: string; readonly status: number | null; readonly body: string; readonly skew: number | null }

async function ask({ fetch, now }: Computer, url: string, body?: unknown): Promise<Answer> {
  const { host } = new URL(url);
  const started = now();
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(ANSWER_MS), redirect: "manual",
      ...(body === undefined ? {} : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const date = Date.parse(response.headers.get("date") ?? "");
    // A stored answer carries an old date. Only an answer to a question sent just now can tell the time.
    const skew = body === undefined || !Number.isFinite(date) ? null : (started + now()) / 2 - date;
    if (body === undefined) await response.body?.cancel();
    return { host, status: response.status, body: body === undefined ? "" : (await response.text()).slice(0, 4096), skew };
  } catch { return { host, status: null, body: "", skew: null }; }
}

/**
 * What the package itself talks to: the list of jobs, the check of texts before an order, and the store of deliveries.
 * Asked one by one, so that a computer with a list of allowed sites shows which one is missing.
 */
export const MARKET_SITES = [
  "https://agenc.ag/api/tasks?status=available&pageSize=1", "https://attest.agenc.ag/", `${MARKET_DELIVERY_STORE.artifactBaseUrl}/`,
] as const;
/** The wallet service asks this before every step it sends. */
const QUESTION = { jsonrpc: "2.0", id: 1, method: "getLatestBlockhash", params: [{ commitment: "finalized" }] };

/** The owner can enter a Solana connection of their own. Its address can hold a key, so only its host is ever shown. */
const connectionOf = ({ places }: Computer) => readWhole<{ url: string }>(botPaths(places.state).connection)?.url ?? null;

/** Many people share one address there, so "too many requests" is an answer like any other. */
const answers = ({ status, body }: Answer) => status === 429 || (status === 200 && body.includes('"blockhash"'));

/** `other`: how somebody gets away from a connection of their own. Null: it is AgenC's. `beside`: the one that steps in while that one is away. */
function solanaFinding(used: Answer, beside: Answer, other: string | null): Finding {
  const listed = "If this computer only allows listed sites, allow it.";
  const silent = other !== null ? `Your own connection at ${used.host} gave no usable answer. ${other}` : `${used.host} gave no usable answer. Try again in a few minutes. ${listed}`;
  if (answers(used)) return works("solana", `Solana answers${used.status === 429 ? ", but it is busy right now" : ""}`,
    ...(answers(beside) ? [] : [`${beside.host} gave no usable answer. AgenC needs it only while ${other !== null ? "your own" : "AgenC's own"} connection is away. ${listed}`]));
  if (answers(beside)) return works("solana", `Solana answers through ${beside.host}`, `${silent} AgenC goes on without it until then.`);
  return fails("solana", "Solana does not answer", silent);
}

async function network(computer: Computer): Promise<Finding[]> {
  const own = connectionOf(computer), { state, command } = computer.places;
  // It came along from a wallet with a passphrase. The chat has no page for it.
  const other = own === null ? null : decidedInChat(botPaths(state)) ? `To use the one of AgenC, delete ${botPaths(state).connection} and run: ${command} stop` : "Change it on the AgenC screen under More.";
  const [solana, beside, ...sites] = await Promise.all([ask(computer, own ?? AGENC_CONNECTION_URL, QUESTION),
    ask(computer, own ? AGENC_CONNECTION_URL : SOLANA_PUBLIC_URL, QUESTION), ...MARKET_SITES.map(url => ask(computer, url))]);
  if ([solana, beside, ...sites].every(({ status }) => status === null)) {
    return [fails("market", "AgenC Market does not answer", "This computer has no internet connection right now. Check it, then run this again."),
      fails("solana", "Solana does not answer"), clock(undefined)];
  }
  // Any answer counts, also a refusal: this is about the way there, not about what the site says.
  const silent = sites.filter(({ status }) => status === null || status >= 500).map(({ host }) => host);
  return [
    silent.length === 0 ? works("market", "AgenC Market answers") : fails("market", "AgenC Market does not answer",
      `No answer from ${silent.join(" and ")}. Try again in a few minutes. If this computer only allows listed sites, allow ${silent.length > 1 ? "them" : "it"}.`),
    solanaFinding(solana, beside, other), clock(solana.skew ?? beside.skew ?? undefined),
  ];
}

function clock(skew: number | undefined): Finding {
  if (skew === undefined) return fails("clock", "Clock could not be compared", "This needs an answer from Solana.");
  if (Math.abs(skew) <= CLOCK_LIMIT_MS) return works("clock", "Clock");
  const seconds = Math.round(Math.abs(skew) / 1000);
  const off = seconds < 120 ? `${seconds} seconds` : seconds < 7200 ? `${Math.round(seconds / 60)} minutes` : `${Math.round(seconds / 3600)} hours`;
  return fails("clock", `Clock is ${off} ${skew > 0 ? "ahead" : "behind"}`,
    "AgenC stops paid work until the clock is right. This can happen after the computer slept. Wait a minute and run this again.");
}

export async function checkComputer(computer: Computer, keys = keyFolder): Promise<Finding[]> {
  const [itself, screen, closed, key, local, reach] = await Promise.all([program(computer), ownScreen(computer), room(computer), keys(computer), sockets(computer), network(computer)]);
  return [...[itself, screen].filter(finding => finding !== null), node(computer), closed, key, local, data(computer), disk(computer), ...reach];
}

/** A phone shows 70 columns. Long lines wrap below their own start. */
export function wrap(text: string, indent: string, width = 70): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line !== "" && indent.length + line.length + 1 + word.length > width) { lines.push(indent + line); line = word; }
    else line = line === "" ? word : `${line} ${word}`;
  }
  return [...lines, indent + line];
}

export function checkLines(version: string, findings: readonly Finding[]): string[] {
  const broken = findings.filter(finding => !finding.works).length;
  return [`AgenC Market ${version} on this computer`, "",
    ...findings.flatMap(({ works, line, help }) => [`  ${works ? "ok" : "NO"}  ${line}`, ...help.flatMap(text => wrap(text, "      "))]), "",
    broken === 0 ? "Everything AgenC needs works." : broken === 1 ? "One thing does not work. See above." : `${broken} things do not work. See above.`];
}
