/**
 * The Solana connection Market uses (Settings > Market).
 *
 * By default AgenC's own: the marketplace's proxy, included, with limits per
 * caller, reached with this install's anonymous id. A person may instead
 * paste a Helius key or the https address of any Solana RPC provider. Either
 * one usually holds an API key, so it is a secret. It is checked from the
 * main process before it is kept (it must answer, as Solana's main network),
 * sealed like the wallet's unlock secret (safeStorage, or the OS keychain
 * where safeStorage cannot protect it), handed to the wallet service only on
 * stdin with its other start-up secrets, and cut out of every log. Only its
 * host goes back to the renderer. AGENC_MARKET_RPC_URL, when set, comes first.
 */

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { KeychainKind, SecretSealer } from "./marketSecrets.js";

/** What Solana's main network answers to `getGenesisHash`. */
export const SOLANA_MAINNET_GENESIS_HASH = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

/** A bare Helius key goes after this. */
const HELIUS_MAINNET_URL = "https://mainnet.helius-rpc.com/?api-key=";

/** A Helius key (a UUID), or any provider's key of the same shape. Never a host or a path. */
const BARE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{15,127}$/;
const MAX_ADDRESS_LENGTH = 2_048;
/** How long the check waits for an answer. */
const CHECK_TIMEOUT_MS = 10_000;
/** The most of an answer the check reads. */
const MAX_ANSWER_BYTES = 64 * 1024;
/** Parts of an address this long or longer are hidden from the log, being where a key goes. */
const MIN_HIDDEN_PART = 16;

/** The sentences a person sees. */
export const CONNECTION_WORDS = {
  notAnAddress: "Paste a Helius key or an address that starts with https://.",
  notHttps: "Use an address that starts with https://.",
  noAnswer: "This connection did not answer.",
  notMainnet: "This connection is not Solana's main network.",
  refused: "This connection refused the request. Check the key.",
  busy: "This connection is busy. Try again in a moment.",
  noStorage: "This computer has no secure storage to keep it in.",
  notKept: "It could not be kept on this computer. Try again.",
  notRemoved: "It could not be removed from this computer's secure storage. Unlock your keychain and try again.",
} as const;

/** What the log shows in place of the connection, as the wallet service writes it too. */
export const HIDDEN_CONNECTION = "[solana connection]";

export type ConnectionInput =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly message: string };

/**
 * What the person pasted, as the address the wallet will use: a bare Helius
 * key becomes Helius's main-network address, an https address stays as it
 * was written, and anything else is refused with a sentence.
 */
export function connectionFromInput(input: string): ConnectionInput {
  const text = input.trim();
  if (text.length === 0 || text.length > MAX_ADDRESS_LENGTH || /\s/.test(text)) {
    return { ok: false, message: CONNECTION_WORDS.notAnAddress };
  }
  if (BARE_KEY.test(text)) return { ok: true, url: `${HELIUS_MAINNET_URL}${text}` };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, message: CONNECTION_WORDS.notAnAddress };
  }
  if (url.protocol === "http:") return { ok: false, message: CONNECTION_WORDS.notHttps };
  // A name and password in the address cannot be sent by the wallet's connection.
  if (url.protocol !== "https:" || url.hostname.length === 0 || url.username !== "" || url.password !== "") {
    return { ok: false, message: CONNECTION_WORDS.notAnAddress };
  }
  return { ok: true, url: text };
}

/** The part of an address a person may see: "mainnet.helius-rpc.com". Never a key. */
export function connectionHost(url: string): string {
  return new URL(url).host;
}

/**
 * Every text the log must never show for this address: the address itself,
 * as written and as a URL spells it, and its parts that can hold a key (long
 * query values and path segments, as written and decoded). Longest first, so
 * the whole address goes before its parts.
 */
