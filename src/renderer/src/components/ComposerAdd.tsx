/**
 * The composer's "+" menu: one place to attach something, start a mode, or
 * reach a plugin, in place of the separate paperclip and microphone.
 *
 * Files and audio act directly. The modes pin an icon beside the permission
 * chip and only add their wording when the message is sent, so the input
 * stays the user's. Picking a model lives in its own chip on the other side.
 *
 * In an outside agent's chat (timeline switch on, `agent`) it lists only what
 * that agent can do, in its own words (agentAddMenu.ts), and nothing at all
 * draws no "+".
 */

import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { useChatMenuButton } from "../chatKeyboard.js";
import { timelineEnabled } from "../timeline.js";
import { setPluginStatus, settingsCache } from "../settingsData.js";
import type { PluginStatusInfo } from "../../../shared/types.js";
import { FolderIcon } from "./ActionIcons.js";
import { COMPOSER_ADD_MODES, COMPOSER_MODES } from "./composerModes.js";
import { agentAddEmpty, agentAddRows, agentModeAfterPick, type AgentAddMenu, type AgentAddRow } from "./agentAddMenu.js";

interface Entry {
  readonly key: string;
  readonly label: string;
  readonly hint?: string;
  readonly icon: ReactNode;
  readonly run: () => void;
  /** Leaves the sheet open, for a row that is its own stop button. */
  readonly keepOpen?: boolean;
  /** Attaches something; the others are modes that are on or off. */
  readonly attaches?: boolean;
}

const stroke = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.35,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
};

const PAPERCLIP_ICON = (
  <svg viewBox="0 0 16 16" width="16" height="16">
    <path d="M12.5 7.5 8 12a2.8 2.8 0 0 1-4-4l4.6-4.6a1.9 1.9 0 0 1 2.7 2.7L6.6 10.7a1 1 0 0 1-1.4-1.4l4.3-4.3" {...stroke} />
  </svg>
);

/** An agent's own mode: its plan mode wears the plan icon, any other a small switch. */
export function agentModeIcon(id: string, label: string): ReactNode {
  if (/plan/i.test(id) || /plan/i.test(label)) return COMPOSER_MODES.find((mode) => mode.key === "plan")?.icon;
  return (
    <svg viewBox="0 0 16 16" width="16" height="16">
      <rect x="1.8" y="4.4" width="12.4" height="7.2" rx="3.6" {...stroke} />
      <circle cx="5.4" cy="8" r="1.8" {...stroke} />
    </svg>
  );
}

