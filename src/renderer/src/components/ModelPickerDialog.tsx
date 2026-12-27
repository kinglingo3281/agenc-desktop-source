/**
 * The model picker: a centered dialog (portalled to body, so no row can
 * ever clip or cover it) with search, live refresh from the provider,
 * and a line of real capability info per model. The header names the
 * active provider in a borderless button — clicking it unfolds a
 * provider panel under the search bar (half the list's height, its own
 * cool tint) so switching provider and model is one round trip through
 * a single dialog. Motion follows the design-eng rules: scale(0.96)
 * entry on a strong ease-out, fast exits, subtle stagger, press
 * feedback on rows.
 */

import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { catalogEfforts, catalogVision } from "../modelCatalog.js";
import { modelAppToolNote } from "../modelAppToolAvailability.js";
import { openRouterRowFacts, type PickerRowFacts } from "../openRouterRows.js";
import { notKnownYet } from "../liveModels.js";
import { useBrowserSuspension } from "../useBrowserSuspension.js";
import type { LocalModelDetail } from "../../../shared/types.js";

export interface PickerModel {
  readonly id: string;
  readonly label: string;
  readonly contextWindow?: number | null;
  /** True when the id came from the provider's live listing. */
  readonly live?: boolean;
  /** What a local server reports about it: quantization, residency… */
  readonly detail?: LocalModelDetail;
}

export interface PickerProvider {
  readonly id: string;
  readonly name: string;
  /** Catalog grouping shown as a tag: cloud, local, preset. */
  readonly kind?: string;
}

function contextLabel(tokens: number | null | undefined): string | null {
  if (tokens === null || tokens === undefined) return null;
  return tokens >= 1_000_000
    ? `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M ctx`
    : `${Math.round(tokens / 1000)}k ctx`;
}

function matchesNeedle(model: PickerModel, needle: string): boolean {
  return model.id.toLowerCase().includes(needle) ||
    model.label.toLowerCase().includes(needle);
}