export function connectionSecrets(url: string): string[] {
  const texts = new Set<string>([url]);
  const part = (value: string): void => {
    if (value.length < MIN_HIDDEN_PART) return;
    texts.add(value);
    try {
      texts.add(decodeURIComponent(value));
    } catch {
      // Not valid escapes: the text as written is hidden.
    }
  };
  try {
    const parsed = new URL(url);
    texts.add(parsed.href);
    for (const value of parsed.searchParams.values()) part(value);
    for (const pair of parsed.search.slice(1).split("&")) part(pair.slice(pair.indexOf("=") + 1));
    for (const segment of parsed.pathname.split("/")) part(segment);
  } catch {
    // Not an address: only the text itself is hidden.
  }
  return [...texts].filter((text) => text.length > 0).sort((a, b) => b.length - a.length);
}

/** A log line with each of `secrets` cut out, the longest first. */
export function hideConnection(line: string, secrets: Iterable<string>): string {
  let safe = line;
  for (const text of [...secrets].sort((a, b) => b.length - a.length)) {
    if (text.length > 0) safe = safe.split(text).join(HIDDEN_CONNECTION);
  }
  return safe;
}

export type ConnectionCheck =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "no-answer" | "refused" | "busy" | "not-mainnet"; readonly message: string };

const noAnswer: ConnectionCheck = { ok: false, reason: "no-answer", message: CONNECTION_WORDS.noAnswer };
const refused: ConnectionCheck = { ok: false, reason: "refused", message: CONNECTION_WORDS.refused };
const busy: ConnectionCheck = { ok: false, reason: "busy", message: CONNECTION_WORDS.busy };
const notMainnet: ConnectionCheck = { ok: false, reason: "not-mainnet", message: CONNECTION_WORDS.notMainnet };

/** At most `limit` bytes of an answer, as text; the rest is not read. */
async function answerText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader();
  if (reader === undefined) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      throw new Error("the answer is too long");
    }
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Ask the address which network it serves (`getGenesisHash`, the same
 * JSON-RPC call any Solana provider answers) and say whether it is Solana's
 * main network. Never throws, and never puts the address in what it returns.
 */
