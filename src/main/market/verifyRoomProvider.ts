import { CHOOSE_MODEL_AGAIN, isCodexChoice, LOGIN_LACKS_MODEL, MODEL_NOT_IN_ACCOUNT, MODEL_UNCHECKED, roomLoginRecord, roomLoginWords } from "../../shared/paidAgent.js";
import { listedProvider, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import type { ModelRoomAgent, PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { hostHarnessOf, keepProviderAdmission, markPaidAgentRefused, paidLoginCurrent, paidSelectionEpoch, paidTokenMatches, parkPaidEntitlement } from "./paidAgent.js";
import { keepCheckedChoice, paidModelChoice, settlePaidModels } from "./paidModelChoice.js";
import { listedModels } from "./paidModelLists.js";
import { decodeHermesCredential } from "./jobRoom/acp/hermesJob.js";
import { verifyAcpLogin } from "./jobRoom/acp/verification.js";
import { CODEX_LOGIN_CHANGED, codexCheckEnd, codexCheckHeld, ROOM_CHANGED } from "./jobRoom/checkLease.js";
import { checkCodexKey, checkCodexPlan } from "./jobRoom/connected/codex/responses.js";

import { checkClaudeLogin } from "./jobRoom/connected/provider.js";
import { providerFetch } from "./jobRoom/connected/upstream.js";
import { RoomUnavailable } from "./jobRoom/room.js";

type ReadRoomLogin = () => Promise<{ id: PaidRoomAgent; version?: string; token: string | null } | undefined>;
type Send = typeof fetch | undefined;

/** How each provider is asked about a login and the chosen model, with the account's own login and free of charge. */
const claude: (token: string, signal: AbortSignal, send: Send, choice: PaidModelChoice) => ReturnType<typeof checkClaudeLogin> = checkClaudeLogin;
const codexKey: (token: string, signal: AbortSignal, onRefusal: () => void, send: Send, choice: PaidModelChoice) => Promise<unknown> = checkCodexKey;
const codexPlan: (token: string, signal: AbortSignal, onRefusal: () => void, send: Send, choice: PaidModelChoice) => Promise<unknown> = checkCodexPlan;
const others: (id: ModelRoomAgent, token: string, send: Send, lease: { signal: AbortSignal; current: () => boolean }, choice: PaidModelChoice) =>
  ReturnType<typeof verifyAcpLogin> = verifyAcpLogin;

/** The longest a choice waits for the provider's word: a plan's test request may take 30 s. */
const ASK_MS = 45_000;

/**
 * A model chosen in Settings or in a chat, asked about with the account's own login before it is saved. Null when the
 * account can use it, else what to say. Nothing is kept and no login is marked refused: the check before a claim does that.
 */
export async function modelProblem(id: PaidRoomAgent, token: string, choice: PaidModelChoice, send: typeof fetch = providerFetch): Promise<string | null> {
  // How the provider answered the last request, whatever its check makes of it. 0: it did not.
  let status = 0;
  const watched: typeof fetch = async (...args) => { status = 0; const response = await send(...args); status = response.status; return response; };
  const signal = AbortSignal.timeout(ASK_MS);
  let refused = false, passed = false;
  try {
    if (isCodexChoice(id)) {
      const model = await (id === "codex-plan" ? codexPlan : codexKey)(token, signal, () => { refused = true; }, watched, choice);
      if (typeof model === "string" && model !== choice.model.id) return MODEL_NOT_IN_ACCOUNT;
      passed = !refused;
    } else {
      const result = id === "claude-code" ? await claude(token, signal, watched, choice)
        : await others(id, token, watched, { signal, current: () => !signal.aborted }, choice);
      if (result === "missing-entitlement" || result === "no-model") return MODEL_NOT_IN_ACCOUNT;
      refused = result === "refused";
      passed = result === "ok";
    }
  } catch { /* Said below: a provider's own words can hold the login. */ }
  if (passed) return null;
  if (refused) return roomLoginWords({ code: hostHarnessOf(id) || id === "antigravity-business" || id === "dsh" ? "sign-in" : "replace", agent: id });
  return status === 0 || status === 401 || status === 403 || status === 429 || status >= 500 ? MODEL_UNCHECKED : MODEL_NOT_IN_ACCOUNT;
}

const same = (a: PaidModelChoice | null, b: PaidModelChoice): boolean => JSON.stringify(a) === JSON.stringify(b);

const price = ({ rates, long }: PaidModel): string => JSON.stringify([rates, long]);
/**
 * OpenCode and Nous Portal change their prices, and a chosen model is stored with the ones it had then. Their public list is
 * read once a day (`listedModels`). True when the model costs something else now, which is written down for the next check.
 */
async function repriced(folder: string, id: PaidRoomAgent, { model }: PaidModelChoice, token: string, send: Send): Promise<boolean> {
  // A Hermes on a DeepSeek key has nothing to do with the portal's list.
  if (listedProvider(id) === null || (id === "hermes" && decodeHermesCredential(token)?.profile.provider !== "nous")) return false;
  const now = (await listedModels(id, folder, send)).find(row => row.id === model.id);
  if (now === undefined || price(now) === price(model)) return false;
  settlePaidModels(folder, id, { agent: id, models: [now] });
  return true;
}

/** Claude can rotate its token during a check without changing the saved generation. */
export async function checkClaudeAdmission(folder: string, generation: string, token: string, signal: AbortSignal, readLogin: ReadRoomLogin, choice: PaidModelChoice, send?: typeof fetch) {
  const epoch = paidSelectionEpoch(folder);
  const result = await claude(token, signal, send, choice);
  signal.throwIfAborted();
  const latest = await readLogin();
  signal.throwIfAborted();
  if (latest?.id !== "claude-code" || latest.version !== generation || latest.token !== token ||
      !paidLoginCurrent(folder, generation, epoch, token) || !paidTokenMatches(folder, generation, token)) throw new RoomUnavailable(ROOM_CHANGED);
  if (result === "ok") keepProviderAdmission(folder, generation, token);
  return result;
}

/**
 * Only fixed provider routes are checked, with the model and effort the seller chose. The room receives the outcome, and
 * what was proved is kept for the claim's job (`keepCheckedChoice`). `held`: what a job in hand was taken for, which is asked
 * about before its next round, and says nothing about the next job.
 */
export async function verifyRoomProvider(folder: string, id: PaidRoomAgent, generation: string, token: string, stop: AbortSignal, readLogin: ReadRoomLogin, send?: typeof fetch, held?: PaidModelChoice) {
  const epoch = paidSelectionEpoch(folder);
  const lease = { signal: stop, current: () => !stop.aborted && paidLoginCurrent(folder, generation, epoch, token) };
  if (!lease.current()) return isCodexChoice(id) ? CODEX_LOGIN_CHANGED : ROOM_CHANGED;
  const choice = held ?? paidModelChoice(folder, id);
  if (choice === null) return CHOOSE_MODEL_AGAIN;
  // The wallet counted this claim at the old price: it is not made, and the next one goes by the new price.
  if (!held && await repriced(folder, id, choice, token, send)) return ROOM_CHANGED;
  const refused = () => markPaidAgentRefused(folder, generation, token, undefined, id);
  if (isCodexChoice(id)) {
    let denied = false;
    let problem: string | null = null;
    const onRefusal = () => { denied = true; };
    try {
      const model = await (id === "codex-plan" ? codexPlan : codexKey)(token, stop, onRefusal, send, choice);
      // The plan's own catalog names the model the plan would run: any other than the chosen one is none.
      if (typeof model === "string" && model !== choice.model.id) problem = LOGIN_LACKS_MODEL;
    } catch (error) { problem = codexCheckEnd(error, lease).reason; }
    stop.throwIfAborted();
    const latest = await readLogin();
    codexCheckHeld(lease);
    if (latest?.id !== id || latest.version !== generation || latest.token !== token ||
        !paidTokenMatches(folder, generation, token)) return CODEX_LOGIN_CHANGED;
    if (denied) refused();
    if (problem) return problem;
    if (id === "codex-api") keepProviderAdmission(folder, generation, token);
  } else if (id === "claude-code") {
    const result = await checkClaudeAdmission(folder, generation, token, stop, readLogin, choice, send);
    if (!lease.current()) return ROOM_CHANGED;
    if (result === "refused") {
      refused();
      return roomLoginRecord({ code: "sign-in", agent: id });
    }
    if (result === "no-model") return LOGIN_LACKS_MODEL;
    if (result !== "ok") return "The provider could not verify this login and model.";
  } else {
    const result = await others(id, token, send, lease, choice);
    if (!lease.current()) return ROOM_CHANGED;
    if (result === "missing-entitlement") {
      if (!held) parkPaidEntitlement(folder, generation, id);
      return LOGIN_LACKS_MODEL;
    }
    if (result === "refused") refused();
    if (result !== "ok") return "The provider could not verify this login and model.";
  }
  // Another choice made meanwhile was not checked: the next check is about that one.
  if (!held && !same(paidModelChoice(folder, id), choice)) return ROOM_CHANGED;
  keepCheckedChoice(folder, generation, id, choice, token);
  return null;
}