export function ModelPickerDialog({
  providerName,
  providerId,
  providers,
  onPickProvider,
  models,
  current,
  refreshing,
  onRefresh,
  onPick,
  onClose,
  startWithProviders,
  pinned,
  pinLimit,
  onTogglePin,
  allowCustom = true,
  error = null,
}: {
  readonly providerName: string;
  /** The active provider's id, so its row in the panel gets the check. */
  readonly providerId?: string;
  /** Present when the dialog can switch provider in place. */
  readonly providers?: readonly PickerProvider[];
  readonly onPickProvider?: (id: string) => void;
  readonly models: readonly PickerModel[];
  readonly current: string;
  /** Present when the provider supports live listing. */
  readonly onRefresh?: () => void;
  readonly refreshing: boolean;
  readonly onPick: (model: string) => void;
  readonly onClose: () => void;
  /** Open with the provider panel already unfolded (defaults rows). */
  readonly startWithProviders?: boolean;
  /** Model ids currently offered by the composer chip, in order. */
  readonly pinned?: readonly string[];
  /** How many a provider may pin; rows past it stop accepting pins. */
  readonly pinLimit?: number;
  /** Present when pinning is offered (absent in read-only contexts). */
  readonly onTogglePin?: (model: string) => void;
  /** False when the provider's discovered model list is authoritative. */
  readonly allowCustom?: boolean;
  readonly error?: string | null;
}): ReactNode {
  useBrowserSuspension(true);
  const [query, setQuery] = useState("");
  const [closing, setClosing] = useState(false);
  /** open = mounted; closing = playing the (faster) exit animation. */
  const [provOpen, setProvOpen] = useState(startWithProviders === true);
  const [provClosing, setProvClosing] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  /** Until the exit animation is over. Whoever takes the list away before that ends it. */
  const leaving = useRef<number | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
    return () => { if (leaving.current !== null) window.clearTimeout(leaving.current); };
  }, []);

  const close = (): void => {
    // Exit faster than enter: the system responding, not deciding.
    setClosing(true);
    leaving.current ??= window.setTimeout(onClose, 130);
  };

  const canSwitchProvider =
    providers !== undefined &&
    providers.length > 0 &&
    onPickProvider !== undefined;

  const openProviders = (): void => {
    setProvOpen(true);
    setProvClosing(false);
    setQuery("");
    inputRef.current?.focus();
  };

  const closeProviders = (): void => {
    // The panel folds away faster than it unfolded.
    setProvClosing(true);
    window.setTimeout(() => {
      setProvOpen(false);
      setProvClosing(false);
    }, 110);
    setQuery("");
    inputRef.current?.focus();
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const needle = query.trim().toLowerCase();
  // Matches rank in a fixed-height list. While the provider panel is open the
  // query belongs to it.
  const modelNeedle = provOpen ? "" : needle;
  const filtered = useMemo(() => {
    if (modelNeedle.length === 0) return models;
    const score = (model: PickerModel): number => {
      const id = model.id.toLowerCase();
      const label = model.label.toLowerCase();
      if (id.startsWith(modelNeedle) || label.startsWith(modelNeedle)) return 2;
      if (matchesNeedle(model, modelNeedle)) return 1;
      return 0;
    };
    return [...models].sort((a, b) => score(b) - score(a));
  }, [models, modelNeedle]);
  const exactMatch = models.some((model) => model.id === query.trim());
  const customId = provOpen ? "" : query.trim();
  const matchingCount = useMemo(() => {
    if (modelNeedle.length === 0) return 0;
    return models.filter((model) => matchesNeedle(model, modelNeedle)).length;
  }, [models, modelNeedle]);
  // OpenRouter rows carry Core's tags, and a row no chat can run on is listed
  // with its reason but cannot be picked (openRouterRows.ts).
  const factsById = useMemo(() => {
    const facts = new Map<string, PickerRowFacts>();
    for (const model of models) {
      const known = openRouterRowFacts(providerId, model);
      if (known !== null) facts.set(model.id, known);
    }
    return facts;
  }, [models, providerId]);
  const blocked = (model: PickerModel): boolean =>
    (factsById.get(model.id)?.blocks.length ?? 0) > 0;

  const providerNeedle = provOpen ? needle : "";
  const rankedProviders = useMemo(() => {
    const list = providers ?? [];
    if (providerNeedle.length === 0) return list;
    const score = (provider: PickerProvider): number => {
      const id = provider.id.toLowerCase();
      const name = provider.name.toLowerCase();
      if (id.startsWith(providerNeedle) || name.startsWith(providerNeedle))
        return 2;
      if (id.includes(providerNeedle) || name.includes(providerNeedle))
        return 1;
      return 0;
    };
    return [...list].sort((a, b) => score(b) - score(a));
  }, [providers, providerNeedle]);

  const pickProvider = (id: string): void => {
    if (id !== providerId) onPickProvider?.(id);
    closeProviders();
  };

  return createPortal(
    <div
      className={`mp-overlay${closing ? " closing" : ""}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        className={`mp-dialog${closing ? " closing" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label="Model picker"
      >
        <div className="mp-head">
          <div className="mp-title">
            <span className="mp-provlabel">Provider</span>
            {canSwitchProvider ? (
              <button
                className={`mp-provbtn${provOpen ? " open" : ""}`}
                title="Switch provider"
                onClick={() => (provOpen ? closeProviders() : openProviders())}
              >
                {providerName}
                <svg viewBox="0 0 16 16" width="11" height="11" className="mp-caret">
                  <path
                    d="m4 6.2 4 4 4-4"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            ) : (
              <span className="mp-provider">{providerName}</span>
            )}
            {onTogglePin !== undefined && !provOpen && (
              <span className="mp-pin-hint">
                {(pinned ?? []).length}/{pinLimit ?? 7} in the chip
              </span>
            )}
          </div>
          {onRefresh !== undefined && (
            <button
              className="mp-refresh"
              title="Fetch the provider's current model list"
              disabled={refreshing}
              onClick={onRefresh}
            >
              <svg
                viewBox="0 0 16 16"
                width="13"
                height="13"
                className={refreshing ? "fetching" : ""}
              >
                <path
                  d="M8 2.2v8.1M4.6 7l3.4 3.4L11.4 7M3 13.4h10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              {refreshing ? "Fetching…" : "Fetch list"}
            </button>
          )}
        </div>
        {error && <p className="settings-feedback is-error" role="alert">{error}</p>}
        <input
          ref={inputRef}
          className="mp-search"
          type="text"
          value={query}
          placeholder={
            provOpen
              ? `Search ${providers?.length ?? 0} providers…`
              : `Search ${models.length} model${models.length === 1 ? "" : "s"}…`
          }
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            if (provOpen) {
              const first = rankedProviders[0];
              if (first !== undefined) pickProvider(first.id);
              return;
            }
            // The best match that can hold a chat; a blocked row only says why.
            const first = filtered.find((model) => !blocked(model));
            if (first !== undefined) {
              onPick(first.id);
              close();
            } else if (filtered.length > 0) {
              return;
            } else if (allowCustom && customId.length > 0) {
              onPick(customId);
              close();
            }
          }}
        />
        {provOpen && (
          <div className={`mp-provs${provClosing ? " closing" : ""}`}>
            {rankedProviders.map((provider) => {
              const matched =
                providerNeedle.length > 0 &&
                (provider.id.toLowerCase().includes(providerNeedle) ||
                  provider.name.toLowerCase().includes(providerNeedle));
              const dimmed = providerNeedle.length > 0 && !matched;
              // Switching to a keyless cloud births an agent that dies on
              // its first breath — the row waits until Settings has a key.
              const noKey = provider.kind === "no key";
              return (
                <button
                  key={provider.id}
                  className={`mp-prow${provider.id === providerId ? " selected" : ""}${matched ? " match" : ""}${dimmed ? " dim" : ""}`}
                  disabled={noKey}
                  title={
                    noKey
                      ? "Add its API key in Settings → Providers first"
                      : undefined
                  }
                  onClick={() => pickProvider(provider.id)}
                >
                  <span className="mp-prow-name">{provider.name}</span>
                  <span className="spacer" />
                  {provider.kind !== undefined && (
                    <span className="mp-tag">{provider.kind}</span>
                  )}
                  {provider.id === providerId && (
                    <svg
                      viewBox="0 0 16 16"
                      width="12"
                      height="12"
                      className="mp-check"
                    >
                      <path
                        d="m3.5 8.5 3 3 6-6.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                  )}
                </button>
              );
            })}
            {rankedProviders.length === 0 && (
              <div className="mp-empty">No providers</div>
            )}
          </div>
        )}
        <div className="mp-list">
          {filtered.map((model, index) => {
            const efforts = catalogEfforts(model.id, providerId ?? null);
            const vision =
              catalogVision(model.id, providerId) ??
              model.detail?.vision ??
              null;
            const ctx = contextLabel(
              model.contextWindow ?? model.detail?.contextWindow ?? null,
            );
            const matched =
              modelNeedle.length > 0 && matchesNeedle(model, modelNeedle);
            const dimmed = modelNeedle.length > 0 && !matched;
            const isPinned = (pinned ?? []).includes(model.id);
            const pinFull = (pinned ?? []).length >= (pinLimit ?? 7);
            const appToolNote = modelAppToolNote(providerId, model.id);
            const facts = factsById.get(model.id);
            const block = facts?.blocks[0];
            const unknown = facts === undefined ? notKnownYet(providerId, model.id, model.detail) : null;
            return (
              <button
                key={model.id}
                className={`mp-row${model.id === current ? " selected" : ""}${matched ? " match" : ""}${dimmed ? " dim" : ""}${block !== undefined ? " blocked" : ""}`}
                style={index < 14 ? { animationDelay: `${index * 18}ms` } : undefined}
                {...(block !== undefined ? { disabled: true, title: block.reason } : {})}
                onClick={() => {
                  if (block !== undefined) return;
                  onPick(model.id);
                  close();
                }}
              >
                <span className="mp-row-label"><span className="mp-row-name">{model.label}</span>
                  {appToolNote && <small className="mp-row-app-tools">{appToolNote}</small>}
                  {unknown !== null && <small className="mp-row-app-tools">{unknown}</small>}
                  {block !== undefined && <small className="mp-row-reason">{block.reason}</small>}
                </span>
                <span className="spacer" />
                {onTogglePin !== undefined && block === undefined && (
                  <span
                    role="button"
                    tabIndex={0}
                    aria-pressed={isPinned}
                    aria-label={
                      isPinned
                        ? `Remove ${model.label} from the chip`
                        : pinFull
                          ? `Chip is full (${pinLimit ?? 7} models)`
                          : `Show ${model.label} in the chip`
                    }
                    title={
                      isPinned
                        ? "Shown in the composer chip"
                        : pinFull
                          ? `The chip holds ${pinLimit ?? 7} models. Unpin one first.`
                          : "Show in the composer chip"
                    }
                    className={`mp-pin${isPinned ? " on" : ""}${
                      !isPinned && pinFull ? " full" : ""
                    }`}
                    onClick={(event) => {
                      // The row itself picks the model; pinning must not.
                      event.stopPropagation();
                      if (!isPinned && pinFull) return;
                      onTogglePin(model.id);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (!isPinned && pinFull) return;
                      onTogglePin(model.id);
                    }}
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
                      <path
                        d="M8 1.8 9.9 5.7l4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"
                        fill={isPinned ? "currentColor" : "none"}
                        stroke="currentColor"
                        strokeWidth="1.3"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </span>
                )}
                {model.detail?.state === "loaded" && (
                  <span className="mp-tag loaded" title="Weights resident in memory">
                    loaded
                  </span>
                )}
                {model.detail?.quantization !== undefined && (
                  <span
                    className="mp-tag"
                    title={`Quantization${model.detail.publisher !== undefined ? ` · ${model.detail.publisher}` : ""}`}
                  >
                    {model.detail.quantization}
                  </span>
                )}
                {model.live === true && <span className="mp-tag live">live</span>}
                {ctx !== null && <span className="mp-tag">{ctx}</span>}
                {efforts !== null && efforts.levels.length > 0 && (
                  <span className="mp-tag">effort</span>
                )}
                {facts === undefined
                  ? vision === true && <span className="mp-tag">vision</span>
                  : <>
                      {facts.blocks.map((entry) => (
                        <span key={entry.tag} className="mp-tag block" title={entry.reason}>{entry.tag}</span>
                      ))}
                      {facts.tags.filter((tag) => !facts.blocks.some((entry) => entry.tag === tag)).map((tag) => (
                        <span key={tag} className="mp-tag">{tag}</span>
                      ))}
                    </>}
                {model.id === current && (
                  <svg viewBox="0 0 16 16" width="13" height="13" className="mp-check">
                    <path
                      d="m3.5 8.5 3 3 6-6.5"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
              </button>
            );
          })}
          {filtered.length === 0 &&
            (!allowCustom || customId.length === 0) && (
            <div className="mp-empty">
              No models match
            </div>
          )}
          {allowCustom && customId.length > 0 && !exactMatch && (
            <button
              className="mp-row custom"
              onClick={() => {
                onPick(customId);
                close();
              }}
            >
              <span className="mp-row-name">Use “{customId}”</span>
              <span className="spacer" />
              <span className="mp-tag">custom id</span>
            </button>
          )}
        </div>
        <p className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
          {modelNeedle.length === 0
            ? ""
            : matchingCount === 0
              ? "No models match"
              : matchingCount === 1
                ? "1 model"
                : `${matchingCount} models`}
        </p>
      </div>
    </div>,
    document.body,
  );
}