export async function checkSolanaConnection(
  url: string,
  options: { readonly fetch?: typeof fetch; readonly timeoutMs?: number } = {},
): Promise<ConnectionCheck> {
  const send = options.fetch ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CHECK_TIMEOUT_MS);
  const ask = (): Promise<Response> =>
    send(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }),
      signal: controller.signal,
    });
  try {
    let response: Response;
    try {
      response = await ask();
    } catch (error) {
      // A first connection can fail on its own on a slow or busy network
      // (seen once on a cold start): ask once more, within the same time,
      // before saying it did not answer.
      if (controller.signal.aborted) throw error;
      response = await ask();
    }
    if (response.status === 401 || response.status === 403) return refused;
    if (response.status === 429) return busy;
    let answer: { result?: unknown; error?: { code?: unknown; message?: unknown } } | null;
    try {
      answer = JSON.parse(await answerText(response, MAX_ANSWER_BYTES)) as typeof answer;
    } catch {
      return noAnswer;
    }
    if (answer === null || typeof answer !== "object") return noAnswer;
    if (response.ok && typeof answer.result === "string") {
      return answer.result === SOLANA_MAINNET_GENESIS_HASH ? { ok: true } : notMainnet;
    }
    const error = answer.error;
    if (error !== undefined && error !== null && typeof error === "object") {
      const code = typeof error.code === "number" ? error.code : null;
      const message = typeof error.message === "string" ? error.message : "";
      if (code === 429 || code === -32429 || /rate.?limit|too many requests/i.test(message)) return busy;
      if (code === 401 || code === 403 || code === -32401 || code === -32403 || /api.?key|unauthori[sz]ed|forbidden/i.test(message)) {
        return refused;
      }
    }
    return noAnswer;
  } catch {
    return noAnswer;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * AgenC's own Solana connection, the default: the marketplace's proxy,
 * included, with limits per caller (weighted units a minute and a day, and
 * a caller is its address together with an install id).
 */
export const AGENC_CONNECTION_URL = "https://marketplace.agenc.tech/api/rpc";
/**
 * Solana's public connection. The wallet service goes on through it by itself while AgenC's does not answer (stand-in.ts in
 * agenc-protocol), so a computer that only reaches listed sites has to have both on its list.
 */
export const SOLANA_PUBLIC_URL = "https://api.mainnet-beta.solana.com";
/** What the proxy answers, with HTTP 429, once a caller (or everyone) used today's share. */
export const AGENC_DAILY_LIMIT_CODE = "MARKETPLACE_RPC_DAILY_LIMIT_REACHED";
/** The proxy's own rule for an install id. */
const INSTALL_ID = /^[a-z0-9][a-z0-9_-]{7,79}$/;

/**
 * AgenC's connection for this install. Its anonymous install id rides along
 * as `client`, the way the kit's does, so its limits are its own and not
 * every caller's behind the same address.
 */
export function agencConnectionUrl(installId: string): string {
  const url = new URL(AGENC_CONNECTION_URL);
  if (INSTALL_ID.test(installId)) url.searchParams.set("client", installId);
  return url.toString();
}

/**
 * This profile's install id: random, made once and kept beside the wallet
 * (`desktop-` and 32 hex digits). It says nothing about the person or the
 * computer. Where it cannot be kept, this run uses a fresh one.
 */
export function readOrCreateInstallId(userDataPath: string): string {
  const file = join(userDataPath, "wallet", "install-id");
  try {
    const kept = readFileSync(file, "utf8").trim();
    if (INSTALL_ID.test(kept)) return kept;
  } catch {
    // Not made yet.
  }
  const made = `desktop-${randomBytes(16).toString("hex")}`;
  try {
    writePrivate(file, `${made}\n`);
  } catch {
    // The proxy still counts this run by its address and this id.
  }
  return made;
}

/** The next 00:00 UTC after `now`, when the proxy's days begin. */
function nextUtcMidnight(now: number): number {
  const day = new Date(now);
  return Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1);
}

/** The reset on a daily proxy refusal, shared by health and display-price reads. */
export async function agencDailyReset(response: Response, now = Date.now()): Promise<number | null> {
  if (response.status !== 429) return null;
  type Refusal = { error?: { code?: unknown; resetAt?: unknown } };
  let answer: Refusal | null = null;
  try {
    answer = JSON.parse(await answerText(response, MAX_ANSWER_BYTES)) as Refusal;
  } catch {
    // A proxy can also report exhaustion in its headers.
  }
  if (answer?.error?.code !== AGENC_DAILY_LIMIT_CODE && response.headers.get("x-agenc-rpc-daily-remaining") !== "0") return null;
  const resetAt = typeof answer?.error?.resetAt === "string" ? Date.parse(answer.error.resetAt) : Number.NaN;
  if (Number.isFinite(resetAt) && resetAt > now) return resetAt;
  const retryAfter = Number(response.headers.get("retry-after") ?? "");
  return Number.isFinite(retryAfter) && retryAfter > 0 ? now + retryAfter * 1000 : nextUtcMidnight(now);
}

/**
 * Ask AgenC's connection once whether this install reached today's limit
 * (`getHealth`, one unit when it is answered; a refused call costs nothing).
 * `{ until }` when it refuses for that, with when the limit ends; false when
 * it answers; null when it cannot tell (no answer, a per-minute refusal).
 */
