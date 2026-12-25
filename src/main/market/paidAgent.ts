import { LoginRefused, RenewalNotRun, type HostLogin, type HostLoginCredential, type HostLoginId } from "./hostLogin/types.js";
import { isClaudeAccountId } from "./hostLogin/claude.js";
import { dropLegacyLoginHomes } from "./hostLogin/home.js";
import { businessAgent, decodeBusinessGrant, readBusinessGrant } from "./jobRoom/acp/businessGrant.js";
import { paidAgentProviders, paidRoomAgents, isPaidRoomAgent, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { roomLoginWords, type RoomLoginCode, type RoomLoginReason } from "../../shared/paidAgent.js";
import { isPiRoomAgent } from "../../shared/piRoomAgents.js";
import { piApiKey } from "./jobRoom/pi/profiles.js";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import type { Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import type { SecretSealer } from "./marketSecrets.js";

/** The paid-job agents that use the seller's own login on this computer, and the harness that reads it. */
export const hostHarnessOf = (id: unknown): HostLoginId | null => id === "codex-plan" ? "codex" : id === "claude-code" ? "claude" : null;
const HOST_NAME: Record<HostLoginId, string> = { claude: "Claude Code", codex: "Codex", agy: "Antigravity" };

/**
 * Claude Code renews its own login only in the login's last 5 minutes: its credential check is
 * `now + 300000 >= expiresAt` (Claude Code 2.1.331), and `claude auth status --json`, the renewal Desktop runs, does
 * nothing earlier. Desktop asks the room's login to last as long as a job may run (`paidJobMs`: 13 minutes up to medium
 * effort, two hours at max), so from that long before the login ends until Claude Code's last 5 minutes no renewal can
 * give it one that lasts: paid jobs wait,
 * and the room is told so in plain words (`RoomLoginProblem`). Codex renews whenever asked (`refreshToken: true`).
 */
export const CLAUDE_RENEWS_IN_LAST_MS = 5 * 60_000;

export const CLAUDE_CHOOSE_AGAIN = "Select Core, then choose Claude Code again to confirm your account.";
/** The two lines a refused Antigravity business grant keeps in its refusal file (`keepRefusalLine`). */
export const ANTIGRAVITY_CHOOSE_AGAIN = "Choose Antigravity business again in Settings > Market.";
export const ANTIGRAVITY_ACCOUNT_CHANGED = "The Google account changed. Choose Antigravity business again in Settings > Market.";

/**
 * Why the room gets no login now: one code of the closed set (`RoomLoginCode`), never a provider's, program's or
 * file's words. `until`: when a wait ends by itself (the agent's own program renews the login then).
 */
export class RoomLoginProblem extends Error {
  constructor(message: string, readonly code: RoomLoginCode, readonly until?: number) { super(message); }
}
/** The code for a renewal that ended in `error`: a refusal asks for the agent's own sign-in, a renewal that did not run waits. */
function renewalCode(error: unknown): RoomLoginCode {
  if (error instanceof RenewalNotRun) return "wait";
  if (error instanceof LoginRefused) return error.signIn ? "sign-in" : "refused";
  return "not-renewed";
}

// Only this selection marker is sealed. A dsh key is never passed to the sealer or the login cache.
const DSH_MARKER = JSON.stringify({ kind: "own-key", agent: "dsh" });
export const PAID_AGENT_FILE = ".paid-agent.json";
/** The pasted keys kept for agents chosen before, one file each. */
export const SAVED_ROOM_LOGINS = ".paid-room-logins";
export const ROOM_AGENT_ONLY = "room-agent";
export const validRoomToken = (v: unknown): v is string =>
  typeof v === "string" && /^[A-Za-z0-9._~-]{16,8192}$/.test(v);
export const validLoginVersion = (v: unknown): v is string => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const staging = /^\.paid-agent(?:\.json|-models\.json|-checked-model\.json|-salt|-claim\.[a-f0-9]{64}\.[a-f0-9]{64})\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}(?:\.cache)?$/;
const PAID_AGENT_EPOCH = PAID_AGENT_FILE + ".epoch";
const unresolved = ".paid-agent-denied.unidentified";
const refusal = (version: string) => ".paid-agent-refused." + version;

function syncFolder(folder: string) {
  if (process.platform === "win32") return;
  const fd = openSync(folder, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function storedSlot(folder: string, path = join(folder, PAID_AGENT_FILE)) {
  const saved = JSON.parse(readFileSync(path, "utf8"));
  if (!isPaidRoomAgent(saved.agent) || typeof saved.sealed !== "string") throw new Error("Invalid room login.");
  const version = saved.version;
  if (!validLoginVersion(version)) throw new Error("Invalid room login.");
  return { id: saved.agent as PaidRoomAgent, sealed: saved.sealed as string, version, validUntil: saved.validUntil as unknown, tag: validLoginVersion(saved.tag) ? saved.tag : undefined,
    verifiedClaudeTag: validLoginVersion(saved.verifiedClaudeTag) ? saved.verifiedClaudeTag : undefined, source: saved.source === "own" ? "own" as const : undefined };
}
function advanceEpoch(folder: string) {
  // The wallet reads only this public generation. A partial write also invalidates admission.
  writeFileSync(join(folder, PAID_AGENT_EPOCH), randomUUID(), { mode: 0o600, flush: true });
}
function boundRefusal(folder: string, tag: string) {
  const prefix = ".paid-agent-claim." + tag + ".";
  return readdirSync(folder).some(name => {
    if (!name.startsWith(prefix) || !validLoginVersion(name.slice(prefix.length))) return false;
    const marker = readFileSync(join(folder,name),"utf8");
    if (!isAbsolute(marker) || !/[/\\\\](?:-1|[0-2])\.refused$/.test(marker)) return true;
    if (!existsSync(marker)) return false;
    const refused = readFileSync(marker, "utf8");
    return !validLoginVersion(refused) || refused === tag;
  });
}

// Register the claim's refusal marker before its proxy can authenticate.
// This lookup keeps a denial effective even if only the claim write reached disk.
export function bindPaidClaim(folder: string, token: string, round: string, agent: PaidRoomAgent = "claude-code") {
  if (!isAbsolute(round) || !/[/\\\\](?:-1|[0-2])$/.test(round)) throw new Error("Invalid claim round.");
  const tag = tokenTag(folder,token,agent);
  const marker = round + ".refused";
  const id = createHash("sha256").update(marker).digest("hex");
  const index = join(folder,".paid-agent-claim." + tag + "." + id);
  const temporary = index + "." + randomUUID();
  try {
    writeFileSync(temporary, marker, {flag:"wx",mode:0o600,flush:true});
    try { linkSync(temporary, index); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readFileSync(index, "utf8") !== marker)
        throw new Error("Invalid claim credential binding.", {cause:error});
    }
  } finally { rmSync(temporary, {force:true}); }
  syncFolder(folder);
}
export function paidSelectionEpoch(folder: string) {
  const path = join(folder, PAID_AGENT_EPOCH);
  // Looked at before it is opened, and opened without following a link or blocking: a named pipe there would hold the
  // reader, the main process with Core chosen (review of 0.1.24). Anything but a small regular file is an epoch nobody
  // holds, so nothing that names an epoch matches it.
  let before;
  try { before = lstatSync(path); } catch { return "legacy"; }
  if (!before.isFile() || before.size > 1024) return "unreadable:" + randomUUID();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const info = fstatSync(fd);
    return info.isFile() && info.ino === before.ino && info.size <= 1024 ? readFileSync(fd, "utf8") : "unreadable:" + randomUUID();
  } finally { closeSync(fd); }
}

/**
 * Whether the selection's epoch is one Desktop wrote, or none yet. Anything else (a partial write, a pipe) holds no
 * login: a lease on it could never match, so a job claimed on it could never run (review of 0.1.24). The wallet takes
 * the same ones.
 */
export function selectionEpochValid(folder: string): boolean {
  try { const epoch = paidSelectionEpoch(folder); return epoch === "legacy" || /^[0-9a-f-]{36}$/.test(epoch); }
  catch { return false; }
}

function codexCredentialRefused(folder: string, slot: ReturnType<typeof storedSlot>) {
  if (slot.id !== "codex-plan" || !slot.tag) return false;
  return existsSync(join(folder, refusal(slot.version) + "." + slot.tag)) ||
    existsSync(join(folder, ".paid-agent-denied." + slot.tag)) || boundRefusal(folder, slot.tag);
}

function slotGenerationCurrent(folder: string, slot: ReturnType<typeof storedSlot>, version: string, epoch?: string) {
  if (slot.version !== version || (epoch !== undefined && epoch !== paidSelectionEpoch(folder)) ||
      existsSync(join(folder, ".paid-agent-clearing")) || existsSync(join(folder, unresolved)) ||
      existsSync(join(folder, refusal(version)))) return false;
  const entitlement = join(folder, ".paid-agent-entitlement." + slot.id + "." + version);
  if (!existsSync(entitlement)) return true;
  const retryAt = Number(readFileSync(entitlement, "utf8"));
  return Number.isSafeInteger(retryAt) && Date.now() >= retryAt;
}

export function paidLoginCurrent(folder: string, version: string, epoch?: string, token?: string): boolean {
  try {
    const slot = storedSlot(folder);
    if (token && hostHarnessOf(slot.id)) {
      const tag = tokenTag(folder, token, slot.id);
      if (existsSync(join(folder, ".paid-agent-denied." + tag)) || boundRefusal(folder, tag)) return false;
    }
    if (!slotGenerationCurrent(folder, slot, version, epoch) || !slot.tag) return false;
    return !existsSync(join(folder, refusal(version) + "." + slot.tag)) && !existsSync(join(folder,".paid-agent-denied."+slot.tag)) && !boundRefusal(folder,slot.tag);
  } catch { return false; }
}

/** A host login can rotate tokens without changing its generation. Admission covers only the token checked. */
export function paidTokenMatches(folder: string, version: string, token: string): boolean {
  try {
    const slot = storedSlot(folder);
    return slot.version === version && slot.tag === tokenTag(folder, token, slot.id);
  } catch { return false; }
}

// The room check and the job start can run in different processes. Keep only the
// generation and the salted tag of the credential that passed the provider check.
const admissionFile = ".paid-agent-provider-admission";
export function keepProviderAdmission(folder: string, version: string, token: string) {
  const file = join(folder, admissionFile);
  const temp = file + "." + randomUUID();
  try {
    writeFileSync(temp, version + ":" + tokenTag(folder, token), { flag: "wx", mode: 0o600 });
    renameSync(temp, file);
  } finally { rmSync(temp, { force: true }); }
}

export function providerAdmissionMatches(folder: string, version: string, token: string): boolean {
  try {
    if (!paidLoginCurrent(folder, version, undefined, token) || !paidTokenMatches(folder, version, token)) return false;
    const fd = openSync(join(folder, admissionFile), constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const file = fstatSync(fd);
      const expected = version + ":" + tokenTag(folder, token);
      return file.isFile() && file.size === expected.length && readFileSync(fd, "utf8") === expected;
    } finally { closeSync(fd); }
  } catch { return false; }
}

// This is a temporary account permission result for one saved profile generation.
export function parkPaidEntitlement(folder: string, version: string, agent: PaidRoomAgent) {
  if (!validLoginVersion(version) || !isPaidRoomAgent(agent)) throw new Error("Invalid room login.");
  const marker = join(folder, ".paid-agent-entitlement." + agent + "." + version);
  const temp = marker + "." + randomUUID();
  try {
    writeFileSync(temp, String(Date.now() + 300000), {flag:"wx", mode:0o600, flush:true});
    renameSync(temp, marker);
    syncFolder(folder);
  } finally { rmSync(temp, {force:true}); }
}

/** Another model was chosen: that the account could not use the last one says nothing about this one. */
export function unparkPaidEntitlement(folder: string): void {
  try {
    const { id, version } = storedSlot(folder);
    rmSync(join(folder, ".paid-agent-entitlement." + id + "." + version), { force: true });
  } catch { /* No login is saved. */ }
}

export function tokenTag(folder: string, token: string, agent: PaidRoomAgent = "claude-code"): string {
  const secret = agent === businessAgent ? decodeBusinessGrant(token)?.access : token;
  if (!secret) throw new Error("Invalid room login.");
  const identity = agent === "claude-code" || agent === "codex-api" || agent === "codex-plan" ? secret : paidAgentProviders[agent] + "\0" + secret;
  const file = join(folder, ".paid-agent-salt");
  if (!existsSync(file)) {
    const temp = file + "." + randomUUID();
    try {
      writeFileSync(temp, randomBytes(32), { mode: 0o600, flag: "wx", flush: true });
      try { linkSync(temp, file); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    } finally { rmSync(temp, { force: true }); }
  }
  return createHash("sha256").update(readFileSync(file)).update(identity).digest("hex");
}

// A late rejection from an old job can only revoke the login it used.
export function markPaidAgentRefused(folder: string, version: string, token?: string, claimRound?: string, agent: PaidRoomAgent = "claude-code"): void {
  if (!validLoginVersion(version)) throw new Error("Unknown room login.");
  const tag = validRoomToken(token) ? tokenTag(folder, token, agent) : undefined;
  // A crash must leave the credential refused before a new generation can be observed.
  if (tag) {
    if (claimRound) {
      writeFileSync(claimRound + ".refused",tag,{mode:0o600,flush:true});
      syncFolder(dirname(claimRound));
    }
    writeFileSync(join(folder, ".paid-agent-denied." + tag), "", { mode: 0o600, flush: true });
    syncFolder(folder);
  }
  if (agent === "codex-plan" && tag) {
    // The host can replace its credential without changing this generation.
    writeFileSync(join(folder, refusal(version) + "." + tag), "", { mode: 0o600, flush: true });
    syncFolder(folder);
    return;
  }
  try {
    const slot = storedSlot(folder);
    if (hostHarnessOf(slot.id) && slot.version === version && tag && slot.tag && slot.tag !== tag) return;
    if (slot.version === version || (tag && slot.tag === tag)) {
      if (slot.tag && slot.tag !== tag) writeFileSync(join(folder, ".paid-agent-denied." + slot.tag), "", { mode: 0o600, flush: true });
      syncFolder(folder);
    }
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  writeFileSync(join(folder, refusal(version)), "", { mode: 0o600, flush: true });
  syncFolder(folder);
  advanceEpoch(folder);
  syncFolder(folder);
}

/**
 * Which saved login a room's check was about, as its kept result says (`keepRoomCheckResult`): the chosen agent and
 * its saved generation, or Core. A new choice, or choosing the agent again, is a new scope. Core has no generation of
 * its own: each time it is chosen is one, the selection's epoch then, so a check from an earlier Core choice says
 * nothing of this one (review of 0.1.24).
 */
export function paidRoomScope(folder: string): string {
  try { const slot = storedSlot(folder); return slot.id + ":" + slot.version; }
  catch {
    if (existsSync(join(folder, PAID_AGENT_FILE))) return "unreadable";
    let epoch: string;
    try { epoch = paidSelectionEpoch(folder); } catch { epoch = "unreadable"; }
    return "core:" + createHash("sha256").update(epoch).digest("hex").slice(0, 16);
  }
}

export function paidAgentChoice(folder: string): PaidAgentChoice {
  if (!existsSync(join(folder, PAID_AGENT_FILE))) return "core";
  try { return storedSlot(folder).id; }
  catch { return "claude-code"; }
}

/** What the sealed slot keeps for a host login: who signed in, never a token. */
export interface HostLoginMarker { kind: "host-login"; harness: HostLoginId; subject: string }
/** A legacy Claude marker without a UUID keeps its selection until the seller picks again. */
function markerSubject(value: unknown, harness: HostLoginId): string | null | undefined {
  const marker = value as Partial<HostLoginMarker> | null;
  if (marker?.kind !== "host-login" || marker.harness !== harness) return undefined;
  if (harness === "claude") return isClaudeAccountId(marker.subject) ? marker.subject : null;
  return typeof marker.subject === "string" && marker.subject.length > 0 ? marker.subject : undefined;
}
/** Whether `value` is what this saved choice says it holds: its agent's marker, or the token its tag was made from. */
export function slotHolds(folder: string, slot: { readonly agent?: unknown; readonly tag?: unknown }, value: string): boolean {
  const { agent, tag } = slot;
  if (!isPaidRoomAgent(agent)) return false;
  if (agent === "dsh") return value === DSH_MARKER;
  try {
    const harness = hostHarnessOf(agent);
    if (harness) return markerSubject(JSON.parse(value), harness) !== undefined;
    const token: unknown = agent === "codex-api" ? value : (JSON.parse(value) as { token?: unknown }).token;
    // A choice saved before there were tags has none.
    return validRoomToken(token) && (tag === undefined || tag === tokenTag(folder, token, agent));
  } catch { return false; }
}
export type HostLogins = Partial<Record<HostLoginId, HostLogin>>;

/** An agent's own API key on this computer, read when a job starts. */
export type OwnKeys = Partial<Record<PaidRoomAgent, () => string | null | Promise<string | null>>>;

/**
 * How long the key door waits for the login before it answers the room's check before a claim (`doorLogin`): the whole
 * answer, the read of the agent's own store (a Mac's Keychain can be slow) and any renewal, under the room's own wait
 * for the door (10 s, `readJobKeys`), while Claude Code's renewal may take 30 s. Past it the check is told the login is
 * being renewed, and the work goes on by itself: what it brings (a renewed login, a new Antigravity grant, a refusal) is
 * saved for the next check, for every agent (review of 0.1.24). A claimed job's start is not held to it: it waits for
 * the login as 0.1.23 did, within the room's own 10 s.
 */
export const DOOR_RENEWAL_WAIT_MS = 7_000;

/** `work`, or `RenewalNotRun` once `waitMs` passed: the work goes on by itself and saves what it brings for the next ask. */
function within<T>(work: Promise<T>, waitMs: number): Promise<T> {
  // How the work ends after the answer is the next ask's: what it saved then (a login, a refusal) is read then.
  work.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new RenewalNotRun("The login is still being renewed.")), waitMs); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function paidAgentStore(folder: string, sealer: SecretSealer, logins: HostLogins = {}, ownKeys: OwnKeys = {},
  options: {
    readonly doorRenewalWaitMs?: number;
    /** When the sealer may be used first (Electron's ready event). Without it, at once. */
    readonly ready?: Promise<unknown>;
  } = {}) {
  const path = join(folder, PAID_AGENT_FILE);
  const savedKeys = join(folder, SAVED_ROOM_LOGINS);
  const active = new Map<Socket, { version: string; epoch: string; closed: Promise<void> }>();
  function revokeStale() {
    const closing: Promise<void>[] = [];
    for (const [socket, lease] of active) {
      if (paidLoginCurrent(folder, lease.version, lease.epoch)) continue;
      socket.write("stop\n");
      closing.push(lease.closed);
    }
    if (!closing.length) return;
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("A job proxy has not stopped.")), 5000);
      Promise.all(closing).then(() => { clearTimeout(timer); resolve(); });
    });
  }
  const clearing = join(folder, ".paid-agent-clearing");
  const renewing = new Map<HostLoginId, {version:string; abort:AbortController; promise:Promise<HostLoginCredential>}>();
  const cleanups = new Set<Promise<void>>();
  function finishClear() {
    rmSync(join(folder, admissionFile), { force: true });
    rmSync(savedKeys, {recursive:true, force:true});
    dropLegacyLoginHomes(folder);
    cancelRenewals(["claude","codex","agy"]);
    syncFolder(folder);
    if (existsSync(path)) advanceEpoch(folder);
    rmSync(path, {force:true});
    syncFolder(folder);
    recover(true);
    rmSync(clearing, {force:true});
    syncFolder(folder);
  }
  function recover(clearRefusals = false) {
    if (!existsSync(folder)) return;
    for (const name of readdirSync(folder)) {
      if (staging.test(name) || (clearRefusals && /^\.paid-agent-refused\.[0-9a-f]{64}$/.test(name)))
        rmSync(join(folder, name), { force: true });
    }
  }
  if (existsSync(clearing) || (!existsSync(path) && existsSync(savedKeys))) finishClear();
  recover();
  // A test build that kept a private login home or a pasted setup token drops it here, silently.
  const hadPrivateHomes = existsSync(join(folder, ".host-logins"));
  dropLegacyLoginHomes(folder);
  // The login the last read brought, for the saved generation it was read for only (`roomLogin`).
  let lastLogin: { harness: HostLoginId; cred: HostLoginCredential; version: string } | undefined;
  // Why the room got no login the last time it asked, for Settings > Market (`loginProblem`). Kept in memory only: the
  // room's check keeps the same line for Settings, Home and Open jobs across restarts (`keepRoomCheckResult`).
  let problem: { version: string | undefined; sealed?: string; reason: RoomLoginReason; until?: number } | null = null;
  function readMarkerSubject(slot: ReturnType<typeof storedSlot>, harness: HostLoginId) {
    return markerSubject(JSON.parse(sealer.decryptString(Buffer.from(slot.sealed, "base64"))), harness);
  }
  // Only the marker is sealed. The token stays in the agent's own store and is read when a job needs it.
  function storedHost(agent: PaidRoomAgent) {
    const harness = hostHarnessOf(agent);
    if (!harness || !logins[harness] || !sealer.isEncryptionAvailable()) return null;
    try {
      const slot = storedSlot(folder);
      if (slot.id !== agent) return null;
      const subject = readMarkerSubject(slot, harness);
      return subject === undefined ? null : {subject, version:slot.version};
    } catch { return null; }
  }
  function hostSession(agent: PaidRoomAgent) {
    const saved = storedHost(agent);
    return saved?.subject && paidLoginCurrent(folder, saved.version) ? saved : null;
  }
  // A setup token saved by an earlier test build is not a login on this computer: drop it, silently.
  function dropLegacySlot() {
    if (!existsSync(path) || !sealer.isEncryptionAvailable()) return;
    let slot;
    try { slot = storedSlot(folder); } catch { return; }
    const harness = hostHarnessOf(slot.id);
    // A marker made from a login in a private home that was just deleted is a login of nobody now.
    const fromPrivateHome = hadPrivateHomes && (slot.id === "codex-plan" || slot.id === businessAgent);
    if (!harness && !fromPrivateHome) return;
    // One that does not open says nothing about what it holds, so the choice stays. With another key it can also open
    // to noise. 0.1.38 took both for a pasted token and deleted the person's choice (issue 56).
    let value: string;
    try { value = sealer.decryptString(Buffer.from(slot.sealed, "base64")); } catch { return; }
    if (!/^[\x20-\x7e]+$/.test(value)) return;
    if (harness && !fromPrivateHome) try { if (markerSubject(JSON.parse(value), harness) !== undefined) return; } catch { /* a pasted token is not a marker */ }
    writeFileSync(clearing,"",{mode:0o600,flush:true});
    syncFolder(folder);
    finishClear();
  }
  if (options.ready === undefined) dropLegacySlot();
  else void options.ready.then(dropLegacySlot).catch(() => { /* the next start tries again */ });
  // A login belongs to one harness. Another choice only stops AgenC using the others: nothing of the agents' own files is touched.
  function dropHomesExcept(keep?: HostLoginId) {
    const dropped = (["claude","codex","agy"] as const).filter(id => id !== keep);
    for (const id of dropped) if (lastLogin?.harness === id) lastLogin = undefined;
    cancelRenewals(dropped);
  }
  // A renewal that is still running when its login goes is stopped. A later change waits for its program to exit.
  function cancelRenewals(ids: readonly HostLoginId[]) {
    for (const id of ids) {
      const flight = renewing.get(id);
      if (!flight) continue;
      flight.abort.abort();
      const done = flight.promise.then(() => {}, () => {}).finally(() => cleanups.delete(done));
      cleanups.add(done);
    }
  }
  // What a change waits for: the proxies of the old login, and the end of any renewal it stopped.
  function settled() {
    const stale = revokeStale();
    return cleanups.size ? Promise.all([stale, ...cleanups]).then(() => {}) : stale;
  }
  function unseal(saved: ReturnType<typeof storedSlot>): string | null {
    const value = sealer.decryptString(Buffer.from(saved.sealed, "base64"));
    if (saved.id === "claude-code" || saved.id === "codex-api") return validRoomToken(value) ? value : null;
    const pair = JSON.parse(value);
    return pair.agent === saved.id && validRoomToken(pair.token) &&
      (!isPiRoomAgent(saved.id) || piApiKey(saved.id, pair.token)) &&
      (saved.id !== businessAgent || (typeof saved.validUntil === "number" && readBusinessGrant(pair.token)?.expires === saved.validUntil)) ? pair.token : null;
  }
  function savedToken(agent: PaidRoomAgent) {
    if (agent === "dsh" || agent === "codex-api" || hostHarnessOf(agent) || !sealer.isEncryptionAvailable()) return null;
    try {
      const slot = storedSlot(folder, join(savedKeys, agent));
      // An own key is never reused from the cache: it is read again from the agent's own entry.
      if (slot.id !== agent || !slot.tag || slot.source === "own" || existsSync(join(folder, refusal(slot.version))) ||
          existsSync(join(folder, ".paid-agent-denied." + slot.tag)) || boundRefusal(folder,slot.tag)) return null;
      const value = unseal(slot);
      if (!value) return null;
      const tag = tokenTag(folder,value,agent);
      return slot.tag !== tag || existsSync(join(folder,unresolved)) || existsSync(join(folder,".paid-agent-denied." + tag)) || boundRefusal(folder,tag) ? null : { value, slot };
    } catch { return null; }
  }
  function choice(): PaidAgentChoice {
    if (!existsSync(path)) return "core";
    try { return storedSlot(folder).id; } catch { return "claude-code"; }
  }
  function preserveRefusal() {
    let slot;
    try { slot = storedSlot(folder); } catch { return; }
    if (!existsSync(join(folder, refusal(slot.version)))) return;
    const marker = slot.tag ? ".paid-agent-denied." + slot.tag : unresolved;
    writeFileSync(join(folder, marker), "", { mode: 0o600, flush: true });
    syncFolder(folder);
  }
  function roomLogin() {
    try {
      const saved = storedSlot(folder);
      const {version} = saved;
      // dsh keys are supplied by freshLogin only, including after a restart.
      if (saved.id === "dsh") return { id: saved.id, version, token: null };
      let token = null;
      const harness = hostHarnessOf(saved.id);
      if (harness) {
        const cred = lastLogin?.harness === harness && lastLogin.version === version ? lastLogin.cred : undefined;
        const usable = !!cred && !!hostSession(saved.id) && cred.expires > Date.now() && saved.tag === tokenTag(folder, cred.access, saved.id);
        return {id:saved.id, version, token:usable ? cred.access : null, expires:usable ? cred.expires : undefined};
      }
      if (paidLoginCurrent(folder, version) && sealer.isEncryptionAvailable()) {
        const value = unseal(saved);
        if (validRoomToken(value) && saved.tag === tokenTag(folder,value,saved.id) && paidLoginCurrent(folder,version)) token = value;
      }
      return { id: saved.id, version, token };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT" && !existsSync(path)) return undefined;
      return { id: "claude-code" as const, token: null };
    }
  }
  function writeSlot(agent: PaidRoomAgent, value: string, token: string, rotatedVersion?: string, signedIn = false) {
    if (!sealer.isEncryptionAvailable())
      throw new Error("Unlock secure storage to save the job login.");
    mkdirSync(folder, { mode: 0o700, recursive: true });
    if (existsSync(path)) {
      preserveRefusal();
      let previous: string | undefined;
      try { const slot = storedSlot(folder); if (slot.id === agent) previous = sealer.decryptString(Buffer.from(slot.sealed, "base64")); }
      catch { /* A replacement can recover a damaged slot. */ }
      if (previous === value && !rotatedVersion && !signedIn) return revokeStale();
    }
    const tag = tokenTag(folder, token, agent);
    const temp = path + "." + randomUUID();
    try {
      const sealed = sealer.encryptString(value).toString("base64");
      const version = rotatedVersion ?? randomBytes(32).toString("hex");
      // Settings checked the selected account. A later rotation checks it again before this write.
      const verifiedClaudeTag = agent === "claude-code" ? tag : undefined;
      writeFileSync(temp, JSON.stringify({ agent, sealed, version, tag, verifiedClaudeTag, ...(agent === "dsh" && { source: "own" }) }), { mode: 0o600, flag: "wx", flush: true });
      if (agent === "claude-code") rmSync(join(folder, admissionFile), { force: true });
      if (!rotatedVersion) advanceEpoch(folder);
      renameSync(temp, path);
      syncFolder(folder);
    } finally {
      rmSync(temp, { force: true });
    }
    return revokeStale();
  }
  function saveHost(agent: "codex-plan" | "claude-code", cred: HostLoginCredential) {
    const harness = hostHarnessOf(agent)!;
    if (!logins[harness]) throw new Error(HOST_NAME[harness] + " sign-in is unavailable.");
    if (harness === "claude" && !isClaudeAccountId(cred.subject))
      throw new LoginRefused("Open Claude Code and sign in again so Desktop can identify the account.");
    if (existsSync(path)) {
      let previous;
      try { previous = storedSlot(folder); }
      catch { throw new Error("Select Core before replacing an unreadable job login."); }
      if (previous.id === agent && storedHost(agent)?.subject !== cred.subject)
        throw new Error("Select Core before connecting a different " + HOST_NAME[harness] + " account.");
    }
    dropHomesExcept(harness);
    lastLogin = undefined;
    problem = null;
    const marker: HostLoginMarker = {kind:"host-login", harness, subject:cred.subject};
    // A new sign-in always makes a new version, so it clears an earlier refusal.
    const written = writeSlot(agent, JSON.stringify(marker), cred.access, undefined, true);
    lastLogin = {harness, cred, version: storedSlot(folder).version};
    return written;
  }
  // One renewal at a time, through the official binary only.
  async function renewed(harness: HostLoginId, version: string) {
    const login = logins[harness]!;
    let flight = renewing.get(harness);
    // One flight per agent, whatever asks (a job, a version change, Settings). A stopped one is waited out first.
    if (flight?.abort.signal.aborted) { await flight.promise.then(() => {}, () => {}); flight = renewing.get(harness); }
    if (!flight) {
      const abort = new AbortController();
      flight = {version, abort, promise:login.renew(abort.signal)};
      renewing.set(harness, flight);
    }
    const mine = flight;
    try { return await mine.promise; } finally {
      if (renewing.get(harness) === mine) renewing.delete(harness);
    }
  }
  /** Settings' check joins the same single flight as a job's renewal. */
  function renewHost(harness: HostLoginId, signal?: AbortSignal) {
    if (!logins[harness]) throw new Error(HOST_NAME[harness] + " sign-in is unavailable.");
    const flight = renewed(harness, "settings");
    return signal ? new Promise<HostLoginCredential>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(new LoginRefused("The " + HOST_NAME[harness] + " renewal was cancelled.")), {once:true});
      flight.then(resolve, reject);
    }) : flight;
  }
  // When signing in cannot help (an unreadable store, a missing tool), the refusal file keeps the login's own line, so a restart shows it too.
  function keepRefusalLine(version: string, error: LoginRefused) {
    if (!error.signIn) writeFileSync(join(folder, refusal(version)), error.message, {mode:0o600, flush:true});
  }
  // The earning view polls this flag. Decrypt a changed marker once to identify legacy slots.
  let checkedClaudeMarker: { sealed: string; needsSelection: boolean } | undefined;
  function needsClaudeSelection(slot: ReturnType<typeof storedSlot>) {
    if (slot.id !== "claude-code") return false;
    if (slot.sealed !== checkedClaudeMarker?.sealed) {
      if (!sealer.isEncryptionAvailable()) return false;
      checkedClaudeMarker = { sealed: slot.sealed, needsSelection: readMarkerSubject(slot, "claude") === null };
    }
    return checkedClaudeMarker.needsSelection;
  }
  /** The line a refused login left in its refusal file, or null when signing in again can help. */
  function refusedLine(agent: PaidRoomAgent): string | null {
    try {
      const slot = storedSlot(folder);
      if (slot.id !== agent) return null;
      if (needsClaudeSelection(slot)) return CLAUDE_CHOOSE_AGAIN;
      const line = readFileSync(join(folder, refusal(slot.version)), "utf8").trim();
      return line.length > 0 && line.length < 300 ? line : null;
    } catch { return null; }
  }
  // The earning view polls this too: one opening for each saved text.
  let checkedSlot: { sealed: string; locked: boolean } | undefined;
  /**
   * The saved choice is there and secure storage works, but what the choice holds does not open: another key sealed it
   * (issue 56). An agent's own key is no such case: it is read again from the agent when a job asks (`freshLogin`).
   */
  function locked(): boolean {
    let slot;
    try { slot = storedSlot(folder); } catch { return false; }
    if ((slot.source === "own" && slot.id !== "dsh") || !sealer.isEncryptionAvailable()) return false;
    if (slot.sealed !== checkedSlot?.sealed) {
      let holds = false;
      try { holds = slotHolds(folder, { agent: slot.id, tag: slot.tag }, sealer.decryptString(Buffer.from(slot.sealed, "base64"))); }
      catch { /* it does not open */ }
      checkedSlot = { sealed: slot.sealed, locked: !holds };
    }
    return checkedSlot.locked;
  }
  /** True when this agent's saved own login was refused and only a new sign-in clears it. */
  function refusedHost(agent: PaidRoomAgent) {
    try {
      const slot = storedSlot(folder);
      return slot.id === agent && (existsSync(join(folder, refusal(slot.version))) || codexCredentialRefused(folder, slot) || needsClaudeSelection(slot));
    } catch { return false; }
  }
  // The slot itself says whether its key came from the agent's own entry (one atomic file, written with the key).
  const ownMarked = (slot: ReturnType<typeof storedSlot>) => slot.source === "own";
  function isOwnKey(agent: PaidRoomAgent) {
    try { const slot = storedSlot(folder); return slot.id === agent && slot.source === "own"; } catch { return false; }
  }
  /** Whether the saved generation `version` is still the one chosen. */
  function chosen(version: string) {
    try { return storedSlot(folder).version === version; } catch { return false; }
  }
  async function freshLogin(lifetimeMs = 0) {
    let slot;
    try { slot = storedSlot(folder); } catch { return roomLogin(); }
    const harness = hostHarnessOf(slot.id);
    if (harness && logins[harness]) return freshHost(slot, harness, lifetimeMs);
    if (slot.id === "dsh") {
      const { id, version } = slot;
      if (!ownMarked(slot) || !sealer.isEncryptionAvailable() ||
          sealer.decryptString(Buffer.from(slot.sealed, "base64")) !== DSH_MARKER) return roomLogin();
      const epoch = paidSelectionEpoch(folder);
      const key = await ownKeys.dsh?.();
      if (!validRoomToken(key)) throw new RoomLoginProblem("No dsh key.", "no-key");
      if (!chosen(version) || paidSelectionEpoch(folder) !== epoch)
        throw new RoomLoginProblem("The login changed while it was read.", "unknown");
      if (!paidTokenMatches(folder, version, key)) {
        // A rotation invalidates any admission or lease for the former key.
        await methods.saveOwn(id, key);
        throw new RoomLoginProblem("The dsh login changed. Try again.", "unknown");
      }
      return { id, version, token: paidLoginCurrent(folder, version, epoch) ? key : null };
    }
    const own = ownKeys[slot.id];
    // Only a key that was saved from the agent's own entry follows that entry. A pasted key is the seller's own paste.
    if (own && ownMarked(slot)) {
      // The agent's own key is read when the job starts. A changed key becomes a new generation; a removed one ends the login.
      const key = await own();
      if (!key) throw new RoomLoginProblem(paidRoomAgents[slot.id] + " has no key on this computer.", "no-key");
      let current: string | null = null;
      try { current = unseal(slot); } catch { /* unreadable: replace it */ }
      // The room may have had its answer already (`within`): only the saved generation still chosen follows its entry.
      if (current !== key && chosen(slot.version)) await methods.saveOwn(slot.id, key);
    }
    if (slot.id === businessAgent && logins.agy) return freshBusiness(slot, lifetimeMs);
    return roomLogin();
  }
  const near = (expires: number, lifetimeMs: number) => expires - Date.now() <= Math.max(0, lifetimeMs) + 15_000;
  async function freshHost(slot: ReturnType<typeof storedSlot>, harness: HostLoginId, lifetimeMs: number) {
    const recovering = codexCredentialRefused(folder, slot);
    const saved = recovering ? storedHost(slot.id) : hostSession(slot.id);
    if (!saved?.subject) return roomLogin();
    const name = HOST_NAME[harness];
    const epoch = paidSelectionEpoch(folder);
    const unchanged = () => {
      try {
        const current = storedSlot(folder);
        return current.tag === slot.tag && slotGenerationCurrent(folder, current, saved.version, epoch);
      } catch { return false; }
    };
    try {
      const login = logins[harness]!;
      let cred = await login.current();
      if (!cred || near(cred.expires, lifetimeMs)) cred = await renewed(harness, saved.version);
      if (cred.subject !== saved.subject) throw new LoginRefused("The renewed " + name + " account did not match.");
      const tag = tokenTag(folder, cred.access, slot.id);
      const rotated = tag !== slot.tag;
      const checkAccount = harness === "claude" && (rotated || tag !== slot.verifiedClaudeTag);
      const replacedRefusal = recovering && rotated;
      if (unchanged() && (paidLoginCurrent(folder, saved.version) || replacedRefusal)) {
        if (checkAccount) {
          // The UUID in Claude's preferences can lag behind its credential store.
          if (!login.verifyIdentity) throw new RenewalNotRun("Desktop could not check the Claude account.");
          await login.verifyIdentity(cred, AbortSignal.timeout(10_000));
          if (!unchanged() || !paidLoginCurrent(folder, saved.version, epoch, cred.access))
            throw new RenewalNotRun("The Claude login changed. Check again.");
        }
        if (rotated || checkAccount)
          await writeSlot(slot.id, JSON.stringify({kind:"host-login", harness, subject:saved.subject}), cred.access, saved.version);
        lastLogin = {harness, cred, version: saved.version};
      }
    } catch (error) {
      if (error instanceof LoginRefused && unchanged() && paidLoginCurrent(folder, saved.version)) {
        const old = lastLogin?.harness === harness && lastLogin.version === saved.version ? lastLogin.cred.access : undefined;
        markPaidAgentRefused(folder, saved.version, old, undefined, slot.id);
        if (!old) writeFileSync(join(folder, refusal(saved.version)), "", { mode: 0o600, flush: true });
        keepRefusalLine(saved.version, error);
      }
      throw new RoomLoginProblem(name + " could not renew this login.", renewalCode(error));
    }
    const login = roomLogin();
    const left = (login?.expires ?? 0) - Date.now();
    if (login?.id === slot.id && left < lifetimeMs) {
      // Claude Code renews only in its login's last minutes: until then no renewal can make this one last the job's
      // time, and the room waits for that renewal instead of being refused without a reason (0.1.24, a tester's PC).
      if (harness === "claude" && login.token && left > 0) {
        const until = login.expires! - CLAUDE_RENEWS_IN_LAST_MS;
        throw new RoomLoginProblem("The " + name + " login ends before this job can finish.", "wait", until > Date.now() ? until : undefined);
      }
      throw new RoomLoginProblem("The " + name + " login ends before this job can finish.", "ends");
    }
    return login;
  }
  /** The project of Desktop's own saved business grant (never agy's item), when Antigravity business is the saved choice. */
  function savedBusinessProject(): string | null {
    try {
      const slot = storedSlot(folder);
      return slot.id === businessAgent ? decodeBusinessGrant(businessToken(slot))?.project ?? null : null;
    } catch { return null; }
  }
  function businessToken(slot: ReturnType<typeof storedSlot>): string {
    return JSON.parse(sealer.decryptString(Buffer.from(slot.sealed,"base64"))).token;
  }
  // The grant keeps the seller's project. Only the bearer comes from the Antigravity login.
  async function freshBusiness(slot: ReturnType<typeof storedSlot>, lifetimeMs: number) {
    const current = roomLogin();
    let grant;
    try { grant = decodeBusinessGrant(businessToken(slot)); } catch { grant = null; }
    if (!grant || !paidLoginCurrent(folder, slot.version)) return current;
    if (!near(grant.expires, lifetimeMs)) return current;
    try {
      // A grant made before it kept its account cannot be checked: choosing Antigravity business again makes one that can.
      if (!grant.subject) throw new LoginRefused(ANTIGRAVITY_CHOOSE_AGAIN, false);
      const cred = await renewed("agy", slot.version);
      if (cred.subject !== grant.subject) throw new LoginRefused(ANTIGRAVITY_ACCOUNT_CHANGED, false);
      const token = "vertex." + Buffer.from(JSON.stringify({project:grant.project, access:cred.access, expires:cred.expires, subject:grant.subject})).toString("base64url");
      if (!readBusinessGrant(token)) throw new LoginRefused("Antigravity login expired.");
      if (paidLoginCurrent(folder, slot.version)) rotateBusiness(token, slot.version);
    } catch (error) {
      if (error instanceof LoginRefused && paidLoginCurrent(folder, slot.version))
        { markPaidAgentRefused(folder, slot.version, businessToken(slot), undefined, businessAgent); keepRefusalLine(slot.version, error); }
      throw new RoomLoginProblem("Antigravity could not renew this login.", renewalCode(error));
    }
    // Its program can hand back the login it has for as long as that lasts. The first check after its end gets a new one.
    const ends = decodeBusinessGrant(businessToken(storedSlot(folder)))?.expires ?? 0;
    if (ends > Date.now() && ends - Date.now() < lifetimeMs)
      throw new RoomLoginProblem("The Antigravity login ends before this job can finish.", "wait", ends);
    return roomLogin();
  }
  /** Why a login that was read gave no token: a refused own login asks for its sign-in (or says Settings says why), a pasted one for a new one. */
  function refusedCode(agent: PaidRoomAgent): RoomLoginCode {
    if (agent === "dsh") return "sign-in";
    if (hostHarnessOf(agent) || agent === businessAgent) return refusedLine(agent) === null ? "sign-in" : "refused";
    return isOwnKey(agent) ? "unknown" : "replace";
  }
  /** Desktop's own storage is why there is no login: it cannot be used now, or what the choice holds does not open. */
  const storageFails = (): boolean => !sealer.isEncryptionAvailable() || locked();
  /**
   * What the key door hands a room (`serveJobKeys`): the login, or none with why as one code of the closed set
   * (`RoomLoginReason`), never an error the door would turn into a bare refusal and never words read from a file.
   * 0.1.24 (a tester's PC, 08:35): a Claude Code login with 12 minutes left threw inside the door, and the room's check
   * could only say "The selected agent needs its job room login." while nothing in Market said why. Core (no slot) is
   * undefined, as before.
   */
  async function doorLogin(lifetimeMs = 0, check = false): Promise<{ id: PaidRoomAgent; version?: string; ready?: boolean; token: string | null; expires?: number; reason?: RoomLoginReason } | undefined> {
    let slot: ReturnType<typeof storedSlot> | undefined;
    try { slot = storedSlot(folder); } catch { slot = undefined; }
    try {
      if (slot && !selectionEpochValid(folder)) throw new RoomLoginProblem("The selection's epoch is not one Desktop wrote.", "unknown");
      // The check before a claim never waits longer than the room waits for the door, the read of the agent's own store
      // included: a login still being read or renewed is a wait, said at once, and what that work brings is saved for the
      // next ask (`within`). Only a read that ended answers: never a login an earlier read brought.
      const work = freshLogin(lifetimeMs);
      const login = await (check ? within(work, options.doorRenewalWaitMs ?? DOOR_RENEWAL_WAIT_MS) : work);
      // Only the saved generation this ask started with: a login another choice saved meanwhile (another account, another
      // agent) is not this ask's (review of 0.1.24: a room that asked before a switch got the new account's login).
      if (login && (login.id !== slot?.id || login.version !== slot?.version))
        throw new RoomLoginProblem("The login changed while it was read.", "unknown");
      if (!login || login.token) {
        problem = null;
        return check && login ? { id: login.id, version: login.version, ready: true, token: null } : login;
      }
      const reason: RoomLoginReason = { code: storageFails() ? "storage" : login.version === undefined ? "unknown" : refusedCode(login.id), agent: login.id };
      problem = { version: login.version, sealed: slot?.sealed, reason };
      return { ...login, reason };
    } catch (error) {
      const id = slot?.id ?? "claude-code";
      const known = error instanceof RoomLoginProblem;
      const code: RoomLoginCode = known && error.code !== "unknown" ? error.code : error instanceof RenewalNotRun ? "wait"
        : slot && storageFails() ? "storage" : "unknown";
      const reason: RoomLoginReason = { code, agent: id, ...(known && error.until !== undefined && { at: error.until }) };
      problem = { version: slot?.version, sealed: slot?.sealed, reason, ...(code === "wait" && { until: (known ? error.until : undefined) ?? Date.now() }) };
      return { id, ...(slot && { version: slot.version }), token: null, reason };
    }
  }
  /** Why the room got no login the last time it asked, in words made here, while that still says what is next for the login chosen now. */
  function loginProblem(): string | null {
    const known = problem;
    if (known === null) return null;
    let slot;
    try { slot = storedSlot(folder); } catch { return null; }
    // Sealed again, it is a login that opened or was renewed since.
    if (known.version !== undefined && (slot.version !== known.version || slot.sealed !== known.sealed)) return null;
    // A wait ends by itself once the agent's own program renews the login (or tries again): the next check gets it.
    if (known.until !== undefined && Date.now() >= known.until + 60_000) return null;
    return roomLoginWords(known.reason);
  }
  function rotateBusiness(token: string, version: string) {
    const tag = tokenTag(folder, token, businessAgent);
    const sealed = sealer.encryptString(JSON.stringify({agent:businessAgent, token})).toString("base64");
    const body = JSON.stringify({agent:businessAgent, sealed, version, tag, validUntil:readBusinessGrant(token)?.expires});
    for (const file of [join(savedKeys, businessAgent), path]) {
      const temp = file + "." + randomUUID();
      try { writeFileSync(temp, body, {mode:0o600, flag:"wx", flush:true}); renameSync(temp, file); }
      finally { rmSync(temp, {force:true}); }
    }
    syncFolder(folder);
  }
  const methods = {
    choice,
    hasSaved: (id: PaidRoomAgent) => !!savedToken(id),
    saveHost, hostSession, freshLogin, doorLogin, loginProblem, locked, renewHost, refusedHost, refusedLine, savedBusinessProject,
    /** Follow the agent's own entry. For dsh, persist only a selection and the salted admission tag. */
    saveOwn(agent: PaidRoomAgent, key: string) {
      if (agent !== "dsh") return methods.save(agent, key, "own");
      if (!validRoomToken(key) || !ownKeys.dsh) throw new Error("Check your dsh login.");
      problem = null;
      dropHomesExcept();
      return writeSlot(agent, DSH_MARKER, key, undefined, true);
    },
    isOwnKey,
    savePlan: (cred: HostLoginCredential) => saveHost("codex-plan", cred),
    planSession: () => hostSession("codex-plan"),
    roomLogin,
    lease(socket: Socket, version: string) {
      if (!paidLoginCurrent(folder, version)) throw new Error("The room login changed.");
      const closed = new Promise<void>(resolve => socket.once("close", () => { active.delete(socket); resolve(); }));
      active.set(socket, { version, epoch: paidSelectionEpoch(folder), closed });
    },
    credential: () => roomLogin()?.token ?? null,
    save(agent: unknown, token: unknown, source?: "own") {
      if (agent === "dsh") throw new Error("Paid jobs use your dsh login.");
      problem = null;
      if (agent === "core") {
        if (existsSync(folder)) {
          preserveRefusal();
          writeFileSync(clearing,"",{mode:0o600,flush:true});
          syncFolder(folder);
          finishClear();
        }
        return settled();
      }
      const cached = isPaidRoomAgent(agent) ? savedToken(agent) : null;
      if (token === undefined) token = cached?.value;
      if (!isPaidRoomAgent(agent) || hostHarnessOf(agent) || !validRoomToken(token) ||
          (isPiRoomAgent(agent) && !piApiKey(agent, token)) || (agent === businessAgent && !readBusinessGrant(token)))
        throw new Error(agent === "claude-code" || agent === "codex-api" ? "Enter a valid job login." : "Enter the agent credential.");
      if (!sealer.isEncryptionAvailable())
        throw new Error("Unlock secure storage to save this login.");
      mkdirSync(folder, { mode: 0o700, recursive: true });
      dropHomesExcept(agent === businessAgent ? "agy" : undefined);
      const tag = tokenTag(folder, token, agent);
      if (existsSync(path)) {
        preserveRefusal();
        let previous: string | undefined;
        try {
          const prior = storedSlot(folder);
          if (prior.id === agent && prior.source === source && (agent !== businessAgent || unseal(prior) === token)) previous = prior.tag;
        } catch { /* A new slot replaces an unreadable one. */ }
        if (previous === tag) return revokeStale();
      }
      const legacy = tokenTag(folder, token);
      if (legacy !== tag && (existsSync(join(folder,".paid-agent-denied." + legacy)) || boundRefusal(folder,legacy))) {
        writeFileSync(join(folder,".paid-agent-denied." + tag),"",{mode:0o600,flush:true});
        syncFolder(folder);
      }
      const temp = path + "." + randomUUID();
      try {
        const sealed = sealer.encryptString(agent === "claude-code" || agent === "codex-api" ? token : JSON.stringify({agent,token})).toString("base64");
        const version = cached?.value === token ? cached.slot.version : randomBytes(32).toString("hex");
        const validUntil = agent === businessAgent ? readBusinessGrant(token)?.expires : undefined;
        writeFileSync(temp, JSON.stringify({ agent, sealed, version, tag, validUntil, ...(source && { source }) }), { mode: 0o600, flag: "wx", flush: true });
        if (agent !== "claude-code" && agent !== "codex-api") {
          mkdirSync(savedKeys, {mode:0o700,recursive:true});
          const cache = join(savedKeys,agent);
          const pending = temp + ".cache";
          try { linkSync(temp,pending); renameSync(pending,cache); syncFolder(savedKeys); }
          finally { rmSync(pending,{force:true}); }
        }
        advanceEpoch(folder);
        renameSync(temp, path);
        syncFolder(folder);
      } finally {
        rmSync(temp, { force: true });
      }
      return settled();
    },
  };
  return methods;
}
