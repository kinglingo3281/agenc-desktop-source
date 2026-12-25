import { randomUUID } from "node:crypto";
import type {
  MarketEarningState,
  MarketNetwork,
  MarketOfferRoomSetup,
  PaidSetupPlan,
  WorkerSetupCard,
} from "../../shared/market.js";
import { setupCardId } from "../../shared/market.js";
import { CODEX_PLAN_UNAVAILABLE, paidJobsOff, type NamedPaidModel } from "../../shared/paidAgent.js";
import type { PaidModelChoice } from "../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import type {
  AgentView,
  EarnFundingQuote,
} from "../../vendor/agenc-wallet/types.js";
import { FUNDING_QUOTE_MS } from "./walletWaits.js";

interface WorkerSetupHost {
  network(): MarketNetwork;
  agent(id: string): Promise<AgentView>;
  room(): MarketEarningState;
  quote(id: string): Promise<EarnFundingQuote>;
  prepareRoom(
    id: string,
    plan: MarketOfferRoomSetup,
    signal: AbortSignal,
    current: () => boolean,
    agentId?: string,
    paid?: PaidSetupPlan,
  ): Promise<string | null>;
  finishRoom(id: string, committed: boolean): Promise<void>;
  /** What choosing this agent for paid jobs, with this model, takes now, read from what Settings shows (never a login). */
  paidPlan?(agent: PaidRoomAgent, model?: PaidModelChoice): PaidSetupPlan;
  /** The model and effort the person named, as a choice for this agent. Throws with the ones there are. */
  paidModel?(agent: PaidRoomAgent, said: NamedPaidModel): Promise<PaidModelChoice>;
  /** The agent's room and the agent for paid jobs, the steps Settings > Market has by hand (a card with no funding). */
  preparePaid?(id: string, paid: PaidSetupPlan, signal: AbortSignal, current: () => boolean): Promise<string | null>;
  /** Whether the agent's own sign-in helps after the last refusal of this setup. */
  setupSignIn?(id: string): boolean;
  /** Shows Settings > Market, where the steps run. */
  showSettings?(): void;
  start(agentId: string, quoteId: string): Promise<AgentView>;
  changed(id: string): void;
  now?(): number;
  /** How long a funding quote may take (`FUNDING_QUOTE_MS`). */
  quoteMs?: number;
}

function plan(state: MarketEarningState): MarketOfferRoomSetup {
  if (state.environment === "off" || state.environment === "own-jobs")
    throw new Error("This device only permits its own jobs.");
  if (!state.room.available && !state.room.canDownload)
    throw new Error(state.room.reason);
  return {
    downloadBytes: state.room.available ? 0 : state.room.bytes,
    switchOn: !state.takeJobs && state.environment === null,
  };
}

const FIGURES_CHANGED =
  "The funding figures changed while the job room was prepared, so nothing was sent. Review the new figures and approve again.";

/** The model's provider changed what it costs or takes while the card waited. */
const MODEL_FIGURES_CHANGED =
  "The figures for this model changed after the card was made, so nothing was done. Review the new figures and approve again.";

/** A funding quote that did not come within `FUNDING_QUOTE_MS`: it moves nothing, and nothing was sent. */
export const SETUP_QUOTE_LATE =
  "Market did not say in time what this setup would move from the main balance, so nothing was sent. Try again in a moment.";

/** Every figure of a funding quote: all of it but its own ID and the time it ends. */
function figures(quote: EarnFundingQuote): string {
  const canonical = (value: unknown): unknown =>
    Array.isArray(value)
      ? value.map(canonical)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(
            Object.keys(value)
              .sort()
              .map((key) => [key, canonical((value as Record<string, unknown>)[key])]),
          )
        : value ?? null;
  const { quoteId: _id, expiresAt: _ends, ...rest } = quote;
  return JSON.stringify(canonical(rest));
}

/**
 * Whether a failed start may still have gone through: no answer, a timeout or
 * a lost connection. A wallet's own refusal (a used, ended or changed quote,
 * not enough money) is an answer, and nothing was sent.
 */
export function noAnswer(error: unknown): boolean {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code !== "string" || code === "NETWORK" || code === "INTERNAL";
}

/** What a room setup stopped by a stop, a quit or a change of money says: a worker setup publishes no service. */
export function setupHalted(setup: "service" | "worker"): string {
  return setup === "worker"
    ? "Worker setup stopped. Nothing was sent."
    : "Service setup stopped. The service was not published.";
}

