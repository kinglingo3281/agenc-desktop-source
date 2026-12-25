import { withoutCliCommand } from "../../../../shared/formerProviders.js";
import { modelRefused } from "../../../../shared/providerWait.js";
import { useState } from "react";
import type { OutsideChatActionResult } from "../../../../shared/outsideAgents.js";
import type { TurnEnd } from "./types.js";

export interface TurnLoginAction {
  readonly label: "Sign in" | "Back to chat";
  run(turnId: string): Promise<OutsideChatActionResult>;
}

export function SignedOutLine({ turnId, message, action, retry }: {
  readonly message: string;
  readonly turnId: string; readonly action?: TurnLoginAction | undefined; readonly retry?: (() => void) | undefined;
}) {
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function activate() {
    if (!action || opening) return;
    setOpening(true);
    setError(null);
    try {
      const result = await action.run(turnId);
      if (!result.ok) setError(result.message);
    } catch {
      setError("Could not switch the terminal tab.");
    } finally {
      setOpening(false);
    }
  }
  return <section className="notice-line chat-open" aria-label="Not signed in">
    <strong>{message}</strong>
    {action && <button type="button" disabled={opening} onClick={() => void activate()}>{action.label}</button>}
    {retry && <button type="button" disabled={opening} onClick={retry}>Retry</button>}
    {error && <span role="alert">{error}</span>}
  </section>;
}

/**
 * A turn that ended with no answer and no failure: the line holds what the old note over the
 * composer offered (the chat look, owner 2026-11-18: no box for this).
 */
export function NoAnswerLine({ retry, changeModel }: {
  readonly retry?: (() => void) | undefined; readonly changeModel?: (() => void) | undefined;
}) {
  return <section className="notice-line chat-open tl-no-answer" aria-label="Turn ended with no answer">
    <strong>No answer</strong>
    {retry && <button type="button" onClick={retry}>Retry</button>}
    {changeModel && <button type="button" onClick={changeModel}>Change model</button>}
  </section>;
}

/** The longest failure message the end line shows in full; a longer one is cut, its whole text on hover. */
export const FAILED_TEXT_MAX = 240;

/** A failure message as the end line reads it: one run of sentences, cut at FAILED_TEXT_MAX characters. */
export function failedText(message: string): { readonly shown: string; readonly full: string; readonly cut: boolean } {
  const full = withoutCliCommand(message.replace(/\s+/g, " ").trim());
  if (full.length <= FAILED_TEXT_MAX) return { shown: full, full, cut: false };
  return { shown: `${full.slice(0, FAILED_TEXT_MAX - 1).trimEnd()}…`, full, cut: true };
}

/**
 * Compact on a failed line: Core's session.compact, then Retry. Resolves with
 * Core's refusal when nothing was compacted, for the line to show.
 */
export type TurnCompactAction = () => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

export function TurnEndNotice({ end, onContinue, retry, changeModel, compact, model, paused, unanswered }: {
  readonly end: TurnEnd; readonly retry?: (() => void) | undefined; readonly changeModel?: (() => void) | undefined;
  readonly onContinue?: (() => void) | undefined;
  /** Offered only on a Core turn that failed because the conversation no longer fits, where Core has session.compact. */
  readonly compact?: TurnCompactAction | undefined;
  readonly model?: string | undefined; readonly paused?: boolean | undefined;
  /** The chat's newest turn ended with nothing the person can read. */
  readonly unanswered?: boolean | undefined;
}) {
  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  if (end.state === "done") return unanswered ? <NoAnswerLine retry={retry} changeModel={changeModel} /> : null;
  const rejected = end.state === "failed" && modelRefused(`${end.code ?? ""} ${end.message}`);
  if (end.state === "stopped" || rejected) {
    return <section className="notice-line chat-open" aria-label={`Turn ${end.state}`}>
      <strong>{rejected ? "Model unavailable" : paused ? "Retries paused" : "Stopped"}</strong>
      {model && (rejected || paused) && <span>{model}</span>}
      {retry && <button type="button" onClick={retry}>Retry</button>}
      {(rejected || paused) && changeModel && <button type="button" onClick={changeModel}>Change model</button>}
    </section>;
  }
  let title: string;
  let detail: string;
  if (end.state === "interrupted") {
    title = "Interrupted";
    const cause = { daemon_restart: "The daemon restarted.", process_exit: "The agent exited.", connection: "The connection was lost." }[end.cause];
    detail = `${cause} ${end.resumable ? "This turn can be resumed." : "This turn cannot be resumed."}`;
  } else {
    title = "Failed";
    const advice = { now: "You can retry now.", later: "Try again later.", never: "Retrying this turn will not help." }[end.retry];
    const usable = end.chatUsable ? "You can keep using this chat." : "Start a new chat to continue.";
    // A retry alone fails the same way until the chat is compacted: the button says what to do.
    detail = offersCompact(end, compact) ? usable : `${advice} ${usable}`;
  }
  const runCompact = async () => {
    if (!compact || compacting) return;
    setCompacting(true);
    setCompactError(null);
    try {
      const result = await compact();
      if (!result.ok) setCompactError(result.message);
    } catch {
      setCompactError("Could not compact the chat.");
    } finally {
      setCompacting(false);
    }
  };
  // What the old note over the composer offered: Retry, except where Core says retrying will not help, and
  // Change model. An interrupted turn offers them only when it left nothing to read.
  const offer = end.state === "failed" || (unanswered === true && !onContinue);
  const failed = end.state === "failed" ? failedText(end.message) : null;
  return <section className={`tl-part tl-end tl-end-${end.state}`} aria-label={`Turn ${end.state}`}>
    <strong>{title}</strong>
    {failed !== null ? <p className="tl-end-message" {...(failed.cut ? { title: failed.full } : {})}>{failed.shown}{end.state === "failed" && end.code ? <span className="tl-muted"> ({end.code})</span> : null}</p> : null}
    <p className="tl-muted">{detail}</p>
    {end.state === "interrupted" && onContinue && <button type="button" onClick={onContinue}>Continue</button>}
    {offersCompact(end, compact) && <button type="button" disabled={compacting} onClick={() => void runCompact()}>{compacting ? "Compacting" : "Compact"}</button>}
    {offer && retry && !(end.state === "failed" && end.retry === "never") && <button type="button" disabled={compacting} onClick={retry}>Retry</button>}
    {offer && changeModel && <button type="button" disabled={compacting} onClick={changeModel}>Change model</button>}
    {compactError && <span className="tl-end-error" role="alert">{compactError}</span>}
  </section>;
}

function offersCompact(end: TurnEnd, compact: TurnCompactAction | undefined): compact is TurnCompactAction {
  return end.state === "failed" && end.contextFull === true && compact !== undefined;
}
