// The model and effort the seller's agents do paid jobs with, as the person chose them (Settings > Market, or a chat).
//
// They stand in a file of their own beside the login envelope (`paidAgent.ts`). The login and its epoch stay as they
// are, so a new choice stops no job in hand: the next job uses it, and a job under way keeps the one it was taken for
// (`claimChoice` in jobRoom/connected/claimSpend.ts). Only Desktop writes the file. The job room's program and the wallet
// read it: the wallet goes by `first` (what the first call can cost) and `ms` (how long a job may take).
//
// A file that cannot be read, or a model that is gone, is no choice (null): no paid job starts, and Settings asks for one
// again (`CHOOSE_MODEL_AGAIN`). Never another model by itself.
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  firstCall, isPaidModelChoice, jobTime, listedProvider, modelsFor, PAID_EFFORTS, reviewedModels, startingModels,
  type PaidEffort, type PaidModel, type PaidModelChoice,
} from "../../shared/paidModels.js";
import { isPaidRoomAgent, paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { leastEffort, paidJobMs } from "../../shared/paidAgent.js";
import { tokenTag, validLoginVersion } from "./paidAgent.js";

export const PAID_MODELS_FILE = ".paid-agent-models.json";
/** The choice the last check before a claim proved, with the login it proved it for. */
const CHECKED_FILE = ".paid-agent-checked-model.json";
const MAX_BYTES = 64 * 1024;

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const effortOf = (value: unknown): value is PaidEffort => PAID_EFFORTS.includes(value as PaidEffort);

/** A small regular file of this user, never through a link. Undefined: there is none. Null: it is something else. */
export function readOwnFile(path: string): string | null | undefined {
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT" ? undefined : null; }
  try {
    const stat = fstatSync(fd), uid = process.getuid?.();
    return stat.isFile() && stat.size <= MAX_BYTES && (uid === undefined || stat.uid === uid) ? readFileSync(fd, "utf8") : null;
  } catch { return null; }
  finally { closeSync(fd); }
}

function replaceFile(folder: string, name: string, data: object): void {
  mkdirSync(folder, { mode: 0o700, recursive: true });
  const path = join(folder, name), temp = path + "." + randomUUID();
  try {
    writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, path);
  } finally { rmSync(temp, { force: true }); }
  if (process.platform === "win32") return;
  const fd = openSync(folder, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

interface Saved { readonly agents: Readonly<Record<string, unknown>>; readonly core?: unknown }
/** Undefined: nobody chose yet. Null: the file cannot be read. */
function readSaved(folder: string): Saved | null | undefined {
  const text = readOwnFile(join(folder, PAID_MODELS_FILE));
  if (text == null) return text;
  try {
    const data: unknown = JSON.parse(text);
    if (!record(data) || data.version !== 1 || !record(data.agents) || Object.keys(data).some(key => !["version", "agents", "core"].includes(key))) return null;
    return { agents: data.agents, ...("core" in data && { core: data.core }) };
  } catch { return null; }
}

const effortMs = (effort: PaidEffort | undefined): number => jobTime({ effort } as PaidModelChoice);
/** The longest a paid job may take, whatever the choice. */
export const LONGEST_JOB_MS = Math.max(...PAID_EFFORTS.map(effortMs));
/**
 * How much longer than a job the login has to last that the check before its claim finds: the claim has to land before the
 * job starts, and the wallet counts two minutes for the delivery (agenc-wallet `DELIVERY_MS`).
 */
export const AROUND_JOB_MS = 3 * 60_000;

/**
 * One agent's entry as it is written, for the wallet too: the choice, what the first call of a job can cost, what that of a
 * later round can (at the model's least effort, see `roundChoice`), and the job's time.
 */
export const paidModelEntry = (agent: PaidRoomAgent, choice: PaidModelChoice) => ({
  model: choice.model, ...(choice.effort !== undefined && { effort: choice.effort }),
  first: firstCall(agent, choice), least: firstCall(agent, leastEffort(choice)), ms: paidJobMs(agent, choice),
});

/**
 * A stored entry as it counts now, or null when it is no choice any more. Where the models stand in our own code the
 * stored id is looked up there, so a corrected price counts at once. OpenCode's and Nous's stored facts count until
 * their list was read again.
 */
export function storedChoice(agent: PaidRoomAgent, entry: unknown): PaidModelChoice | null {
  if (!record(entry) || !record(entry.model)) return null;
  const { model: { id }, effort } = entry;
  const model = listedProvider(agent) ? entry.model : modelsFor(agent).find(row => row.id === id);
  const choice = { model, ...(effort !== undefined && { effort }) };
  return isPaidModelChoice(choice) ? choice : null;
}

/** What this agent does paid jobs with now. Null: the person has to choose again. */
export function paidModelChoice(folder: string, agent: PaidRoomAgent): PaidModelChoice | null {
  const saved = readSaved(folder);
  if (saved === null) return null;
  return saved === undefined || !(agent in saved.agents) ? startingModels[agent] : storedChoice(agent, saved.agents[agent]);
}

/** The effort of AgenC's own paid jobs. Undefined: what its model does by itself. Null: the person has to choose again. */
export function paidCoreEffort(folder: string): PaidEffort | null | undefined {
  const saved = readSaved(folder);
  if (saved == null || saved.core === undefined) return saved === null ? null : undefined;
  return record(saved.core) && effortOf(saved.core.effort) ? saved.core.effort : null;
}

/** What a change starts from. A file nobody can read says nothing about any agent, so each of them has to be chosen again. */
const forChange = (folder: string): Saved => {
  const saved = readSaved(folder);
  return saved === null ? { agents: Object.fromEntries(Object.keys(paidRoomAgents).map(id => [id, null])), core: null } : saved ?? { agents: {} };
};
const save = (folder: string, saved: Saved): void => replaceFile(folder, PAID_MODELS_FILE, { version: 1, ...saved });

export function savePaidModelChoice(folder: string, agent: PaidRoomAgent, choice: PaidModelChoice): void {
  if (!isPaidRoomAgent(agent) || !isPaidModelChoice(choice)) throw new Error("This is no model for paid jobs.");
  const saved = forChange(folder);
  save(folder, { ...saved, agents: { ...saved.agents, [agent]: paidModelEntry(agent, choice) } });
}

/** `undefined` leaves the effort to the model. */
export function savePaidCoreEffort(folder: string, effort: PaidEffort | undefined): void {
  if (effort !== undefined && !effortOf(effort)) throw new Error("This is no effort for paid jobs.");
  const { agents } = forChange(folder);
  save(folder, { agents, ...(effort !== undefined && { core: { effort, ms: effortMs(effort) } }) });
}

/**
 * What Hermes Agent starts with, by its saved login: Nous Portal's model, or on a DeepSeek key the model the person's own
 * Hermes uses there. Null: the login cannot be read now.
 */
export function startingHermes(login: { readonly provider: string; readonly model: string } | null): PaidModelChoice | null {
  if (login?.provider !== "deepseek") return login === null ? null : startingModels.hermes;
  const rows: readonly PaidModel[] = reviewedModels.deepseek;
  // Hermes knows the small model by older names too, at the same price.
  const model = rows.find(row => row.id === login.model) ?? { ...startingModels.dsh.model, id: login.model };
  return { model, ...(model.effort !== undefined && { effort: model.effort }) };
}

/**
 * What the wallet goes by has to stand in the file: the agent chosen for paid jobs with the model it starts with until
 * the person chooses, and every entry with the price and the time this version counts. For each start, for a new agent,
 * and after `listed` (the list of one agent's provider, just read) said what its models cost now. What cannot be read, or
 * is gone, stays as it is, for the person to choose again. `starting`: null when it is not known yet, and then nothing is written
 * for the agent.
 */
export function settlePaidModels(folder: string, chosen: PaidAgentChoice, listed?: { readonly agent: PaidRoomAgent; readonly models: readonly PaidModel[] },
  starting: PaidModelChoice | null = chosen === "core" ? null : startingModels[chosen]): void {
  const saved = readSaved(folder);
  if (saved === null) return;
  const agents: Record<string, unknown> = { ...saved?.agents };
  if (chosen !== "core" && starting !== null && !(chosen in agents)) agents[chosen] = starting;
  for (const [id, entry] of Object.entries(agents)) {
    if (!isPaidRoomAgent(id)) continue;
    let choice = storedChoice(id, entry);
    if (choice !== null && listed?.agent === id && listed.models.length > 0) {
      const { model, effort } = choice, now = listed.models.find(row => row.id === model.id);
      choice = storedChoice(id, { model: now ?? null, effort });
      // The list no longer has it, or not at that effort.
      if (choice === null) agents[id] = null;
    }
    if (choice !== null) agents[id] = paidModelEntry(id, choice);
  }
  const next = { agents, ...(saved?.core !== undefined && { core: saved.core }) };
  if (JSON.stringify(next) !== JSON.stringify(saved ?? { agents: {} })) save(folder, next);
}

/** A Google grant is renewed within its saved login, so its job may get another token than its check had. */
const loginTag = (folder: string, agent: PaidRoomAgent, token: string): string => agent === "antigravity-business" ? "" : tokenTag(folder, token, agent);

/** Keep what the check before a claim proved for this login, in place of an earlier one. The claim's job runs exactly this. */
export function keepCheckedChoice(folder: string, version: string, agent: PaidRoomAgent, choice: PaidModelChoice, token: string): void {
  if (!validLoginVersion(version) || !isPaidModelChoice(choice)) throw new Error("This is no model for paid jobs.");
  replaceFile(folder, CHECKED_FILE, { version, agent, login: loginTag(folder, agent, token), model: choice.model, ...(choice.effort !== undefined && { effort: choice.effort }) });
}

/** What the last check proved for this login, or null when it proved nothing for it. */
export function checkedChoice(folder: string, version: string, agent: PaidRoomAgent, token: string): PaidModelChoice | null {
  try {
    const kept: unknown = JSON.parse(readOwnFile(join(folder, CHECKED_FILE)) ?? "null");
    return validLoginVersion(version) && record(kept) && kept.version === version && kept.agent === agent && kept.login === loginTag(folder, agent, token)
      ? storedChoice(agent, kept) : null;
  } catch { return null; }
}