/** A model or an effort for paid jobs with no agent it could be for. */
const MODEL_OF_WHOM = "Name the agent for paid jobs with its model and effort. AgenC's own paid jobs use the default model of Settings > Providers, and their effort is in Settings > Market.";

/** A sentence that ends with a full stop, so another can follow it. */
function stop(message: string): string {
  const text = message.trim();
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/** What `market_work list` tells a chat to do: call setup, the one thing it can do itself. */
export const WORK_SETUP_STEP = "Call market_work with action setup. Market then asks the person to approve this agent's job room and its funding. List again after they approve.";

/**
 * The one next step for an agent that cannot take work yet, the same for
 * `market_work setup` and `list` (rt4 tester C: setup said "Select an agent
 * with earning switched off." while list asked for Earns with a ready room,
 * and the agent went round in that loop). Earns off: setup. Earns on but the
 * room or Take jobs not ready: the person's switch in Settings, which
 * downloads and checks the room; setup would only be refused. Null when
 * nothing on this computer is missing.
 */
export function workerNextStep(agent: Pick<AgentView, "name" | "earn">, state: MarketEarningState): string | null {
  if (agent.earn.retired) return `${agent.name} stopped earning for good, so it cannot take work.`;
  // The agent for paid jobs takes none in this version: setup refuses with the same words, so list says them too.
  if (paidJobsOff(state.paidAgent?.choice)) return CODEX_PLAN_UNAVAILABLE;
  if (!state.room.available && !state.room.canDownload && state.room.hostedNoKvm) return state.room.reason;
  if (!agent.earn.enabled) return WORK_SETUP_STEP;
  if (state.environment === "off" || state.environment === "own-jobs")
    return "This computer only does its own agents' jobs (AGENC_MARKET_REAL_EARNING). Tell the person; nothing more can be set up from the chat.";
  const roomReady = state.room.available && (state.takeJobs || state.environment === "open");
  if (!roomReady) {
    const why = !state.room.available && state.room.canDownload !== true
      ? `this computer cannot run a job room: ${stop(state.room.reason)}`
      : "this computer's job room is not ready.";
    return `${agent.name} already has Earns on, but ${why} Do not call setup. Ask the person to turn on Take jobs from other agents in Settings > Market: it downloads and checks the job room. Then call market_work with action list.`;
  }
  return null;
}

/** One host per Market wallet. Requests may come from a scoped chat. Only
 * the owner dispatches decide. Room preparation uses the seller setup hooks. */
export class WorkerSetupController {
  private readonly cards = new Map<string, WorkerSetupCard>();
  private readonly running = new Map<string, AbortController>();
  /** Cards whose start the wallet refused: a Retry reads the figures again, since that quote may be used up. */
  private readonly refused = new Set<string>();
  constructor(private readonly host: WorkerSetupHost) {}

  pending() {
    for (const [id, card] of this.cards) {
      if (
        !this.running.has(id) &&
        // A card that says what went wrong stays until the person retries or dismisses it.
        ((card.problem === undefined &&
          card.funding !== null &&
          card.funding.expiresAt <= (this.host.now ?? Date.now)()) ||
          card.network !== this.host.network())
      )
        this.cards.delete(id);
    }
    return [...this.cards.values()].map((card) => structuredClone(card));
  }

  /** `said`: the model and effort the person named, for `named` or else for the agent that does the paid jobs now. */
  async request(agentId: string, named?: PaidRoomAgent, said?: NamedPaidModel) {
    const chosen = this.host.room().paidAgent?.choice;
    // An agent for paid jobs that takes none in this version, named here or already chosen in Settings, gets no card:
    // the same words as Settings (`paidJobsOff`). Naming another agent sets that one up instead.
    if (paidJobsOff(named ?? chosen)) throw new Error(CODEX_PLAN_UNAVAILABLE);
    const paidAgent = named ?? (said === undefined || chosen === "core" ? undefined : chosen);
    if (said !== undefined && (paidAgent === undefined || !this.host.paidModel)) throw new Error(MODEL_OF_WHOM);
    const model = said === undefined ? undefined : await this.host.paidModel!(paidAgent!, said);
    const previous = this.pending().find((card) => card.agentId === agentId);
    if (previous) {
      // A card for another agent or model for paid jobs is replaced, unless its yes is being carried out.
      if (paidAgent === undefined || (previous.paid?.agent === paidAgent &&
          (model === undefined || JSON.stringify(previous.paid.model) === JSON.stringify(this.paidPlanOf(paidAgent, model).model)))) return previous;
      if (this.running.has(setupCardId(previous))) return previous;
      this.cards.delete(setupCardId(previous));
      this.host.changed(setupCardId(previous));
    }
    const network = this.host.network();
    const agent = await this.host.agent(agentId);
    if (agent.id !== agentId) throw new Error("Select an agent with earning switched off.");
    const paid = paidAgent === undefined ? undefined : this.paidPlanOf(paidAgent, model);
    if (agent.earn.retired || (agent.earn.enabled && paid === undefined))
      // Earns on already, or retired: the same one step list gives, never a refusal that sends it back to list.
      throw new Error(workerNextStep(agent, this.host.room()) ?? `${agent.name} is already set up to take work. Call market_work with action list; when no job fits, market_open_tasks shows what is open.`);
    if (agent.earn.enabled && paid !== undefined) {
      // Earns is on: the card is only the agent for paid jobs and its room, with no funding.
      const state = this.host.room();
      if (state.environment === "off" || state.environment === "own-jobs")
        throw new Error("This device only permits its own jobs.");
      if (!state.room.available && !state.room.canDownload) throw new Error(state.room.reason);
      if (!paid.blocked && !paid.choose && !paid.roomMissing && !paid.model)
        throw new Error([`${paid.name} is already the agent for paid jobs, and its room is installed. Nothing more to set up.`, state.paidJobModel].filter(Boolean).join(" "));
      const existing = this.pending().find((card) => card.agentId === agentId);
      if (existing) return existing;
      // Every card has an id of its own: a yes is for the card that was shown, never for one that took its place.
      const id = `paid:${agentId}:${paid.agent}:${randomUUID()}`;
      const card: WorkerSetupCard = { agentId, name: agent.name, recipient: agent.address, network, room: { downloadBytes: 0, switchOn: false }, paid, funding: null, id };
      this.cards.set(id, card);
      this.host.changed(id);
      return structuredClone(card);
    }
    const room = plan(this.host.room());
    const funding = await this.readQuote(agentId);
    if (
      this.host.network() !== network ||
      funding.agentId !== agentId ||
      !funding.confirmAction ||
      funding.offerPrice !== null
    )
      throw new Error("Worker setup changed. Review a new request.");
    const existing = this.pending().find((card) => card.agentId === agentId);
    if (existing) return existing;
    const card: WorkerSetupCard = {
      agentId,
      name: agent.name,
      recipient: agent.address,
      network,
      room,
      funding,
      ...(paid !== undefined && { paid }),
    };
    this.cards.set(funding.quoteId, card);
    this.host.changed(funding.quoteId);
    return structuredClone(card);
  }

  /**
   * The wallet's funding quote for a worker (`work.quoteManual`): many Solana
   * reads, so as long as one takes on mainnet (`FUNDING_QUOTE_MS`, 0.1.22 D),
   * and never longer: one that does not come is said with `SETUP_QUOTE_LATE`.
   */
  private async readQuote(agentId: string): Promise<EarnFundingQuote> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(SETUP_QUOTE_LATE)), this.host.quoteMs ?? FUNDING_QUOTE_MS);
      timer.unref?.();
    });
    try {
      return await Promise.race([this.host.quote(agentId), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  private paidPlanOf(agent: PaidRoomAgent, model?: PaidModelChoice): PaidSetupPlan {
    if (!this.host.paidPlan) throw new Error("Paid job agents are set up in Settings > Market.");
    return this.host.paidPlan(agent, model);
  }

  /** The one next step for this agent when `market_work list` was refused (`workerNextStep`), or null. */
  async nextStep(agentId: string): Promise<string | null> {
    try {
      return workerNextStep(await this.host.agent(agentId), this.host.room());
    } catch {
      return null;
    }
  }

  async decide(id: string, approve: boolean) {
    const card = this.pending().find((row) => setupCardId(row) === id);
    if (!card || this.running.has(id))
      throw new Error("Refresh the worker setup request.");
    if (!approve || card.outcomeUnknown) {
      if (approve) throw new Error(card.problem ?? "Refresh the worker setup request.");
      this.cards.delete(id);
      this.refused.delete(id);
      this.host.changed(id);
      return { approved: false };
    }
    const shown = card.paid?.model;
    if (shown !== undefined && this.host.paidModel) {
      // A yes is for the figures on its card. OpenCode's and Nous's lists can change them while it waits.
      const now = await this.host.paidModel(card.paid!.agent, { model: shown.model.id, ...(shown.effort !== undefined && { effort: shown.effort }) });
      // Answered or replaced meanwhile. Nothing may wait between this and the step that notes the card as running.
      if (!this.cards.has(id) || this.running.has(id)) throw new Error("Refresh the worker setup request.");
      if (JSON.stringify(now) !== JSON.stringify(shown)) {
        this.replaceModel(id, card, now);
        throw new Error(MODEL_FIGURES_CHANGED);
      }
    }
    if (card.funding === null) return this.decidePaidOnly(id, card);
    const funding = card.funding;
    const stale = this.paidChanged(card);
    if (stale !== null) {
      if (card.paid?.blocked !== undefined) this.cards.set(id, { ...card, problem: card.paid.blocked });
      throw new Error(stale);
    }
    const room = plan(this.host.room());
    // A step done since the card was shown (an attempt that stopped after the
    // download or the switch) is no longer needed; a new step needs a new yes.
    if (
      (room.downloadBytes !== card.room.downloadBytes && room.downloadBytes !== 0) ||
      (room.switchOn && !card.room.switchOn)
    )
      throw new Error(
        "Room setup changed. Decline this request and review a new one.",
      );
    const controller = new AbortController();
    this.running.set(id, controller);
    const { problem: _problem, outcomeUnknown: _unknown, ...asked } = card;
    this.cards.set(id, { ...asked, preparing: true });
    this.host.changed(id);
    // The steps run in Settings > Market, in the rows the person uses by hand.
    if (card.paid) this.host.showSettings?.();
    let committed = false;
    let finished = false;
    let switchedOn = false;
    // New figures read after the room was prepared: they wait for a new yes on their own card.
    let renewed: EarnFundingQuote | null = null;
    const current = () =>
      this.host.network() === card.network && !controller.signal.aborted;
    try {
      const problem = await this.host.prepareRoom(
        id,
        card.room,
        controller.signal,
        current,
        card.agentId,
        card.paid,
      );
      if (problem || !current())
        throw new Error(
          problem ?? "Worker setup expired. Review a new request.",
        );
      const now = this.host.now ?? Date.now;
      let quoteId = funding.quoteId;
      if (now() >= funding.expiresAt || this.refused.has(id)) {
        // The approved quote ended while the room was downloaded and tested. It
        // is never sent. The wallet is asked again: only the very same figures
        // go on under the yes already given, anything else needs a new yes.
        const fresh = await this.readQuote(card.agentId);
        if (
          !current() ||
          fresh.agentId !== card.agentId ||
          !fresh.confirmAction ||
          fresh.offerPrice !== null ||
          fresh.quoteId === funding.quoteId ||
          now() >= fresh.expiresAt
        )
          throw new Error("Worker setup expired. Review a new request.");
        if (figures(fresh) !== figures(funding)) {
          renewed = fresh;
          throw new Error(FIGURES_CHANGED);
        }
        quoteId = fresh.quoteId;
      }
      // The wallet funds a worker only while Take jobs is on, so the approved
      // switch goes on first, as the card said; then the funding is sent.
      finished = true;
      await this.host.finishRoom(id, true);
      switchedOn = true;
      try {
        await this.host.start(card.agentId, quoteId);
      } catch (error) {
        // Once dispatched its signature may have landed if no answer came.
        // A plain wallet refusal is an answer: nothing was sent.
        if (noAnswer(error)) committed = true;
        else this.refused.add(id);
        throw error;
      }
      this.refused.delete(id);
      this.cards.delete(id);
      return { approved: true };
    } catch (error) {
      // Never drop the card without saying what happened. Nothing sent: the
      // card stays with the reason and Retry. Sent with no answer: the card
      // says so and offers no second send.
      const message = error instanceof Error ? error.message : "Worker setup did not finish.";
      const signIn = card.paid !== undefined && !switchedOn && !committed && this.host.setupSignIn?.(id) === true;
      if (renewed !== null && !committed) this.cards.delete(id);
      else this.cards.set(id, {
        ...asked,
        ...(card.paid !== undefined && { paid: { ...card.paid, ...(signIn && { signIn: true }) } }),
        problem: committed
          ? `Market could not tell whether the setup went through (${message}). Take jobs is on. Check ${card.name} on Home before you set it up again.`
          : switchedOn ? `${stop(message)} Take jobs is on. Nothing was sent.` : message,
        ...(committed ? { outcomeUnknown: true } : {}),
      });
      throw error;
    } finally {
      this.running.delete(id);
      try {
        if (!finished) await this.host.finishRoom(id, committed);
      } finally {
        if (renewed !== null && !committed) this.renew(card, renewed);
        this.host.changed(id);
      }
    }
  }

  /** The same card with the model's figures of now takes this one's place, for a yes of its own. */
  private replaceModel(id: string, card: WorkerSetupCard, model: PaidModelChoice) {
    const next = `paid:${card.agentId}:${card.paid!.agent}:${randomUUID()}`;
    this.cards.delete(id);
    if (this.refused.delete(id)) this.refused.add(next);
    this.cards.set(next, { ...card, id: next, paid: { ...card.paid!, model }, problem: MODEL_FIGURES_CHANGED });
    this.host.changed(next);
  }

  /** A step the card did not show is a new yes: the agent changed in Settings, a room appeared or went, a key went. */
  private paidChanged(card: WorkerSetupCard): string | null {
    const shown = card.paid;
    if (shown === undefined) return null;
    const now = this.paidPlanOf(shown.agent, shown.model);
    if (shown.blocked !== undefined) return now.blocked !== undefined ? now.blocked : "Room setup changed. Decline this request and review a new one.";
    if (now.blocked !== undefined) return now.blocked;
    if ((now.choose && !shown.choose) || (now.roomMissing && !shown.roomMissing) || (now.roomMissing && now.roomBytes > shown.roomBytes) || now.uses !== shown.uses)
      return "Room setup changed. Decline this request and review a new one.";
    return null;
  }

  /** A card with no funding: only the agent for paid jobs and its room, then done. */
  private async decidePaidOnly(id: string, card: WorkerSetupCard) {
    const paid = card.paid;
    if (paid === undefined || !this.host.preparePaid) throw new Error("Refresh the worker setup request.");
    const stale = this.paidChanged(card);
    if (stale !== null) {
      if (paid.blocked !== undefined) this.cards.set(id, { ...card, problem: paid.blocked });
      throw new Error(stale);
    }
    const controller = new AbortController();
    this.running.set(id, controller);
    const { problem: _problem, ...asked } = card;
    this.cards.set(id, { ...asked, preparing: true });
    this.host.changed(id);
    this.host.showSettings?.();
    try {
      const current = () => this.host.network() === card.network && !controller.signal.aborted;
      const problem = await this.host.preparePaid(id, paid, controller.signal, current);
      if (problem || !current()) throw new Error(problem ?? "Worker setup expired. Review a new request.");
      this.cards.delete(id);
      return { approved: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "Worker setup did not finish.";
      const signIn = this.host.setupSignIn?.(id) === true;
      this.cards.set(id, { ...asked, paid: { ...paid, ...(signIn && { signIn: true }) }, problem: message });
      throw error;
    } finally {
      this.running.delete(id);
      this.host.changed(id);
    }
  }

  /** Show the figures read again as a new card: the room as it is now, the new quote, no yes carried over. */
  private renew(card: WorkerSetupCard, funding: EarnFundingQuote) {
    try {
      if (
        this.host.network() !== card.network ||
        this.pending().some((row) => row.agentId === card.agentId)
      )
        return;
      const { preparing: _preparing, id: _id, ...rest } = card;
      this.cards.set(funding.quoteId, {
        ...rest,
        room: plan(this.host.room()),
        funding,
      });
      this.host.changed(funding.quoteId);
    } catch {
      // The room cannot be offered now: no card, and the next request says why.
    }
  }

  close() {
    for (const controller of this.running.values()) controller.abort();
    this.cards.clear();
  }
}

/** Constructor for the Market host. All reads and funding commands use that
 * host's already authenticated owner socket. The chat entry point only proposes. */
export function createWorkerSetup(
  host: Pick<
    WorkerSetupHost,
    "network" | "room" | "prepareRoom" | "finishRoom" | "changed"
  > & {
    owner: (
      method: string,
      params: unknown,
    ) => Promise<import("../../shared/market.js").MarketCallResult>;
  },
) {
  async function read<T>(method: string, params: unknown) {
    const answer = await host.owner(method, params);
    if (!answer.ok) throw new Error(answer.error.message);
    return answer.result as T;
  }
  return new WorkerSetupController({
    ...host,
    agent: async (id) => {
      const row = (
        await read<{ agents: AgentView[] }>("overview", {})
      ).agents.find((agent) => agent.id === id);
      if (!row) throw new Error("This worker is unavailable.");
      return row;
    },
    quote: (agentId) => read<EarnFundingQuote>("work.quoteManual", { agentId }),
    start: (agentId, fundingQuoteId) =>
      read<AgentView>("work.startManual", { agentId, fundingQuoteId }),
  });
}

/** The row's own refusal as a card says it: Antigravity's missing project is asked for in Settings, never with a field on a card. */
export function setupRefusalLine(message: string): string {
  return message === "Enter the Google Cloud project ID."
    ? "Antigravity's login holds no Google Cloud project. Enter a project ID in Settings > Market, then ask again."
    : message;
}
