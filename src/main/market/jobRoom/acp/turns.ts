// Between the room and a provider. The room's agent speaks one API and the chosen model may speak another, so a request of
// the room is read into plain turns, and the provider's own side (chatApi.ts, geminiApi.ts) writes them out again.
import { createHash } from "node:crypto";
import type { PaidUsage } from "../../../../shared/paidModels.js";

/** One turn of the room's history: text, a call of the room's one command, or the result of one. */
export interface RoomTurn {
  readonly role: string;
  readonly text: string;
  /** The command that this turn of the model asks for, by the id that the host gave it. */
  readonly call?: { readonly id: string; readonly args: Readonly<Record<string, string>> };
  /** The id of the command that this turn is the result of. */
  readonly result?: string;
}
export interface RoomRequest {
  readonly turns: readonly RoomTurn[];
  /** Whether the room offers its command in this request. */
  readonly offered: boolean;
}

export interface ModelCall { readonly id: string; readonly name: unknown; readonly args: unknown }
/** A provider's answer. */
export interface ModelAnswer {
  readonly model: unknown;
  readonly usage: PaidUsage & { readonly thought: number };
  /** What the provider itself says that the call did cost. */
  readonly ticks?: number;
  /** Null when it was cut off, refused or came in no known form. */
  readonly text: string | null;
  readonly calls: readonly ModelCall[];
  /** The answer as it goes back to the provider with the next request, unchanged, with the first `calls` of its calls. */
  readonly said: (calls: number) => readonly object[];
}

/** How a provider is asked. */
export interface ProviderApi {
  readonly url: string;
  /** The request without the room for its answer, which the job's money decides. */
  request(turns: readonly object[], offered: boolean): Record<string, unknown>;
  limited(request: Record<string, unknown>, output: number): Record<string, unknown>;
  text(role: string, text: string): object;
  call(id: string, args: Readonly<Record<string, string>>, text: string): object;
  result(id: string, text: string): object;
  /** The answer. Throws a `LostConnection` when it ends before it is whole, or when nothing came for `silenceMs`. */
  read(response: Response, silenceMs?: number): Promise<ModelAnswer>;
  /** What the provider counts a request as, where it does so for free. */
  count?(request: Record<string, unknown>, post: (url: string, body: string) => Promise<Response>): Promise<number>;
}

export const fingerprint = (text: string) => createHash("sha256").update(text.trim()).digest("hex");

/** The most messages of a room's request. */
export const MOST_MESSAGES = 1024;
interface Said { readonly answer: ModelAnswer; handed: number }
/**
 * What the model said in this job, kept on the host. The room gets its text and one checked command at a time, never its
 * reasoning. When a later request of the room names that command, the model's own turn goes back whole in its place: its
 * reasoning, its ids and the commands as it wrote them.
 */
export class ModelHistory {
  readonly #calls = new Map<string, { said: Said; index: number }>();
  readonly #texts = new Map<string, Said>();
  /** An answer with commands that the room has not run yet, and the one it runs now. */
  #open: { said: Said; last: string } | null = null;
  readonly #waits = new Set<string>();
  readonly #words = new Map<string, string>();

  /** Keeps an answer. Its first command, if it has one, is the next to hand out. */
  keep(answer: ModelAnswer): void {
    const said = { answer, handed: 0 };
    this.#open = answer.calls.length ? { said, last: "" } : null;
    if (!answer.calls.length && answer.text !== null) this.#texts.set(fingerprint(answer.text), said);
  }
  /** The next command of the kept answer, from now on known by `id`. */
  hand(id: string): ModelCall {
    const open = this.#open!, call = open.said.answer.calls[open.said.handed]!;
    this.#calls.set(id, { said: open.said, index: open.said.handed++ });
    open.last = id;
    if (open.said.handed === open.said.answer.calls.length) this.#open = null;
    return call;
  }
  /** A command that only passes the time of the room's agent. The model did not ask for it and never hears of it. */
  wait(id: string): string {
    this.#waits.add(id);
    return id;
  }
  /** Words of ours for the model, behind this command's output. They stay there in every later request. */
  tell(id: string, words: string): void {
    this.#words.set(id, words);
  }
  /** Whether the room has just run a command of an answer that has more of them. */
  more(turns: readonly RoomTurn[]): boolean {
    if (this.#open && turns.at(-1)?.result === this.#open.last) return true;
    // The room went another way. The model hears only of the commands that were run.
    this.#open = null;
    return false;
  }
  /** The room's turns as `api` sends them. */
  write(api: Pick<ProviderApi, "text" | "call" | "result">, turns: readonly RoomTurn[]): object[] {
    const heard = turns.filter(turn => !this.#waits.has(turn.result ?? turn.call?.id ?? "") && (turn.role !== "assistant" || turn.call || turn.text.trim()));
    return heard.flatMap((turn, i) => {
      if (turn.result !== undefined) {
        const kept = this.#calls.get(turn.result);
        return [api.result(kept ? kept.said.answer.calls[kept.index]!.id : turn.result, turn.text + (this.#words.get(turn.result) ?? ""))];
      }
      if (turn.call) {
        const kept = this.#calls.get(turn.call.id);
        return !kept ? [api.call(turn.call.id, turn.call.args, turn.text)] : kept.index === 0 ? kept.said.answer.said(kept.said.handed) : [];
      }
      if (turn.role === "assistant") {
        // Some agents keep what the model said before a command as a turn of its own. It goes back with the command.
        const next = this.#calls.get(heard[i + 1]?.call?.id ?? "");
        if (next?.index === 0 && next.said.answer.text?.trim() === turn.text.trim()) return [];
        const kept = this.#texts.get(fingerprint(turn.text));
        if (kept) return kept.answer.said(0);
      }
      return [api.text(turn.role, turn.text)];
    });
  }
}