export async function agencLimitReached(
  url: string,
  options: { readonly fetch?: typeof fetch; readonly timeoutMs?: number; readonly now?: () => number; readonly onResponse?: (headers: Headers) => void } = {},
): Promise<{ readonly until: number } | false | null> {
  const send = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? CHECK_TIMEOUT_MS);
  try {
    const response = await send(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: controller.signal,
    });
    // The answer's headers carry the server's refresh rates and what is left of today's allowance.
    try { options.onResponse?.(response.headers); } catch { /* a listener never changes the answer */ }
    if (response.ok) return false;
    const until = await agencDailyReset(response, now());
    return until === null ? null : { until };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** A sentence about the connection that can be shown to the person as it is. */
export class MarketConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MarketConnectionError";
  }
}

/** The OS keychain, when this run can reach one (the macOS login Keychain, or the desktop keyring). */
export interface ConnectionKeychain {
  get(service: string, account: string): string | undefined;
  set(service: string, account: string, secret: string): void;
  delete(service: string, account: string): void;
}

export interface ConnectionStoreOptions {
  readonly userDataPath: string;
  /** safeStorage, minus the backend that protects nothing (see `walletSealer` in marketBoot.ts). */
  readonly sealer: SecretSealer;
  /** Where the address goes when the sealer cannot protect it. */
  readonly keychain?: ConnectionKeychain;
  /** Which keychain `keychain` is. Defaults to the macOS login Keychain. */
  readonly keychainKind?: KeychainKind;
}

/** Written in place of a sealed address when the address is an item in that OS keychain. */
const KEYCHAIN_MARKERS: Readonly<Record<KeychainKind, string>> = {
  "macos-keychain": "macos-keychain:v1",
  "linux-keyring": "linux-keyring:v1",
};
const KEYCHAIN_SERVICE_PREFIX = "ai.tetsuo.agenc.desktop.wallet-connection";
const KEYCHAIN_ACCOUNT = "rpc";

/** What the file beside the wallet holds: the host in the clear, the address sealed. */
interface StoredConnection {
  readonly version: 1;
  readonly host: string;
  readonly sealed: string;
}

/** Where the connection is kept: beside the wallet's other files of this app, never in the service's own folder. */
export function connectionFile(userDataPath: string): string {
  return join(userDataPath, "wallet", "connection.json");
}

function keychainService(userDataPath: string): string {
  const profile = createHash("sha256").update(resolve(userDataPath)).digest("hex").slice(0, 32);
  return `${KEYCHAIN_SERVICE_PREFIX}.${profile}`;
}

function inKeychain(stored: StoredConnection): boolean {
  return Object.values(KEYCHAIN_MARKERS).includes(stored.sealed);
}

function sealerWorks(sealer: SecretSealer): boolean {
  try {
    return sealer.isEncryptionAvailable();
  } catch {
    return false;
  }
}

function readStored(userDataPath: string): StoredConnection | null {
  try {
    const parsed = JSON.parse(readFileSync(connectionFile(userDataPath), "utf8")) as Partial<StoredConnection> | null;
    if (
      parsed === null ||
      typeof parsed !== "object" ||
      parsed.version !== 1 ||
      typeof parsed.host !== "string" ||
      parsed.host.length === 0 ||
      typeof parsed.sealed !== "string" ||
      parsed.sealed.length === 0
    ) {
      return null;
    }
    return { version: 1, host: parsed.host, sealed: parsed.sealed };
  } catch {
    return null;
  }
}

function writePrivate(path: string, body: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, body, { mode: 0o600, flag: "wx" });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** The host of the connection kept for this profile, or null. Reads no secret. */
export function savedConnectionHost(userDataPath: string): string | null {
  return readStored(userDataPath)?.host ?? null;
}

/** The kept address that did not open when Market last wanted it, as its profile's file holds it. */
let notOpened: { readonly userDataPath: string; readonly sealed: string } | null = null;

/**
 * Whether the address kept for this profile did not open when Market last wanted it: another key sealed it, or the OS
 * keychain did not hand it out. Null while it opened, and before anything wanted it: Settings asks this, and must not
 * unlock anything by itself.
 */
