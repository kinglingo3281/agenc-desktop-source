/**
 * What became of the worker cards a chat's `market_work` raised (real test 4:
 * the tool answered "waiting" and the agent had no way to learn the answer).
 * The tool notes each card it asks for; the person's answer, given on the card
 * in the chat or in Market, is noted where the owner's yes goes through
 * (`marketHost` for `work.decide`, `marketIpc` for `work.setupDecide`). The
 * next `market_work` call of that agent says, for each card, that it still
 * waits, was approved, was declined, lapsed, or what went wrong.
 *
 * Words only: nothing here decides, sends or checks anything.
 */

export type WorkAnswer = "waiting" | "approved" | "declined" | "failed" | "lapsed";

interface Asked {
  readonly agentId: string;
  /** "Take job: Write one line about the sea", "Set up My assistant to take work". */
  readonly what: string;
  readonly expiresAt: number | null;
  /** The card's figures in words ("Its card says: Moves $3.38 ..."), said again with a yes. */
  readonly figures?: string;
  answer?: { readonly kind: Exclude<WorkAnswer, "waiting" | "lapsed">; readonly words: string };
  /** Told to the agent once it was settled: then forgotten. */
  told?: boolean;
}

const MOST = 200;

/**
 * rt16-a bug 2: after the person's yes on a Take card, the same DeepSeek turn
 * asked to write sea.txt in the chat's folder with its own sentence, while the
 * job room made the real result. A taken job is the room's to do.
 *
 * Its one exception (0.1.37): a room has no internet, so a job that needs a pull
 * request can only be done outside it, and only when the person asks for that.
 */
export const ROOM_DOES_THE_JOB =
  "The job room does the work. Tell the person its Submit card will appear under Waiting for you in Market when the result is ready. Do not do the job yourself. Never write files, run commands or send your own result for it. The one exception is a user who asks you to do that job here: a job room has no internet, so it cannot open a pull request or a web page. Then do the work and call market_work with action submit and the whole delivery in text.";

/**
 * rt16-a bug 3: asked only to find paid work, the agent raised a Take card on
 * its own. Finding or listing work is not taking it.
 */
export const TAKE_ONLY_WHEN_ASKED =
  "Finding, listing or looking at work never takes a job. Call market_work with action claim only when the user asked to take that job, or asked to take paid work and named the job. Otherwise tell the user what you found, with each job's pay, and ask which one, if any, to take.";

const DONE_WORDS: Record<string, string> = {
  claim: `The person approved it: the job is taken. ${ROOM_DOES_THE_JOB} List again to see the held job.`,
  submit: "The person approved it: the result was submitted.",
  release: "The person approved it: the job was given back.",
  setup: "The person approved it: the agent is set up to take work.",
};

export class WorkAnswers {
  readonly #asked = new Map<string, Asked & { readonly action: string }>();
  /**
   * What the person answered on each card, kept apart from what the agent was told (money review 9):
   * the agent hearing a no before the room watch looks must not make the watch ask again.
   */
  readonly #outcomes = new Map<string, "approved" | "declined" | "failed">();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  /** `market_work` raised this card for `agentId`. */
  asked(id: unknown, agentId: string, action: string, what: string, expiresAt: number | null, figures?: string): void {
    if (typeof id !== "string" || id.length === 0) return;
    this.#asked.delete(id);
    // An agent has one setup card at a time. The one that this card took the place of waits for nobody.
    if (action === "setup") for (const [other, entry] of this.#asked) {
      if (entry.agentId === agentId && entry.action === "setup" && entry.answer === undefined) this.#asked.delete(other);
    }
    this.#asked.set(id, { agentId, action, what, expiresAt, ...(figures ? { figures } : {}) });
    while (this.#asked.size > MOST) this.#asked.delete(this.#asked.keys().next().value!);
  }

  /** Keep the chat's question, with the new figures and only the new id able to answer it. */
  replace(id: string, next: string, expiresAt: number, figures?: string): void {
    const entry = this.#asked.get(id);
    if (!entry || entry.answer) return;
    this.#asked.delete(id);
    this.asked(next, entry.agentId, entry.action, entry.what, expiresAt, figures);
  }

  /** The person answered the card `id` (on the card in its chat or in Market). */
  answered(id: unknown, approve: boolean, failure?: string): void {
    if (typeof id !== "string") return;
    this.#outcomes.delete(id);
    this.#outcomes.set(id, failure !== undefined ? "failed" : approve ? "approved" : "declined");
    while (this.#outcomes.size > MOST) this.#outcomes.delete(this.#outcomes.keys().next().value!);
    const entry = this.#asked.get(id);
    if (entry === undefined) return;
    entry.told = false;
    if (failure !== undefined) entry.answer = { kind: "failed", words: `The person said yes, and it did not go through: ${failure}` };
    else entry.answer = approve
      ? { kind: "approved", words: `${DONE_WORDS[entry.action] ?? "The person approved it."}${entry.figures ? ` ${entry.figures.replace(/^Its card says: Moves /, "What moved: ")}` : ""}` }
      : { kind: "declined", words: "The person said no. Nothing was done." };
  }

  /** What the person answered on the card `id`, if they did: "approved", "declined" or "failed". */
  outcome(id: string): Exclude<WorkAnswer, "waiting" | "lapsed"> | undefined {
    return this.#outcomes.get(id);
  }

  /** One line per card this agent asked for and was not told about yet: waiting, or what became of it. */
  report(agentId: string): { readonly card: string; readonly outcome: WorkAnswer; readonly message: string }[] {
    const now = this.#now();
    const out: { card: string; outcome: WorkAnswer; message: string }[] = [];
    for (const [id, entry] of this.#asked) {
      if (entry.agentId !== agentId || entry.told) continue;
      if (entry.answer !== undefined) {
        out.push({ card: entry.what, outcome: entry.answer.kind, message: entry.answer.words });
        entry.told = true;
      } else if (entry.expiresAt !== null && now >= entry.expiresAt) {
        out.push({ card: entry.what, outcome: "lapsed", message: "The price lapsed. Tell the person to check the card in Market." });
        entry.told = true;
      } else {
        out.push({ card: entry.what, outcome: "waiting", message: "The person has not answered its card yet. It is under Waiting for you in Market." });
      }
    }
    for (const [id, entry] of this.#asked) if (entry.told && entry.answer) this.#asked.delete(id);
    return out;
  }
}

/** The one book for this app. */
export const workAnswers = new WorkAnswers();

/** The sentence every worker card's tool answer ends with. */
export const WORK_CARD_WORDS =
  "Tell the person they can review the card under Waiting for you in Market. Nothing happens before their approval. If they ask later, market_work with action list says what happened.";

/** The owner's `work.decide` went through the host: note what became of that card. */
export function noteWorkAnswer(params: unknown, answer: { readonly ok: boolean; readonly error?: { readonly message?: string } }, book: WorkAnswers = workAnswers): void {
  const asked = (params ?? {}) as { id?: unknown; approve?: unknown };
  if (typeof asked.approve !== "boolean") return;
  if (answer.ok) book.answered(asked.id, asked.approve);
  else if (asked.approve) book.answered(asked.id, true, answer.error?.message || "Market refused it.");
}
