/**
 * One pill for the two decisions every turn rides on: which model, and how
 * hard it thinks. "Grok 4.6 Xhigh" — the model in the plain text colour,
 * the effort in its ramp colour, one chevron.
 *
 * The menu is the Codex desktop shape: rows that read as
 * label-left/value-right and open their list beside the menu, then a
 * separator and "All models" for the searchable browser. A Speed row
 * (Standard or Fast) appears only for models whose API sells a fast tier
 * (OpenAI priority processing, Anthropic fast mode); everywhere else it is
 * absent rather than dead weight.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { MOTION, motionEnabled, usePresence } from "../motion.js";
import { leaveMenu, moveFocus, openMenuOnArrow } from "../chatKeyboard.js";
import { SideList, useSharedPickerWidth } from "./pickerSideList.js";

import { effortLevelsFor, resolvedEffort } from "../effort.js";
import { speedFromServiceTier, speedLevelsFor } from "../speed.js";
import { catalogLabel } from "../modelCatalog.js";
import { shortModelName } from "../modelNames.js";
import { effortColor } from "./EffortDial.js";

/** Rows whose cost deserves a warning line, per the Codex effort gate. */
const EXPENSIVE_EFFORTS = new Set(["xhigh", "max"]);

function capitalize(value: string): string {
  return value.length === 0 ? value : value[0]!.toUpperCase() + value.slice(1);
}