export function savedConnectionLocked(userDataPath: string): "sealed" | "keychain" | null {
  const stored = readStored(userDataPath);
  if (stored === null || notOpened?.userDataPath !== userDataPath || notOpened.sealed !== stored.sealed) return null;
  return inKeychain(stored) ? "keychain" : "sealed";
}

/**
 * The address kept for this profile, or null when there is none. Throws
 * {@link MarketConnectionError} when one is kept but cannot be read back.
 */
export function loadSavedConnection(options: ConnectionStoreOptions): string | null {
  const stored = readStored(options.userDataPath);
  if (stored === null) return null;
  let url: string | undefined;
  try {
    url = inKeychain(stored)
      ? options.keychain?.get(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT)
      : sealerWorks(options.sealer)
        ? options.sealer.decryptString(Buffer.from(stored.sealed, "base64"))
        : undefined;
  } catch {
    url = undefined;
  }
  // With another key it can also open to noise.
  if (url === undefined || !/^https:\/\//i.test(url)) {
    notOpened = { userDataPath: options.userDataPath, sealed: stored.sealed };
    throw new MarketConnectionError("Your own Solana connection could not be read from this computer's secure storage.");
  }
  notOpened = null;
  return url;
}

/**
 * Keep `url` for this profile: sealed with safeStorage, or where that cannot
 * protect it, as an item in the OS keychain. Never in the clear. Throws
 * {@link MarketConnectionError} with a sentence when it cannot be kept.
 */
export function saveConnection(options: ConnectionStoreOptions, url: string): void {
  if (!/^https:\/\//i.test(url) || /[\r\n\0]/.test(url)) throw new MarketConnectionError(CONNECTION_WORDS.notAnAddress);
  const host = connectionHost(url);
  const file = connectionFile(options.userDataPath);
  const previous = readStored(options.userDataPath);
  const service = keychainService(options.userDataPath);
  if (sealerWorks(options.sealer)) {
    try {
      const sealed = options.sealer.encryptString(url).toString("base64");
      writePrivate(file, JSON.stringify({ version: 1, host, sealed } satisfies StoredConnection));
      // One kept in the keychain before is not left behind.
      if (previous !== null && inKeychain(previous)) {
        try {
          options.keychain?.delete(service, KEYCHAIN_ACCOUNT);
        } catch {
          // The file no longer points at it, so it is never read again.
        }
      }
      return;
    } catch {
      // A positive probe is not a guarantee; try the keychain where allowed.
    }
  }
  if (options.keychain === undefined) throw new MarketConnectionError(CONNECTION_WORDS.noStorage);
  try {
    options.keychain.set(service, KEYCHAIN_ACCOUNT, url);
  } catch {
    throw new MarketConnectionError(CONNECTION_WORDS.notKept);
  }
  try {
    const sealed = KEYCHAIN_MARKERS[options.keychainKind ?? "macos-keychain"];
    writePrivate(file, JSON.stringify({ version: 1, host, sealed } satisfies StoredConnection));
  } catch {
    try {
      options.keychain.delete(service, KEYCHAIN_ACCOUNT);
    } catch {
      // Reported below; the item is not pointed at by any file.
    }
    throw new MarketConnectionError(CONNECTION_WORDS.notKept);
  }
}

/** Forget the connection kept for this profile, keychain item and all. Throws a sentence when it cannot. */
export function removeSavedConnection(options: ConnectionStoreOptions): void {
  const stored = readStored(options.userDataPath);
  if (stored !== null && inKeychain(stored) && options.keychain !== undefined) {
    try {
      options.keychain.delete(keychainService(options.userDataPath), KEYCHAIN_ACCOUNT);
    } catch {
      throw new MarketConnectionError(CONNECTION_WORDS.notRemoved);
    }
  }
  try {
    rmSync(connectionFile(options.userDataPath), { force: true });
  } catch {
    throw new MarketConnectionError(CONNECTION_WORDS.notKept);
  }
}
