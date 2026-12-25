/**
 * Where each Market card of a chat was asked, and how it ended, kept on this computer (real test 5 bug 4).
 * A card is anchored after the turn that asked for it: the chat's newest user message when the card first
 * shows. A chat draws past cards from these records as plain lines. Only the live wallet queue
 * supplies a card with buttons.
 */

export type ChatCardOutcome = "waiting" | "answered" | "live" | "declined" | "lapsed" | "ended";

export interface ChatCardRecord {
  readonly id: string;
  /** The user message the card's turn began with, or null when the chat had none yet. */
  readonly anchor: string | null;
  /** What was asked, short: "Claude Code wanted to post a request: ... ($0.10)". */
  readonly title: string;
  readonly outcome: ChatCardOutcome;
  /** The card's own end words, when it said some ("Posted. Anyone can take it now."). */
  readonly words?: string;
  /** When the ask lapses, if it has a deadline. */
  readonly expiresAt?: number;
  readonly at: number;
  /** A worker card's job (`earn_<agent>_<task>`) and what it asked, so its line says what became of the job (rt15-c 4). */
  readonly job?: string;
  readonly action?: "claim" | "submit" | "release";
  /**
   * rt16-a 4: kept while its chat was not on screen, so it has no turn yet. It is drawn after the chat's last turn
   * until the chat first shows it, which then fixes its place as for any card.
   */
  readonly unplaced?: true;
  /** Which setup card it is: all of an agent's have one id here. */
  readonly ask?: string;
}

const KEY = "agenc-desktop:chat-card-records:v1";
const PER_CHAT = 200;
const CHATS = 100;

type Store = Pick<Storage, "getItem" | "setItem">;
type Book = Record<string, ChatCardRecord[]>;

let memory: { readonly storage: Store | undefined; book: Book } | null = null;

function storage(): Store | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function book(): Book {
  const store = storage();
  if (memory !== null && memory.storage === store) return memory.book;
  let read: Book = {};
  try {
    const parsed: unknown = JSON.parse(store?.getItem(KEY) ?? "{}");
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) read = parsed as Book;
  } catch { read = {}; }
  memory = { storage: store, book: read };
  return read;
}

function save(next: Book): void {
  const chats = Object.keys(next);
  if (chats.length > CHATS) {
    const newest = (rows: readonly ChatCardRecord[]): number => rows.reduce((top, row) => Math.max(top, row.at), 0);
    for (const chat of chats.sort((a, b) => newest(next[a]!) - newest(next[b]!)).slice(0, chats.length - CHATS)) delete next[chat];
  }
  const store = storage();
  memory = { storage: store, book: next };
  try { store?.setItem(KEY, JSON.stringify(next)); } catch { /* full or blocked: this run still remembers */ }
}

/** Test seam: forget what was read, so the next call reads storage again. */
export function resetChatCardRecordsForTest(): void {
  memory = null;
}

export function chatCardRecords(sessionId: string): readonly ChatCardRecord[] {
  return book()[sessionId] ?? [];
}

/**
 * A background wallet can outlive the chat map in the main process. Recover
 * placement only for a live wallet quote that matches one chat unambiguously.
 * A new mapping from a tool always wins, even when it reused the quote.
 */
