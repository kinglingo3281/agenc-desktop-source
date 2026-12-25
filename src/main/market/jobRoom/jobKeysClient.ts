// The job room program's side of the provider key door (`jobKeys.ts`).
//
// A paid job's Core session gets the person's AI provider keys the way a chat
// does: in the session's own environment (Core's `envOverrides`), handed over
// by Desktop's main process, which holds them. The program asks Desktop's door
// for them once per job, beside the agents' rooms (`<market-jobs>`), with the
// token Desktop wrote there for this start. The keys stay in this program's
// memory and go to Core only: never to argv, this program's environment, a
// log, a file, or the room's virtual computer.

import { isPaidRoomAgent, type PaidRoomAgent } from "../../../shared/paidRoomAgents.js";
import { paidLoginCurrent, paidSelectionEpoch, validLoginVersion, validRoomToken } from "../paidAgent.js";
import { timingSafeEqual } from "node:crypto";
import { lstat, open } from "node:fs/promises";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { PROVIDER_ENV_GROUPS } from "../../providerEnvOverrides.js";
import { PROVIDER_AUTH_ENV } from "../../../shared/providerAuth.js";
import { roomLoginReason, roomLoginWords, type RoomLoginReason } from "../../../shared/paidAgent.js";
import type { PaidModelChoice } from "../../../shared/paidModels.js";

/** Beside the per-agent rooms (`<market-jobs>/<agent>`), as the room host's socket. */
export const JOB_KEYS_SOCKET = ".job-keys.sock";
/** The per-start token, 0600, beside the socket. */
export const JOB_KEYS_TOKEN = ".job-keys.token";
/** The token is 32 random bytes in hex. */
export const JOB_KEYS_TOKEN_PATTERN = /^[0-9a-f]{64}$/;
/** The most one line on the door may hold, either way. */
export const JOB_KEYS_MAX_LINE = 64 * 1024;

/** Every name the door may hand over: provider keys, their endpoints and companions, and the sign-in choices. */
export const JOB_KEY_NAMES: ReadonlySet<string> = new Set([
  ...PROVIDER_ENV_GROUPS.flatMap((group) => [...group.keys, ...group.baseUrls, ...(group.companions ?? [])]),
  ...Object.values(PROVIDER_AUTH_ENV),
]);

/** Only names the door may hand over, with plain string values. */
export function onlyKeyNames(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value === null || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [name, text] of Object.entries(value as Record<string, unknown>)) {
    if (JOB_KEY_NAMES.has(name) && typeof text === "string" && text.length > 0 && text.length <= 16_384 && !/[\0\n\r]/.test(text)) {
      out[name] = text;
    }
  }
  return out;
}

/**
 * Only what the chosen provider needs: its keys, base URLs and companions,
 * and how it signs in. A stranger's job (`own` false) runs on the API key
 * only: the provider's sign-in choice is set to "api-key" whatever the person
 * chose, so Core never serves a stranger from the seller's ChatGPT or X
 * subscription. The person's own job keeps the person's choice for this
 * provider ("oauth" or "api-key"; `providerAuth.ts` leaves "auto" out). No
 * provider chosen: nothing at all.
 */
export function keysForProvider(env: Readonly<Record<string, string>>, provider: string | null, own = false): Record<string, string> {
  const out: Record<string, string> = {};
  if (provider === null) return out;
  const group = PROVIDER_ENV_GROUPS.find((entry) => entry.provider === provider);
  const names = group ? [...group.keys, ...group.baseUrls, ...(group.companions ?? [])] : [];
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.length > 0) out[name] = value;
  }
  const auth = (PROVIDER_AUTH_ENV as Readonly<Record<string, string>>)[provider];
  if (auth !== undefined && !own) out[auth] = "api-key";
  else if (auth !== undefined && (env[auth] === "oauth" || env[auth] === "api-key")) out[auth] = env[auth]!;
  return onlyKeyNames(out);
}