function ChevronDown(): ReactNode {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
      <path
        d="m3 4.6 3 3 3-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function ChevronRight(): ReactNode {
  return (
    <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
      <path
        d="m4.6 3 3 3-3 3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function CheckMark(): ReactNode {
  return (
    <svg viewBox="0 0 14 14" width="13" height="13" aria-hidden="true">
      <path
        d="m3.2 7.4 2.6 2.6 5-5.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** The chat's Agent row: the agent's mark and name, and its side list of agents. */
export interface ChatAgentRow {
  readonly mark: ReactNode;
  readonly label: string;
  /** How many lines the side list has, to place it before it is drawn. */
  readonly rows: number;
  readonly list: (close: () => void) => ReactNode;
}

interface SubmenuAnchor {
  readonly kind: "agent" | "model" | "effort" | "speed" | "provider";
  readonly top: number;
  readonly right: number;
  /** With the switch on: the row the list belongs to (it is placed from it), and whether the keyboard opened it. */
  readonly row?: HTMLElement;
  readonly focus?: boolean;
}

export function ModelEffortPill({
  onMenuChange, providers, onProvider,
  defaultMark,
  modelLabel,
  modelValue,
  providerId,
  modelOptions: offered,
  effortValue,
  speedValue = null,
  onPickModel,
  onModelSelected,
  onPickEffort,
  onPickSpeed,
  onBrowseAll,
  disabled = false,
  agent,
}: {
  readonly onMenuChange?: (open: boolean) => void;
  readonly providers?: readonly { value: string; label: string }[] | undefined;
  readonly onProvider?: ((id: string) => void) | undefined;
  readonly defaultMark?: ReactNode;
  readonly modelLabel: string;
  readonly modelValue: string | null;
  /**
   * The provider serving the model. The same API id can exist under
   * two providers with different effort truths (NIM's gpt-oss has a
   * documented enum; OpenRouter's copy loses the field in transit),
   * so the level lookup must be scoped.
   */
  readonly providerId?: string | undefined;
  /**
   * `note` is a row's tags, drawn under its name; `blocked` is why the row
   * cannot be picked: the row stays listed with its tags and the reason.
   */
  readonly modelOptions: readonly {
    readonly value: string;
    readonly label: string;
    readonly note?: string;
    readonly blocked?: string;
  }[];
  readonly effortValue: string | null;
  /** The stored `service_tier`; null or anything but "priority" is Standard. */
  readonly speedValue?: string | null;
  readonly onPickModel: (value: string) => void;
  /** Return to the composer after a model choice, including the current model. */
  readonly onModelSelected?: () => void;
  readonly onPickEffort?: ((value: string) => void) | undefined;
  readonly onPickSpeed?: ((value: string) => void) | undefined;
  readonly onBrowseAll: () => void;
  readonly disabled?: boolean;
  /**
   * The chat's agent, when the outside agents switch is on: its mark on the
   * pill, and an Agent row above Model and Effort whose side list holds the
   * agents, so picking the agent and its model is one control. Absent: the
   * pill is exactly as before.
   */
  readonly agent?: ChatAgentRow | undefined;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [submenu, setSubmenu] = useState<SubmenuAnchor | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** Opened from the keyboard: focus the first row once the menu is drawn. */
  const focusFirstRow = useRef(false);
  const menuId = useId();
  const listId = `${menuId}-list`;
  const parity = onMenuChange !== undefined;
  useEffect(() => { onMenuChange?.(open); }, [onMenuChange, open]);
  useLayoutEffect(() => {
    if (!open || !focusFirstRow.current) return;
    focusFirstRow.current = false;
    menuRef.current?.querySelector<HTMLElement>(".mep-row-main")?.focus();
  }, [open]);
  useEffect(() => {
    if (!parity || disabled) return;
    const show = () => {
      focusFirstRow.current = true;
      setOpen(true);
      menuRef.current?.querySelector<HTMLElement>(".mep-row-main")?.focus();
    };
    window.addEventListener("agenc:open-chat-picker", show);
    return () => window.removeEventListener("agenc:open-chat-picker", show);
  }, [parity, disabled]);
  /** The moment the pointer toggled, so the paired click doesn't re-toggle. */
  const pointerToggleAt = useRef(0);

  /**
   * Names come from the catalog's vendor-styled label, shortened —
   * "MiniMax M3", "Kimi K3", "5.6 Sol" — never from the composer's
   * legacy lowercase compaction. Ids the catalog doesn't know (live
   * listings) go through the same shortener, which brand-cases them.
   */
  const displayName = (value: string, fallback?: string): string =>
    shortModelName(
      catalogLabel(value, providerId ?? null) ?? fallback ?? value,
    );

  // The chat's own model always stands in its list, also when it is not one of the few offered there.
  const modelOptions = offered.length > 0 && modelValue && !offered.some((option) => option.value === modelValue)
    ? [...offered, { value: modelValue, label: modelLabel }] : offered;

  const pillName =
    modelValue !== null && modelValue.length > 0
      ? displayName(modelValue, modelLabel)
      : shortModelName(modelLabel);
  const selectedPillName = providerId === "deepseek" && pillName.startsWith("DeepSeek ")
    ? pillName.slice("DeepSeek ".length) : pillName;

  const levels = effortLevelsFor(modelValue, providerId ?? null);
  const activeLevel =
    levels.find((level) => level.value === resolvedEffort(modelValue, effortValue, providerId));
  const showEffort = onPickEffort !== undefined && levels.length > 0;
  const color = effortColor(activeLevel?.value ?? null);
  const speedLevels = speedLevelsFor(modelValue, providerId ?? null);
  const activeSpeed = speedFromServiceTier(speedValue);
  const activeSpeedLevel = speedLevels.find((level) => level.value === activeSpeed);
  const showSpeed = onPickSpeed !== undefined && speedLevels.length > 0;

  const [closing, setClosing] = useState(false);
  const closeTimer = useRef<number | null>(null);
  // With the switch on, the trigger stretches to the open menu's width (and back as it closes).
  useSharedPickerWidth(parity, open && !closing, { wrap: rootRef, menu: menuRef, trigger: triggerRef },
    [agent?.label, selectedPillName, showEffort ? activeLevel?.value : "", showSpeed ? activeSpeed : ""].join("|"));

  /**
   * Closing is a small exit, not a disappearance: the menu fades down
   * while the pill shrinks back to its resting width, both on the same
   * clock. State drops only after the exit has played.
   */
  const close = (): void => {
    if (closeTimer.current !== null) return;
    setClosing(true);
    setSubmenu(null);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      setClosing(false);
      setOpen(false);
    }, 150);
  };

  useEffect(
    () => () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (rootRef.current?.contains(target) === true) return;
      // Submenus are portalled to the body, outside this tree.
      if (
        target instanceof Element &&
        target.closest(".mep-submenu") !== null
      ) {
        return;
      }
      close();
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (!parity) { close(); return; }
      if (event.defaultPrevented) return;
      const focused = document.activeElement;
      const inside = focused instanceof Element && (rootRef.current?.contains(focused) === true || focused.closest(".mep-submenu") !== null);
      close();
      if (inside) triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /**
   * Hang a submenu off its row, opening toward the free side. The pill
   * lives at the window's right edge, so lists open to the LEFT of the
   * menu — the mirror of the Codex screenshot, same anatomy.
   */
  // Motion system: a side list fades out on its own clock instead of vanishing.
  const motion = motionEnabled();
  const lastSub = useRef<SubmenuAnchor | null>(null);
  if (submenu !== null) lastSub.current = submenu;
  const subPresence = usePresence(open && submenu !== null, MOTION.quick);
  const shownSub = submenu ?? (motion && subPresence.mounted ? lastSub.current : null);

  const anchorSubmenu = (
    kind: SubmenuAnchor["kind"],
    row: HTMLElement,
    keyboard = false,
  ): void => {
    if (parity) {
      // Placed by SideList from the drawn row, menu and list.
      setSubmenu({ kind, top: 0, right: 0, row: row.closest<HTMLElement>(".mep-row") ?? row, focus: keyboard });
      return;
    }
    const rect = row.getBoundingClientRect();
    const rows =
      kind === "agent"
        ? agent?.rows ?? 1
        : kind === "model"
        ? Math.max(1, modelOptions.length)
        : kind === "speed"
          ? speedLevels.length
          : levels.length;
    const height = parity ? Math.min(window.innerHeight * 0.55, 16 + (kind === "provider" ? providers?.length ?? 1 : rows) * 38) : 16 + rows * 38;
    const top = Math.min(
      Math.max(8, rect.top - 8),
      Math.max(8, (parity ? rootRef.current?.getBoundingClientRect().top ?? window.innerHeight : window.innerHeight) - height - 8),
    );
    setSubmenu({
      kind,
      top,
      right: window.innerWidth - rect.left + 8,
    });
  };

  /** With the switch on, an arrow on a row opens its list from the keyboard. */
  const rowProps = (kind: SubmenuAnchor["kind"]) => parity ? {
    tabIndex: -1,
    "aria-haspopup": "menu" as const,
    "aria-expanded": submenu?.kind === kind,
    "aria-controls": submenu?.kind === kind ? listId : undefined,
    onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      anchorSubmenu(kind, event.currentTarget, true);
    },
  } : {};

  /** The open side list's items: the same for both placements. */
  const subItems = shownSub === null ? null : (
    <>
      {shownSub.kind === "agent" && agent?.list(() => { if (parity) triggerRef.current?.focus(); close(); })}
      {shownSub.kind === "model" && modelOptions.length === 0 && (
        <div className="mep-sub-empty" role="status">
          No models available
        </div>
      )}
      {shownSub.kind === "provider" ? providers?.map(row => <button key={row.value} type="button" className="mep-sub-item" role="menuitemradio"
        aria-checked={row.value === providerId} onClick={() => { if (!parity) close(); if (row.value !== providerId) onProvider?.(row.value); }}>
        {row.label}{row.value === providerId && <CheckMark />}</button>) : shownSub.kind === "agent"
        ? null
        : shownSub.kind === "model"
        ? modelOptions.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              aria-checked={option.value === modelValue}
              className={option.blocked === undefined ? "mep-sub-item" : "mep-sub-item blocked"}
              {...(option.blocked !== undefined ? { disabled: true, title: option.blocked } : {})}
              onClick={() => {
                if (option.blocked !== undefined) return;
                if (!parity) close();
                if (option.value !== modelValue) onPickModel(option.value);
                if (!parity) onModelSelected?.();
              }}
            >
              {option.note === undefined ? (
                <span className="mep-sub-title">
                  {parity ? option.label : displayName(option.value, option.label)}
                </span>
              ) : (
                // The tags read under the name; a blocked row's tags start
                // with what stops it, and its title says why in a sentence.
                <span className="mep-sub-copy">
                  <span className="mep-sub-title">
                    {parity ? option.label : displayName(option.value, option.label)}
                  </span>
                  <span className="mep-sub-note">{option.note}</span>
                </span>
              )}
              {option.value === modelValue && (
                <span className="mep-sub-check">
                  <CheckMark />
                </span>
              )}
            </button>
          ))
        : shownSub.kind === "speed"
          ? speedLevels.map((level) => (
              <button
                key={level.value}
                type="button"
                role="menuitemradio"
                aria-checked={level.value === activeSpeed}
                className="mep-sub-item"
                onClick={() => {
                  if (!parity) close();
                  if (level.value !== activeSpeed) onPickSpeed?.(level.value);
                }}
              >
                <span className="mep-sub-copy">
                  <span className="mep-sub-title">{level.label}</span>
                  {!parity && level.note !== undefined && (
                    <span className="mep-sub-note">{level.note}</span>
                  )}
                </span>
                {level.value === activeSpeed && (
                  <span className="mep-sub-check">
                    <CheckMark />
                  </span>
                )}
              </button>
            ))
        : levels.map((level) => (
            <button
              key={level.value}
              type="button"
              role="menuitemradio"
              aria-checked={level.value === activeLevel?.value}
              className="mep-sub-item"
              onClick={() => {
                if (!parity) close();
                if (level.value !== effortValue) onPickEffort?.(level.value);
              }}
            >
              <span className="mep-sub-copy">
                <span className="mep-sub-title">{level.label}</span>
                {!parity && EXPENSIVE_EFFORTS.has(level.value) && (
                  <span className="mep-sub-note">
                    Consumes usage limits faster
                  </span>
                )}
              </span>
              {level.value === activeLevel?.value && (
                <span className="mep-sub-check">
                  <CheckMark />
                </span>
              )}
            </button>
          ))}
    </>
  );

  return (
    <div className={parity ? "mep-wrap conversation-picker" : "mep-wrap"} ref={rootRef}
      onKeyDown={parity && open ? event => { leaveMenu(event, triggerRef.current, close); } : undefined}>
      <button
        ref={triggerRef}
        type="button"
        className={`mep-pill${open && !closing ? " open" : ""}`}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={parity ? open && !closing : open}
        aria-controls={parity && open ? menuId : undefined}
        aria-label={parity ? [agent?.label, `Model ${selectedPillName}`, showEffort && activeLevel ? `${activeLevel.label} effort` : null, showSpeed && activeSpeed === "priority" ? "Fast" : null].filter(Boolean).join(", ") : undefined}
        onKeyDown={parity && !open ? openMenuOnArrow : undefined}
        title={
          showEffort && activeLevel !== undefined
            ? `${modelLabel} · ${activeLevel.label} effort`
            : modelLabel
        }
        /* Pointerdown, like a native menu bar: the press toggles. The
           paired click is swallowed by the timestamp guard so pointer
           input never toggles twice; keyboard activation (Enter/Space)
           arrives as a bare click and still works. */
        onPointerDown={(event) => {
          if (disabled) return;
          event.preventDefault();
          pointerToggleAt.current = Date.now();
          if (open) close();
          else setOpen(true);
        }}
        onClick={() => {
          if (disabled) return;
          if (Date.now() - pointerToggleAt.current < 400) return;
          if (open) close();
          else {
            focusFirstRow.current = parity;
            setOpen(true);
          }
        }}
      >
        {agent?.mark ?? defaultMark}
        {/* Keyed so a change re-runs the entrance rise, as the old chip did. */}
        <span className="mep-pill-model" key={selectedPillName}>
          {selectedPillName}
        </span>
        {/* The chat's look (parity) sets the effort's grey in its stylesheet. */}
        {showEffort && activeLevel !== undefined && (
          <span
            className="mep-pill-effort"
            key={`effort-${activeLevel.value}`}
            style={parity ? undefined : { color }}
          >
            {capitalize(activeLevel.short)}
          </span>
        )}
        {showSpeed && activeSpeed === "priority" && (
          <span
            className="mep-pill-effort mep-pill-speed"
            key="speed-fast"
            style={parity ? undefined : { color: "var(--text-secondary)" }}
          >
            Fast
          </span>
        )}
        <span className="mep-pill-chevron">
          <ChevronDown />
        </span>
      </button>

      {open && (
        <div className={`mep-menu${closing ? " closing" : ""}`} role="menu" ref={menuRef} id={parity ? menuId : undefined} aria-label={parity ? "Chat settings" : undefined} inert={parity && closing}
          {...(parity ? { onKeyDown: (event: ReactKeyboardEvent) => { moveFocus(event, menuRef.current, ".mep-row-main"); } } : {})}>
          {agent !== undefined && (
            <div
              className={`mep-row${submenu?.kind === "agent" ? " armed" : ""}`}
              onMouseEnter={(event) => anchorSubmenu("agent", event.currentTarget)}
            >
              <button
                type="button"
                role="menuitem"
                className="mep-row-main"
                onClick={(event) =>
                  anchorSubmenu("agent", event.currentTarget.parentElement!, parity && event.detail === 0)
                }
                {...rowProps("agent")}
              >
                <span className="mep-row-label">Agent</span>
                <span className="mep-row-value">{agent.label}</span>
                <span className="mep-row-chevron">
                  <ChevronRight />
                </span>
              </button>
            </div>
          )}
          <div
            className={`mep-row${submenu?.kind === "model" ? " armed" : ""}`}
            onMouseEnter={(event) => anchorSubmenu("model", event.currentTarget)}
          >
            <button
              type="button"
              role="menuitem"
              className="mep-row-main"
              onClick={(event) =>
                anchorSubmenu("model", event.currentTarget.parentElement!, parity && event.detail === 0)
              }
              {...rowProps("model")}
            >
              <span className="mep-row-label">Model</span>
              <span className="mep-row-value">{parity ? catalogLabel(modelValue ?? "", providerId ?? null) ?? modelLabel : pillName}</span>
              <span className="mep-row-chevron">
                <ChevronRight />
              </span>
            </button>
          </div>

          {showEffort && (
            <div
              className={`mep-row${submenu?.kind === "effort" ? " armed" : ""}`}
              onMouseEnter={(event) =>
                anchorSubmenu("effort", event.currentTarget)
              }
            >
              <button
                type="button"
                role="menuitem"
                className="mep-row-main"
                onClick={(event) =>
                  anchorSubmenu("effort", event.currentTarget.parentElement!, parity && event.detail === 0)
                }
                {...rowProps("effort")}
              >
                <span className="mep-row-label">Effort</span>
                <span className="mep-row-value">{activeLevel?.label ?? "Default"}</span>
                <span className="mep-row-chevron">
                  <ChevronRight />
                </span>
              </button>
            </div>
          )}

          {showSpeed && activeSpeedLevel !== undefined && (
            <div
              className={`mep-row${submenu?.kind === "speed" ? " armed" : ""}`}
              onMouseEnter={(event) =>
                anchorSubmenu("speed", event.currentTarget)
              }
            >
              <button
                type="button"
                role="menuitem"
                className="mep-row-main"
                onClick={(event) =>
                  anchorSubmenu("speed", event.currentTarget.parentElement!, parity && event.detail === 0)
                }
                {...rowProps("speed")}
              >
                <span className="mep-row-label">Speed</span>
                <span className="mep-row-value">{activeSpeedLevel.label}</span>
                <span className="mep-row-chevron">
                  <ChevronRight />
                </span>
              </button>
            </div>
          )}

          {parity && providers && onProvider && <div className="mep-row" onMouseEnter={event => anchorSubmenu("provider", event.currentTarget)}>
            <button type="button" role="menuitem" className="mep-row-main" onClick={event => anchorSubmenu("provider", event.currentTarget, event.detail === 0)}
              {...rowProps("provider")}>
              <span className="mep-row-label">Provider</span><span className="mep-row-value">{providers.find(row => row.value === providerId)?.label}</span>
              <span className="mep-row-chevron"><ChevronRight /></span>
            </button>
          </div>}
          {!parity && <><div className="mep-separator" role="separator" />

          <button
            type="button"
            role="menuitem"
            className="mep-row-main mep-all-models"
            onClick={() => {
              close();
              onBrowseAll();
            }}
          >
            <span className="mep-row-label">All models</span>
            <span className="mep-row-chevron">
              <ChevronRight />
            </span>
          </button></>}
        </div>
      )}

      {subPresence.mounted &&
        shownSub !== null &&
        (parity && shownSub.row !== undefined ? (
          <SideList
            key={shownSub.kind}
            row={shownSub.row} id={listId} label={capitalize(shownSub.kind)}
            menu={menuRef.current}
            className="mep-submenu chat-picker-list"
            state={motion ? subPresence.state : undefined}
            focus={shownSub.focus === true}
            onLeave={() => setSubmenu(null)}
            onBack={() => {
              setSubmenu(null);
              shownSub.row?.querySelector<HTMLElement>(".mep-row-main")?.focus();
            }}
          >
            {subItems}
          </SideList>
        ) : createPortal(
          <div
            className={parity ? "mep-submenu chat-picker-list" : "mep-submenu"}
            key={motion ? shownSub.kind : undefined}
            data-state={motion ? subPresence.state : undefined}
            role="menu"
            style={{ top: shownSub.top, right: shownSub.right }}
            onMouseLeave={() => setSubmenu(null)}
          >
            {subItems}
          </div>,
          document.body,
        ))}
    </div>
  );
}