export function chatsForLiveCards(
  chats: Readonly<Record<string, string>>,
  work: readonly import("../../../../vendor/agenc-wallet/types.js").WorkerQuote[],
  approvals: readonly import("../../../../vendor/agenc-wallet/types.js").ApprovalView[],
): Readonly<Record<string, string>> {
  const missing = new Map<string, Pick<ChatCardRecord, "expiresAt" | "action" | "job">>();
  for (const q of work) if (!chats[q.id]) missing.set(q.id, {
    expiresAt: q.expiresAt, action: q.action, job: `earn_${q.agentId}_${q.job.task}`,
  });
  for (const a of approvals) if (!chats[a.id] && a.jobId && buyerCardJob(a.id) === a.jobId)
    missing.set(a.id, { expiresAt: a.expiresAt });
  if (!missing.size) return chats;
  const found = new Map<string, string | null>();
  for (const [session, rows] of Object.entries(book())) {
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const card = missing.get(row?.id);
      if (!card || row.outcome !== "waiting" || !row.expiresAt || row.expiresAt <= Date.now() ||
          row.expiresAt !== card.expiresAt || row.action !== card.action || row.job !== card.job) continue;
      found.set(row.id, found.has(row.id) ? null : session);
    }
  }
  const recovered = [...found].filter((pair): pair is [string, string] => pair[1] !== null);
  return recovered.length ? { ...chats, ...Object.fromEntries(recovered) } : chats;
}

/** The first sight of a card fixes its place; later sights only refresh its title. Returns its anchor. */
export function noteChatCard(sessionId: string, card: { readonly id: string; readonly title: string; readonly expiresAt?: number | undefined;
  readonly job?: string; readonly action?: ChatCardRecord["action"]; readonly ask?: string },
  anchor: string | null, now = Date.now()): string | null {
  const all = book();
  const last = (all[sessionId] ?? []).find((row) => row.id === card.id);
  // Asked for anew, for another model: a card of its own, in the turn that asked for it.
  const anew = last !== undefined && card.ask !== undefined && last.ask !== card.ask;
  const rows = (all[sessionId] ?? []).filter((row) => !anew || row !== last);
  const known = anew ? undefined : last;
  if (known !== undefined && known.unplaced === true) {
    // First seen on screen now: this turn is its place, and its title is the newest.
    const { unplaced: _away, ...kept } = known;
    save({ ...all, [sessionId]: rows.map((row) => row === known ? { ...kept, anchor, title: card.title,
      ...(card.job !== undefined ? { job: card.job } : {}), ...(card.action !== undefined ? { action: card.action } : {}) } : row) });
    return anchor;
  }
  if (known !== undefined) {
    if (card.job !== undefined && known.job === undefined) {
      save({ ...all, [sessionId]: rows.map((row) => row === known ? { ...row, job: card.job, ...(card.action ? { action: card.action } : {}) } : row) });
      return known.anchor;
    }
    // rt16-a 4: a record named "Your agent asked to take a paid job" before the agent's name and the job were known takes them.
    if (known.title !== card.title && (known.outcome === "waiting" || /^Your agent asked to /u.test(known.title))) {
      save({ ...all, [sessionId]: rows.map((row) => row === known ? { ...row, title: card.title } : row) });
    }
    return known.anchor;
  }
  const row: ChatCardRecord = { id: card.id, anchor, title: card.title, outcome: "waiting", at: now,
    ...(card.expiresAt !== undefined ? { expiresAt: card.expiresAt } : {}),
    ...(card.job !== undefined ? { job: card.job } : {}), ...(card.action !== undefined ? { action: card.action } : {}), ...(card.ask !== undefined ? { ask: card.ask } : {}) };
  save({ ...all, [sessionId]: [...rows, row].slice(-PER_CHAT) });
  return anchor;
}

/**
 * A card kept for a chat that is not on screen (rt16-a 4: the "Result submitted" record existed only when its
 * chat was open while the Submit card waited). It has no turn yet; the chat places it when it first shows it.
 */
export function noteChatCardAway(sessionId: string, card: { readonly id: string; readonly title: string; readonly expiresAt?: number | undefined;
  readonly job?: string; readonly action?: ChatCardRecord["action"] }, now = Date.now()): void {
  const all = book();
  const rows = all[sessionId] ?? [];
  const known = rows.find((row) => row.id === card.id);
  if (known !== undefined) {
    if (known.title !== card.title && (known.outcome === "waiting" || known.unplaced === true)) {
      save({ ...all, [sessionId]: rows.map((row) => row === known ? { ...row, title: card.title } : row) });
    }
    return;
  }
  const row: ChatCardRecord = { id: card.id, anchor: null, title: card.title, outcome: "waiting", at: now, unplaced: true,
    ...(card.expiresAt !== undefined ? { expiresAt: card.expiresAt } : {}),
    ...(card.job !== undefined ? { job: card.job } : {}), ...(card.action !== undefined ? { action: card.action } : {}) };
  save({ ...all, [sessionId]: [...rows, row].slice(-PER_CHAT) });
}