export function ComposerAdd({
  onAttach,
  onAttachFolder,
  attachDisabled,
  activeModes,
  onToggleMode,
  onInsert,
  agent,
}: {
  readonly attachDisabled?: string;
  readonly onAttach: () => void;
  /** Where one window cannot offer files and folders together, folders are a row of their own. */
  readonly onAttachFolder?: () => void;
  /** Which modes are pinned beside the permission chip. */
  readonly activeModes: readonly string[];
  readonly onToggleMode: (key: string) => void;
  /** Still used by the plugin rows, which do seed the input. */
  readonly onInsert: (text: string) => void;
  /** An outside agent's chat: only what that agent takes and offers. */
  readonly agent?: AgentAddMenu;
}): ReactNode {
  const [open, setOpen] = useState<{
    readonly bottom: number;
    readonly left: number;
    readonly width: number;
  } | null>(null);
  const [plugins, setPlugins] = useState<PluginStatusInfo | null>(
    settingsCache.plugins,
  );
  const look = timelineEnabled();
  const { triggerRef, menuRef, triggerProps, menuProps } = useChatMenuButton(look, open !== null, () => setOpen(null));

  useEffect(() => {
    if (open === null) return;
    // The cached snapshot renders instantly; this refresh keeps it honest.
    // An outside agent's chat lists no plugins: they are Core's.
    if (agent === undefined) void window.agenc
      .pluginStatus()
      .then((status) => {
        setPluginStatus(status);
        setPlugins(status);
      })
      .catch(() => undefined);
    const onDown = (event: MouseEvent): void => {
      // "+" itself closes the menu on its click: closing here too reopened it on that click.
      if (event.target instanceof Node && triggerRef.current?.contains(event.target) === true) return;
      if (
        menuRef.current !== null &&
        event.target instanceof Node &&
        !menuRef.current.contains(event.target)
      ) {
        setOpen(null);
      }
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOpen(null);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const close = (run: () => void) => () => {
    if (look) triggerRef.current?.focus();
    setOpen(null);
    run();
  };

  /** For a row that acts without dismissing the sheet behind it. */
  const inPlace = (run: () => void) => () => run();

  const entries: readonly Entry[] = [
    {
      key: "files",
      label: onAttachFolder === undefined ? "Files and folders" : "Files",
      icon: PAPERCLIP_ICON,
      run: onAttach,
      attaches: true,
    },
    ...(onAttachFolder === undefined ? [] : [{ key: "folders", label: "Folders", icon: <FolderIcon />, run: onAttachFolder, attaches: true }]),
    ...COMPOSER_ADD_MODES.map((mode) => ({
      key: mode.key,
      label: mode.label,
      hint: mode.hint,
      icon: mode.icon,
      run: () => onToggleMode(mode.key),
    })),
  ];

  // An outside agent that takes nothing and offers no mode gets no "+".
  if (agent !== undefined && agentAddEmpty(agent)) return null;
  const agentRows = agent === undefined ? [] : agentAddRows(agent);
  const agentRow = (row: AgentAddRow): ReactNode => (
    <button
      key={row.key}
      {...(row.waiting !== undefined ? { disabled: true, title: row.waiting } : {})}
      {...(look ? { role: row.mode ? "menuitemcheckbox" : "menuitem", tabIndex: -1, "aria-label": row.label,
        "aria-checked": row.mode ? row.checked : undefined } : row.mode !== undefined ? { "aria-pressed": row.checked } : {})}
      className={`add-item ${row.checked ? "on" : ""}`}
      onClick={close(() => {
        if (row.mode === undefined) { onAttach(); return; }
        const next = agent?.modes == null ? undefined : agentModeAfterPick(agent.modes, row.mode);
        if (next !== undefined) agent?.onMode(next);
      })}
    >
      <span className="add-icon">{row.mode === undefined ? PAPERCLIP_ICON : agentModeIcon(row.mode, row.label)}</span>
      <span className="add-copy">
        <span className="add-label">{row.label}</span>
      </span>
      {row.checked && <span className="add-check">✓</span>}
    </button>
  );

  return (
    <>
      <button
        ref={triggerRef}
        {...triggerProps}
        className={`composer-icon add-btn ${open !== null ? "on" : ""}`}
        title="Add"
        aria-label="Add"
        onClick={(event) => {
          if (open !== null) {
            setOpen(null);
            return;
          }
          agent?.onOpen();
          // Measured from the composer, not the button: the sheet matches
          // the input's width and sits on its top edge, like the queue.
          const composer =
            event.currentTarget.closest(".composer") ?? event.currentTarget;
          const rect = composer.getBoundingClientRect();
          setOpen({
            bottom: window.innerHeight - rect.top,
            left: rect.left + 22,
            width: rect.width - 44,
          });
        }}
      >
        <svg viewBox="0 0 16 16" width="17" height="17" aria-hidden="true">
          <path d="M8 3.4v9.2M3.4 8h9.2" {...stroke} strokeWidth={1.5} />
        </svg>
      </button>

      {open !== null && agent !== undefined && agentRows.length > 0 &&
        createPortal(
          <div
            className="add-menu composer-add-menu"
            ref={menuRef}
            {...menuProps} aria-label={look ? "Add" : undefined}
            style={{ bottom: open.bottom, left: open.left, width: open.width }}
          >
            {agentRows.some((row) => row.group === "add") && <div className="add-head">Add</div>}
            {agentRows.filter((row) => row.group === "add").map(agentRow)}
            {/* A set of modes where one is always on (an ACP agent's) gets a heading of its own. */}
            {agentRows.some((row) => row.group === "mode") && <div className="add-head">Mode</div>}
            {agentRows.filter((row) => row.group === "mode").map(agentRow)}
          </div>,
          document.body,
        )}

      {open !== null && agent === undefined &&
        createPortal(
          <div
            className="add-menu composer-add-menu"
            ref={menuRef}
            {...menuProps} aria-label={look ? "Add" : undefined}
            style={{ bottom: open.bottom, left: open.left, width: open.width }}
          >
            <div className="add-head">Add</div>
            {entries.map((entry) => (
              <button
                key={entry.key}
                {...(look ? { role: entry.attaches ? "menuitem" : "menuitemcheckbox", tabIndex: -1, "aria-label": entry.label,
                  "aria-checked": entry.attaches ? undefined : activeModes.includes(entry.key) } : {})}
                {...(entry.attaches && attachDisabled ? { disabled: true, title: attachDisabled } : {})}
                className={`add-item ${
                  activeModes.includes(entry.key) ? "on" : ""
                }`}
                onClick={
                  entry.keepOpen === true
                    ? inPlace(entry.run)
                    : close(entry.run)
                }
              >
                <span className="add-icon">{entry.icon}</span>
                <span className="add-copy">
                  <span className="add-label">{entry.label}</span>
                  {entry.hint !== undefined && (
                    <span className="add-hint">{entry.hint}</span>
                  )}
                </span>
                {activeModes.includes(entry.key) && (
                  <span className="add-check">✓</span>
                )}
              </button>
            ))}

            {plugins !== null &&
              plugins.plugins.some((plugin) => plugin.installed && plugin.enabled) && (
              <>
                <div className="add-head">Plugins</div>
                {plugins.plugins
                  .filter((plugin) => plugin.installed && plugin.enabled)
                  .map((plugin) => (
                    <button
                      key={plugin.id}
                      {...(look ? { role: "menuitem", tabIndex: -1, "aria-label": plugin.displayName } : {})}
                      className="add-item"
                      onClick={close(() =>
                        onInsert(`@${plugin.id.split("@")[0]} `),
                      )}
                    >
                      <span className="add-icon add-icon-plugin">
                        {plugin.logo?.startsWith("agenc-media://") === true ? (
                          <img src={plugin.logo} alt="" />
                        ) : (
                          plugin.displayName.slice(0, 1).toUpperCase()
                        )}
                      </span>
                      <span className="add-copy">
                        <span className="add-label">{plugin.displayName}</span>
                        <span className="add-desc">{plugin.description}</span>
                      </span>
                    </button>
                  ))}
              </>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
