/**
 * Core's refusal, in plain words, on the line that asked (the chat look). An
 * IPC call's error arrives wrapped by Electron and the SDK ("Error invoking
 * remote method 'agenc:createSession': AgencRpcError: grok authentication
 * failed (HTTP 401): grok provider requires credentials. Set XAI_API_KEY or
 * GROK_API_KEY."). The line says what it means instead: "xAI Grok needs a key",
 * with Settings' own way to add one. Core's words stay when they are already
 * plain; anything else reads as the caller's sentence. The whole text stays in
 * the app log, where the main process records every failed IPC call.
 */
import { withoutCliCommand } from "../../shared/formerProviders.js";
import { providerMeta } from "./providerCatalog.js";
import type { AgentPickFailure } from "./components/AgentPicker.js";

/** Words the app itself wrote for the person (a folder that is gone): shown as they are. */
export class PlainWords extends Error {}

export interface CoreRefusal {
  readonly text: string;
  /** The provider Core has no credential for, when Settings > Providers can set it up. */
  readonly provider?: { readonly id: string; readonly takesKey: boolean };
}

/** The words of an IPC call's error, without Electron's and the SDK's wrappers. */
export function refusalWords(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return withoutCliCommand(raw
    .replace(/^Error invoking remote method '[^']+': /, "")
    .replace(/^(?:[A-Za-z]*Error: )+/, "")
    .trim());
}

/**
 * Plain words: one sentence or two a person can read, starting as a sentence
 * does, without an HTTP status, a method or variable name, a stack, or data.
 */
function plain(words: string): boolean {
  return words.length > 0 && words.length <= 300 && !/[\r\n]/.test(words) && /^[A-Z]/.test(words) &&
    !/[{}[\]<>`]|\bHTTP \d{3}\b|\b[a-z]+\.[a-z][A-Za-z]+\b|\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b|\bat [^ ]+:\d+/.test(words);
}

export function describeCoreRefusal(error: unknown, fallback: string): CoreRefusal {
  if (error instanceof PlainWords) return { text: error.message };
  const words = refusalWords(error);
  const missing = /\b([a-z][a-z0-9-]*) provider requires credentials\b/.exec(words);
  if (missing !== null) {
    const meta = providerMeta(missing[1]!);
    if (meta === undefined) return { text: `${missing[1]} needs a key` };
    const takesKey = meta.envVar !== undefined;
    return { text: takesKey ? `${meta.name} needs a key` : `${meta.name} is not set up`, provider: { id: meta.id, takesKey } };
  }
  return { text: plain(words) ? words : fallback };
}

/**
 * The agent menu's line when a chat could not move to another agent: that
 * agent's own words, or the transfer's, without Electron's wrapper.
 */
export function agentSwitchFailure(error: unknown): string {
  return refusalWords(error) || "Could not continue this conversation.";
}

/** The refusal in plain words, and Settings > Providers when a missing credential is the reason. */
function refusalLine(reason: unknown, fallback: string, openProviders: () => void): AgentPickFailure {
  const refusal = describeCoreRefusal(reason, fallback);
  return refusal.provider === undefined ? { text: refusal.text }
    : { text: refusal.text, action: { label: refusal.provider.takesKey ? "Add key" : "Set up", run: openProviders } };
}

/**
 * The agent menu's line when a chat could not continue in AgenC: the refusal in
 * plain words, and Settings > Providers when a missing credential is the reason.
 */
export function continueInAgencFailure(reason: unknown, openProviders: () => void): AgentPickFailure {
  return refusalLine(reason, "Could not continue this conversation.", openProviders);
}

/** A new chat Core refused, in the agent menu's words, with Core's whole text for the box's own checks. */
export interface NewChatFailure extends AgentPickFailure {
  readonly raw: string;
}

/** Core's own refusal: the SDK's AgencRpcError, as the IPC call hands it on. */
function fromCore(reason: unknown): boolean {
  const raw = reason instanceof Error ? reason.message : typeof reason === "string" ? reason : "";
  return /^(?:Error invoking remote method '[^']+': )?(?:Error: )?AgencRpcError: /.test(raw);
}

/**
 * The welcome view's error box when Core refused a new chat (the chat look):
 * the same words as the agent menu's line, so a provider with no key reads
 * "xAI Grok needs a key" with Add key. `raw` keeps the whole text, which still
 * decides whether the box offers Restart daemon. Null for anything but Core's
 * refusal: Desktop's own sentences (a worktree's git setting, Git Bash on
 * Windows) say what to do, and the box shows them as before.
 */
export function newChatFailure(reason: unknown, openProviders: () => void): NewChatFailure | null {
  if (!fromCore(reason)) return null;
  return {
    ...refusalLine(reason, "Could not start the chat.", openProviders),
    raw: reason instanceof Error ? reason.message : String(reason),
  };
}