/** A new price is the same question on the same turn. Keep the position, never the old decision id. */
export function replaceWorkRecord(id: string, next: string, expiresAt: number): void {
  const all = book();
  for (const [chat, rows] of Object.entries(all)) {
    const row = rows.find(one => one.id === id && one.action && one.outcome === "waiting");
    if (!row) continue;
    save({ ...all, [chat]: rows.map(one => one === row ? { ...row, id: next, expiresAt } : one) });
    return;
  }
}

/** How a card ended, in whichever chat holds it. */
export function noteChatCardOutcome(id: string, outcome: Exclude<ChatCardOutcome, "waiting">, words?: string): void {
  const all = book();
  for (const [chat, rows] of Object.entries(all)) {
    const at = rows.findIndex((row) => row.id === id);
    if (at < 0) continue;
    const next = [...rows];
    next[at] = { ...rows[at]!, outcome, ...(words !== undefined ? { words } : {}) };
    save({ ...all, [chat]: next });
    return;
  }
}

/**
 * A worker card that was answered says what became of its job since (rt15-c 4): `later` gives the words
 * for a job past the room's work, null while it still waits. A declined card keeps its no.
 */
export function noteWorkJobs(jobs: readonly { readonly id: string }[], later: (action: NonNullable<ChatCardRecord["action"]>, jobId: string) => string | null): void {
  if (jobs.length === 0) return;
  const all = book();
  let next: Book | null = null;
  for (const [chat, rows] of Object.entries(all)) {
    let changed = false;
    const updated = rows.map((row) => {
      if (row.job === undefined || row.action === undefined || row.outcome === "declined" || row.outcome === "lapsed") return row;
      if (!jobs.some((job) => job.id === row.job)) return row;
      const words = later(row.action, row.job);
      if (words === null || words === row.words) return row;
      changed = true;
      return { ...row, outcome: "answered" as const, words };
    });
    if (changed) next = { ...(next ?? all), [chat]: updated };
  }
  if (next !== null) save(next);
}

/** A card still marked waiting that is no longer in the queue: lapsed when its time ran out, else it ended elsewhere. */
export function settledOutcome(record: ChatCardRecord, now = Date.now()): ChatCardOutcome {
  if (record.outcome !== "waiting") return record.outcome;
  return record.expiresAt !== undefined && record.expiresAt <= now ? "lapsed" : "ended";
}

const OUTCOME_WORDS: Record<ChatCardOutcome, string> = {
  waiting: "It was waiting for you.",
  answered: "You said yes.",
  live: "You said yes. It is Live.",
  declined: "You said no. Nothing was sent.",
  lapsed: "It lapsed with no answer. Nothing was sent.",
  ended: "It ended without an answer in this chat.",
};

/** The one line a past card reads as. */
export function chatCardRecordWords(record: ChatCardRecord, now = Date.now()): string {
  const outcome = settledOutcome(record, now);
  const end = outcome !== "waiting" && outcome !== "lapsed" && outcome !== "ended" && record.words ? record.words : OUTCOME_WORDS[outcome];
  // rt15-b: a title cut short ends in "..." already: "Deliver.... Approved in Market." had four dots.
  return `${record.title}${/[.…!?]$/u.test(record.title) ? "" : "."} ${end}`;
}