/** True when two tokens are the same, in constant time. */
export function sameToken(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** The provider and model a paid job runs on, as Desktop chose it (`paidJobModel.ts`). */
export interface PaidJobModel {
  readonly provider: string;
  /** Null: the provider's own default model (Core picks it). */
  readonly model: string | null;
}

export const PROVIDER_ID = /^[a-z0-9-]{1,40}$/;
export const MODEL_ID = /^[A-Za-z0-9._:/@+-]{1,120}$/;

/** The choice as the key door hands it over, checked again on the job program's side. */
export function readPaidJobModel(value: unknown): PaidJobModel | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const { provider, model } = value as { provider?: unknown; model?: unknown };
  if (typeof provider !== "string" || !PROVIDER_ID.test(provider)) return null;
  if (model !== null && model !== undefined && (typeof model !== "string" || !MODEL_ID.test(model))) return null;
  return { provider, model: typeof model === "string" ? model : null };
}

/**
 * What the room's check (or a job) says when Desktop gave no login for `choice`: the words for Desktop's reason, made
 * here from its code (`roomLoginWords`), when it gave one for that agent, else `general`. 0.1.24 (a tester's PC): only
 * the general line was ever said.
 */
export function noRoomLoginLine(roomAgent: JobKeysAnswer["roomAgent"] | undefined, choice: string, general: string): string {
  return roomAgent?.id === choice && roomAgent.reason !== undefined ? roomLoginWords(roomAgent.reason) : general;
}

export interface JobKeysAnswer {
  /** `reason`: why there is no token now, a code of the closed set (`roomLoginReason`), for the room's check and the job to say. */
  readonly roomAgent?: { readonly id: PaidRoomAgent; readonly ready?: boolean; readonly expires?: number; readonly token: string | null; readonly version?: string; readonly reason?: RoomLoginReason };
  /** The session's provider environment, only the names the door may hand over. */
  readonly env: Record<string, string>;
  /** The provider and model the job runs on; null when Desktop named none (no key, or an older Desktop). */
  readonly model: PaidJobModel | null;
  /** A provider whose key a paid job found missing or refused, while it still has no other key. */
  readonly missing: string | null;
}

/** The token Desktop wrote for this start: only from a 0600 file of this user's, in a 0700 folder of this user's. */
async function readToken(folder: string): Promise<string | null | undefined> {
  try {
    const dir = await lstat(folder);
    const uid = process.getuid?.();
    if (!dir.isDirectory() || (dir.mode & 0o077) !== 0 || (uid !== undefined && dir.uid !== uid)) return null;
    const handle = await open(join(folder, JOB_KEYS_TOKEN), "r");
    try {
      const file = await handle.stat();
      if (!file.isFile() || (file.mode & 0o077) !== 0 || (uid !== undefined && file.uid !== uid) || file.size > 256) return null;
      const token = (await handle.readFile("utf8")).trim();
      return JOB_KEYS_TOKEN_PATTERN.test(token) ? token : null;
    } finally {
      await handle.close();
    }
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null;
  }
}

/** Undefined means no listener or no answer. Null is a refusal or a bad credential or reply. */
async function ask(folder: string, body: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<Record<string, unknown> | null | undefined> {
  const token = await readToken(folder);
  if (token == null) return token;
  if (signal?.aborted) return null;
  return new Promise((resolve) => {
    let settled = false;
    let buffered = "";
    const socket = connect(join(folder, JOB_KEYS_SOCKET));
    const done = (value: Record<string, unknown> | null | undefined): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      socket.destroy();
      resolve(value);
    };
    const cancel = () => done(null);
    const timer = setTimeout(() => done(undefined), timeoutMs);
    signal?.addEventListener("abort", cancel, { once: true });
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify({ token, ...body }) + "\n"));
    socket.on("data", (chunk: string) => {
      buffered += chunk;
      if (buffered.length > JOB_KEYS_MAX_LINE) return done(null);
      const end = buffered.indexOf("\n");
      if (end === -1) return;
      try {
        const answer = JSON.parse(buffered.slice(0, end)) as unknown;
        done(answer !== null && typeof answer === "object" && (answer as { ok?: unknown }).ok === true ? (answer as Record<string, unknown>) : null);
      } catch {
        done(null);
      }
    });
    socket.once("error", () => done(undefined));
    socket.once("close", () => done(buffered.length === 0 ? undefined : null));
  });
}

/** EX_TEMPFAIL for the wallet's self-test only. Never repeat a paid job. */
export class KeyDoorUnavailable extends Error {
  override readonly name = "KeyDoorUnavailable";
  readonly exitCode = 75;
  constructor() { super("The job room could not reach Desktop."); }
}

/**
 * The provider environment of the person's chats, for this job's session.
 * Null when Desktop is not running or refused (no job then: Core's daemon
 * stops with Desktop).
 */