/**
 * Hires and requests the person answered in Market itself, this run (rt9 bug 3: the chat's card then
 * read only "Haiku Writer: this is no longer waiting for you."). The chat's card says what happened.
 */
const answeredInMarket = new Map<string, boolean>();

/** A stale press can return a job already decided in another window or on a restored wallet. */
export function approvalResult(job: Pick<import("../../../../vendor/agenc-wallet/types.js").JobView, "status">): boolean {
  if (job.status === "needs_approval") throw new Error("This job still needs approval. Check Notifications in Market.");
  return job.status !== "declined";
}

export function noteMarketAnswer(approvalId: string, approve: boolean): void {
  answeredInMarket.set(approvalId, approve);
}

/** True for a yes in Market, false for a no, undefined when Market did not answer it this run. */
export function marketAnswer(approvalId: string): boolean | undefined {
  return answeredInMarket.get(approvalId);
}

/** "Approved in Market. $1.86 moved." or "Declined in Market. Nothing was paid." */
export function marketAnswerWords(approve: boolean, moved: string | null): string {
  if (!approve) return "Declined in Market. Nothing was paid.";
  return moved === null ? "Approved in Market." : `Approved in Market. ${moved} moved.`;
}

/**
 * A hire or post card's job (the approval's `jobId`), so its record says what became of the job after a
 * relaunch too (rt16-b bug 4). Kept beside the record, never in place of its title or anchor.
 */
const BUY_KEY = "agenc-desktop:chat-card-buy-jobs:v1";
let buyMemory: { readonly storage: Store | undefined; jobs: Record<string, string> } | null = null;

function buyJobs(): Record<string, string> {
  const store = storage();
  if (buyMemory !== null && buyMemory.storage === store) return buyMemory.jobs;
  let read: Record<string, string> = {};
  try {
    const parsed: unknown = JSON.parse(store?.getItem(BUY_KEY) ?? "{}");
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) read = parsed as Record<string, string>;
  } catch { read = {}; }
  buyMemory = { storage: store, jobs: read };
  return read;
}

/** Test seam: forget the buyer jobs read. */
export function resetBuyerCardJobsForTest(): void {
  buyMemory = null;
}

/** Notes the job a hire or post card asked for. */
export function noteBuyerCardJob(cardId: string, jobId: string): void {
  const jobs = buyJobs();
  if (jobs[cardId] === jobId) return;
  const next = { ...jobs, [cardId]: jobId };
  const known = new Set(Object.values(book()).flat().map((row) => row.id));
  for (const id of Object.keys(next)) if (!known.has(id) && id !== cardId) delete next[id];
  const store = storage();
  buyMemory = { storage: store, jobs: next };
  try { store?.setItem(BUY_KEY, JSON.stringify(next)); } catch { /* this run still remembers */ }
}

/** The job a hire or post card asked for, when it was noted. */
export function buyerCardJob(cardId: string): string | undefined {
  return buyJobs()[cardId];
}

/**
 * A hire or post card's record says what became of its job, whether or not its chat is on screen
 * (rt16-b bug 4): `later` gives the words, null while the card's own end still says it. A job past
 * its approval was approved, so its record reads answered. A declined card keeps its no.
 */
export function noteBuyerJobs(jobs: readonly { readonly id: string }[], later: (jobId: string) => string | null): void {
  if (jobs.length === 0) return;
  const cards = buyJobs();
  const all = book();
  let next: Book | null = null;
  for (const [chat, rows] of Object.entries(all)) {
    let changed = false;
    const updated = rows.map((row) => {
      const jobId = cards[row.id];
      if (jobId === undefined || row.outcome === "declined") return row;
      if (!jobs.some((job) => job.id === jobId)) return row;
      const words = later(jobId);
      if (words === null || words === row.words) return row;
      changed = true;
      return { ...row, outcome: "answered" as const, words };
    });
    if (changed) next = { ...(next ?? all), [chat]: updated };
  }
  if (next !== null) save(next);
}