export async function readJobKeys(roomDir: string, timeoutMs = 10_000, own = false, lifetimeMs?: number, check = false, signal?: AbortSignal): Promise<JobKeysAnswer | null> {
  const body = { method: "keys", ...(lifetimeMs !== undefined && {lifetimeMs}), ...(check && { check: true }) };
  const end = performance.now() + timeoutMs;
  let answer = await ask(dirname(roomDir), body, timeoutMs, signal);
  signal?.throwIfAborted();
  // A resident wallet can get here while Desktop is replacing the socket and token.
  // Only retry the metadata request, once, within its original deadline.
  if (check && answer === undefined) {
    if (end - performance.now() > 200) {
      await delay(200, undefined, { signal });
      answer = await ask(dirname(roomDir), body, end - performance.now(), signal);
      signal?.throwIfAborted();
    }
    if (answer === undefined) throw new KeyDoorUnavailable();
  }
  if (answer == null) return null;
  if ("roomAgent" in answer) {
    const agent = answer.roomAgent as { id?: unknown; ready?: unknown; token?: unknown; version?: unknown; expires?: unknown; reason?: unknown } | null;
    const token = !check && agent && isPaidRoomAgent(agent.id) && validLoginVersion(agent.version) && validRoomToken(agent.token) ? agent.token : null;
    // Only a code of the closed set, for this agent: no words travel through the door.
    const read = token === null ? roomLoginReason(agent?.reason) : null;
    const reason = read !== null && read.agent === agent?.id ? read : undefined;
    return { env: {}, model: null, missing: null, roomAgent: { id: agent && isPaidRoomAgent(agent.id) ? agent.id : "claude-code", token, ...(check && {ready: agent?.ready === true}), ...(agent?.id === "codex-plan" && typeof agent.expires === "number" && {expires:agent.expires}), ...(validLoginVersion(agent?.version) && { version: agent.version }), ...(reason !== undefined && { reason }) } };
  }
  const missing = typeof answer.missing === "string" && /^[a-z0-9-]{1,40}$/.test(answer.missing) ? answer.missing : null;
  const model = readPaidJobModel(answer.model);
  // Checked again here: a job's session gets the chosen provider's names only.
  return { env: check ? {} : keysForProvider(onlyKeyNames(answer.env), model?.provider ?? null, own), missing, model };
}

/** Desktop verifies the selected generation on the host. Only its outcome crosses the socket. `held`: what a job in hand runs on. */
export async function checkRoomProvider(folder: string, version: string, signal?: AbortSignal, held?: PaidModelChoice): Promise<string | null> {
  const answer = await ask(folder, { method: "verify", version, ...(held && { held }) }, 55_000, signal);
  return answer?.problem === null ? null : typeof answer?.problem === "string" ? answer.problem : "The selected job room changed.";
}

/** Desktop waits for this socket to close after the proxy has observed its abort. */
export async function leasePaidLogin(folder: string, version: string) {
  const epoch = paidSelectionEpoch(folder);
  const token = await readToken(folder);
  if (!token || !validLoginVersion(version)) throw new Error("Missing room login.");
  const stop = new AbortController();
  const socket = connect(join(folder, JOB_KEYS_SOCKET));
  const close = () => { stop.abort(); socket.destroy(); };
  await new Promise<void>((resolve, reject) => {
    let line = "";
    const ended = () => { clearTimeout(timer); close(); reject(new Error("The room login changed.")); };
    const timer = setTimeout(ended, 5000);
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(JSON.stringify({token, method: "lease", version}) + "\n"));
    socket.on("error", ended);
    socket.on("end", ended);
    socket.on("close", ended);
    socket.on("data", (chunk: string) => {
      line += chunk;
      if (line === "ready\n") { clearTimeout(timer); resolve(); }
      else if (line.includes("\n") || line.length > 32) ended();
    });
  });
  return { signal: stop.signal, current: () => !stop.signal.aborted && paidLoginCurrent(folder, version, epoch), close };
}

/** Tell Desktop a job's model call was refused for its key, so Market says which key the seller's jobs need. */
export async function reportKeyFailure(roomDir: string, provider: string, timeoutMs = 5_000): Promise<boolean> {
  if (!/^[a-z0-9-]{1,40}$/.test(provider)) return false;
  return (await ask(dirname(roomDir), { method: "keyFailed", provider }, timeoutMs)) != null;
}
