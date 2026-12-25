/**
 * Message composer: the double white card from the Figma design. Left:
 * model and permission chips (defaults for new sessions, with an
 * apply-via-fork shortcut). Right: model controls and send/stop.
 * Enter sends by default. The Shortcuts setting can require Ctrl/Cmd+Enter.
 */

import { isWindowVisible, onWindowVisibility } from "../windowVisibility.js";
import { ModifiedSend, sendsMessage } from "../sendShortcut.js";
import { setChatDraft, useChatDraft } from "../chatDrafts.js";
import { recalledMessage, type Recall } from "../sentHistory.js";
import { useTypeToComposer } from "../typeToComposer.js";
import type { LocalModelDetail } from "../../../shared/types.js";
import { cachedLiveModels, LIVE_MODEL_FRESH_MS, liveModelKey, onLiveModelsStale, storeLiveModels } from "../liveModelCache.js";
import { readLiveModels } from "../liveModels.js";
import { pickerMenuOption } from "../openRouterRows.js";
import { planDroppedTransfer, transferCarriesAttachable } from "../composerDrop.js";
import {
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_PROVIDER_ID,
} from "../../../shared/zaiProvider.js";
import {
  MAX_NATIVE_IMAGE_SOURCE_BYTES,
  isFolderPath,
  isNativeImagePath,
  nativeImageCandidates,
  providerAcceptsNativeImageSourceBytes,
  nativeImageSourceBytes,
  nativeImageTransportHint,
} from "../../../shared/promptAttachments.js";
import { pluginStatusSnapshot, setPluginStatus, subscribePluginStatus } from "../settingsData.js";
import {
  agentCommandItems,
  composerArgumentHint,
  detectComposerMention,
  composerDesktopCommands,
  type ComposerMentionState,
  composerMentionCatalog,
  currentComposerMention,
  insertComposerMention,
  matchComposerMentions,
  moveComposerMentionIndex,
  runComposerAction,
  type ComposerMentionItem,
} from "../composerMentions.js";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type SetStateAction,
} from "react";

import { ComposerAction } from "./ComposerAction.js";
import { useWhisperMode } from "../whisperMode.js";
import { agentModeIcon, ComposerAdd } from "./ComposerAdd.js";
import { ComposerCaret } from "./ComposerCaret.js";
import {
  COMPOSER_MODES,
  composerModesAfterSend,
  composerModesAfterRuntimeAuthority,
  displayedComposerModes,
  isEnforcedMode,
  isExclusiveMode,
  modeKeyForPermission,
  ModeChip,
  modePermission,
  modePrefix,
  toggleComposerMode,
} from "./composerModes.js";
import { textAsksForPlan } from "./planIntent.js";
import { rootZoom, useSharedPickerWidth } from "./pickerSideList.js";
import { mediaSrc } from "./MediaImage.js";
import { ModelEffortPill } from "./ModelEffortPill.js";
import { ResponseDetailSelector } from "./ResponseDetailSelector.js";
import type { SessionVerbosity } from "../../../shared/responseDetail.js";
import { PermissionSelector } from "./PermissionSelector.js";
import { catalogContextWindow, modelsForProvider } from "../modelCatalog.js";
import { PROVIDER_CATALOG } from "../providerCatalog.js";
import {
  modelsForPicker,
  providerHasAuthoritativeModelDiscovery,
} from "../modelPickerModels.js";
import { ModelPickerDialog, type PickerModel } from "./ModelPickerDialog.js";
import { agentLabel, AGENT_LIST_ROWS, AgentList, RecipientMarks, AgentPicker, useOutsideAgents, type AgentPickerProps } from "./AgentPicker.js";
import "./agent-picker.css";
import {
  MAX_VOICE_NOTE_BYTES,
  formatComposerContent,
  isAudioPath,
  preferredAudioProvider,
  sanitizeTranscriptionError,
  voiceNotesReadyForSend,
  type VoiceNoteState,
} from "../audioNotes.js";
import { VoiceTranscriptionGenerations } from "../voiceTranscription.js";
import {
  routeComposerSubmission,
  type ResolveToolCallCommand,
} from "../resolveCommand.js";
import { ResolveAttestationDialog } from "./ResolveAttestationDialog.js";
import { isOutsideTextFile, MAX_OUTSIDE_TEXT_BYTES } from "../../../shared/outsideAttachments.js";
import { useOutsideCommands } from "../useOutsideCommands.js";
import { pictureName } from "./timeline/PictureViewer.js";
import { timelineEnabled } from "../timeline.js";
import { useOutsideModes } from "../useOutsideModes.js";
import { OutsideModeChoices, OutsidePermissionChoices, type OutsidePermission } from "./OutsideChatControls.js";
import { outsidePermissionChoices } from "../../../shared/outsideAgents.js";
export interface WorkspaceOption {
  readonly cwd: string;
  readonly name: string;
}

export interface WorkspaceConfig {
  /** Current workspace name (folder basename) or a choose prompt. */
  readonly label: string;
  /** Undefined = not chosen yet; null = managed scratch directory outside Projects. */
  readonly value: string | null | undefined;
  readonly options: readonly WorkspaceOption[];
  readonly onPick: (cwd: string) => void;
  /** Native folder picker for a brand-new workspace. */
  readonly onBrowse: () => void;
  /** Use the managed scratch workspace without filing the session as a project. */
  readonly onClear: () => void | Promise<void>;
}

function FolderIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
      <path
        d="M1.8 4.2c0-.8.6-1.4 1.4-1.4h2.9l1.5 1.6h5.2c.8 0 1.4.6 1.4 1.4v6c0 .8-.6 1.4-1.4 1.4H3.2c-.8 0-1.4-.6-1.4-1.4v-7.6Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function WorkspaceCheckIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path
        d="m2.7 8.4 3.2 3.1 7.4-7.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function WorkspacePlusIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="M8 2.5v11M2.5 8h11" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function WorkspaceNoneIcon(): ReactNode {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      <path d="m3.1 3.1 9.8 9.8m0-9.8-9.8 9.8" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
    </svg>
  );
}

function workspaceParentLabel(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.at(-2) ?? cwd;
}

/** Full-width project band behind the input, with search, known workspaces
 *  and a native new-workspace picker. */
function WorkspaceChip({ config, compact }: { readonly config: WorkspaceConfig; readonly compact: boolean }): ReactNode {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuMaxHeight, setMenuMaxHeight] = useState(360);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listId = useId();

  const closeMenu = (restoreFocus: boolean): void => {
    setOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  };

  useEffect(() => {
    if (!open) return;
    setQuery("");
    const onPointerDown = (event: MouseEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        closeMenu(false);
      }
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        closeMenu(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("focusin", onFocusIn);
    };
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    if (compact) {
      const list = menuRef.current;
      const row = list?.querySelector<HTMLButtonElement>(".ws-row.project.selected")
        ?? list?.querySelector<HTMLButtonElement>(".ws-row.project")
        ?? list?.querySelector<HTMLButtonElement>(".ws-row.new");
      row?.focus({ preventScroll: true });
    }
    const measure = (): void => {
      const anchorTop = rootRef.current?.getBoundingClientRect().top ?? 372;
      const panelTop =
        rootRef.current
          ?.closest<HTMLElement>(".panel")
          ?.getBoundingClientRect().top ?? 0;
      setMenuMaxHeight(
        Math.max(96, Math.min(360, Math.floor(anchorTop - panelTop - 20))),
      );
      // The look's tab: its menu may grow from the tab's left edge as far as the composer's right edge, no further.
      const wrap = rootRef.current;
      const row = wrap?.closest<HTMLElement>(".composer-project-row");
      if (compact && wrap && row) {
        const room = (row.getBoundingClientRect().right - wrap.getBoundingClientRect().left) / rootZoom();
        wrap.style.setProperty("--ws-menu-room", `${Math.max(0, Math.floor(room))}px`);
      }
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [open, compact]);
  // The look: the tab and its open menu are one width, as the model picker's trigger and menu are. The menu opens at
  // the tab's own width and is wider only when a row needs it (a long project name); the tab stretches to it.
  useSharedPickerWidth(compact, open, { wrap: rootRef, menu: menuRef, trigger: triggerRef }, config.label);

  const needle = query.trim().toLowerCase();
  const options =
    needle.length === 0
      ? config.options
      : config.options.filter(
          (option) =>
            option.name.toLowerCase().includes(needle) ||
            option.cwd.toLowerCase().includes(needle),
        );

  const duplicateProjectNames = new Set(
    config.options
      .map((option) => option.name.toLocaleLowerCase())
      .filter(
        (name, index, names) =>
          names.indexOf(name) !== names.lastIndexOf(name),
      ),
  );

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMenu(true);
      return;
    }
    if (
      event.key !== "ArrowDown" &&
      event.key !== "ArrowUp" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }
    if (
      event.target instanceof HTMLInputElement &&
      (event.key === "Home" || event.key === "End")
    ) {
      return;
    }
    const rows = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>(".ws-row:not(:disabled)") ?? [],
    );
    if (rows.length === 0) return;
    event.preventDefault();
    const current = rows.indexOf(event.target as HTMLButtonElement);
    const nextIndex =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? rows.length - 1
          : current < 0
            ? event.key === "ArrowUp"
              ? rows.length - 1
              : 0
            : (current + (event.key === "ArrowDown" ? 1 : -1) + rows.length) %
              rows.length;
    rows[nextIndex]?.focus();
  };

  return (
    <div className="composer-ws-wrap" ref={rootRef}>
      <button
        ref={triggerRef}
        className="composer-ws"
        title="Workspace for new sessions"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (open && event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            closeMenu(true);
          }
        }}
      >
        <FolderIcon />
        <span className="composer-ws-label">{config.label}</span>
      </button>
      {open && (
        <div
          ref={menuRef}
          id={listId}
          className="ws-menu"
          role="dialog"
          aria-label="Choose workspace"
          style={
            {
              "--ws-menu-max-height": `${menuMaxHeight}px`,
            } as CSSProperties
          }
          onKeyDown={onMenuKeyDown}
        >
          {!compact && <div className="ws-search">
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
              <circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" strokeWidth="1.4" />
              <path d="m10.6 10.6 3 3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
            <input
              autoFocus
              type="text"
              aria-label="Search projects"
              aria-controls={`${listId}-projects`}
              placeholder="Search projects"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>}
          <div className="ws-list" id={`${listId}-projects`}>
            {options.map((option) => {
              const selected = option.cwd === config.value;
              const duplicateName = duplicateProjectNames.has(
                option.name.toLocaleLowerCase(),
              );
              return (
                <button
                  key={option.cwd}
                  className={`ws-row project${selected ? " selected" : ""}`}
                  title={option.cwd}
                  aria-label={`${option.name}, ${option.cwd}`}
                  aria-current={selected ? "true" : undefined}
                  onClick={() => {
                    config.onPick(option.cwd);
                    closeMenu(true);
                  }}
                >
                  <FolderIcon />
                  <span className="ws-name">{option.name}</span>
                  {duplicateName && (
                    <span className="ws-hint">
                      {workspaceParentLabel(option.cwd)}
                    </span>
                  )}
                  {selected && (
                    <span className="ws-check">
                      <WorkspaceCheckIcon />
                    </span>
                  )}
                </button>
              );
            })}
            {options.length === 0 && (
              <div className="ws-empty" role="status" aria-live="polite">
                {compact ? "No projects yet" : "No projects match"}
              </div>
            )}
          </div>
          <div className="ws-actions">
            <button
              className="ws-row new"
              onClick={() => {
                closeMenu(true);
                config.onBrowse();
              }}
            >
              <WorkspacePlusIcon />
              <span className="ws-name">New project</span>
            </button>
            <button
              className={`ws-row none${config.value === null ? " selected" : ""}`}
              aria-current={config.value === null ? "true" : undefined}
              onClick={() => {
                closeMenu(true);
                void Promise.resolve(config.onClear()).catch(() => {});
              }}
            >
              <WorkspaceNoneIcon />
              <span className="ws-name">Don&apos;t work in a project</span>
              {config.value === null && (
                <span className="ws-check">
                  <WorkspaceCheckIcon />
                </span>
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export interface ComposerChipConfig {
  readonly modelLabel: string;
  readonly onOpenModelChoice?: (() => void) | undefined;
  /** The active model's id, so the chip knows its verified effort dial. */
  readonly modelValue?: string;
  /** Active provider id + display name, for the model browser dialog. */
  readonly providerId?: string;
  readonly providerName?: string;
  /** Providers the browser dialog can switch to in place. */
  readonly providerOptions?: readonly {
    readonly value: string;
    readonly label: string;
    readonly kind?: string;
  }[];
  readonly onPickProvider?: (value: string) => void;
  readonly modelOptions: readonly { readonly value: string; readonly label: string }[];
  readonly onPickModel: (value: string) => void;
  readonly permissionLabel: string;
  /** Current permission mode id, drives the chip's warning color. */
  readonly permissionValue: string;
  readonly permissionOptions: readonly { readonly value: string; readonly label: string }[];
  readonly onPickPermission: (value: string) => void;
  /**
   * Modes core enforces (plan) go through here, not through the chip:
   * the chip owns a saved default, and flipping that to enter plan mode
   * silently changed what every future session would start with.
   */
  readonly onEnforcedMode?: (mode: string, on: boolean) => void;
  /** Reasoning effort, hung off each model row in the chip's menu. */
  readonly effortValue?: string | null;
  readonly onPickEffort?: (value: string) => void;
  /**
   * Response detail (verbosity) for this conversation, or for the one the
   * welcome composer is about to start. Independent of effort and model.
   */
  readonly responseDetail?: {
    readonly value: SessionVerbosity;
    readonly onChange: (value: SessionVerbosity) => void;
    /** Core cannot apply it: the control stays visible but inoperable. */
    readonly disabledReason?: string;
  };
  /** Speed (`service_tier`), shown only for models with a fast tier. */
  readonly speedValue?: string | null;
  readonly onPickSpeed?: (value: string) => void;
  /** Choosing which models this chip lists, from the browse dialog. */
  readonly pinLimit?: number;
  readonly onTogglePin?: (model: string) => void;
}

/** A pasted string that IS a file path, and nothing else — one line,
 * absolute, with an extension; spaces in names are normal on disk. */
const BARE_PATH = /^\/[^\n]+\.[a-z0-9]{2,5}$/i;

const MAX_ATTACHMENTS = 8;
/** A drag that sent no dragover for this long has left the window or ended. */
const DROP_IDLE_MS = 300;
const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

function attachmentBasename(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** The type, spelled like the reference: "md", "html", lowercase. */
function attachmentExtLabel(path: string): string {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  return (ext.length > 4 ? ext.slice(0, 4) : ext) || "file";
}

function voiceDurationLabel(durationMs: number): string {
  const total = Math.max(0, Math.round(durationMs / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}
/** An unsent message; attachment paths refer to files, never recorder blob URLs. */
export interface ComposerDraft {
  readonly text: string;
  readonly attachments: readonly string[];
  /** False while an attachment operation still belongs here. */
  readonly ready?: boolean;
  /** Retain admission checks and completed audio payloads across a remount. */
  readonly attachmentSizes?: Readonly<Record<string, number>>;
  readonly voiceNotes?: Readonly<Record<string, VoiceNoteState>>;
}

export interface ComposerDraftTransfer {
  readonly id: string;
  readonly draft: ComposerDraft;
}

/** The source, handoff owner and receiving composer each own their containers. */
export function copyComposerDraft(draft: ComposerDraft): ComposerDraft {
  return {
    text: draft.text,
    attachments: [...draft.attachments],
    ...(draft.ready === undefined ? {} : { ready: draft.ready }),
    ...(draft.attachmentSizes === undefined
      ? {}
      : { attachmentSizes: { ...draft.attachmentSizes } }),
    ...(draft.voiceNotes === undefined
      ? {}
      : {
          voiceNotes: Object.fromEntries(
            Object.entries(draft.voiceNotes).map(([path, note]) => [path, { ...note }]),
          ),
        }),
  };
}

export function Composer({
  textDraft,
  projectCwd,
  projectOnly,
  projectSessionId,
  sentMessages,
  onDraftChange,
  onFocus,
  draftTransfer,
  onDraftTransferConsumed,
  running,
  allowQueue = false,
  disabled,
  disabledMessage,
  messageHint = "",
  clearOnSend = true,
  chips,
  modelSeesImages,
  modes: modesProp,
  runtimeModes = [],
  onModesChange,
  inject,
  onInjectConsumed,
  workspace,
  workspaceAccessory,
  onSend,
  onResolve,
  resolveSessionId,
  onStop,
  onCompact,
  onToggleWhisper,
  whisperAvailable = false,
  whisperPreparing = false,
  agentPicker,
  outsideControls,
}: {
  /** Discovery is scoped to this chat, or to the welcome workspace. */
  readonly projectCwd?: string;
  /** A browser can name project files, but cannot attach, record, run commands or change policy. */
  readonly projectOnly?: { model: ReactNode; files: (query: string) => Promise<string[]> };
  readonly projectSessionId?: string;
  readonly sentMessages?: () => readonly string[];
  /** Browser-owned text survives when the chat view unmounts. */
  readonly textDraft?: {
    readonly key: string;
    readonly value: string;
    readonly setValue: (update: SetStateAction<string>) => void;
  };
  /** Publish committed owned input before its welcome composer can unmount. */
  readonly onDraftChange?: (draft: ComposerDraft) => void;
  /** The message field got focus: the welcome composer makes the next chat's session then. */
  readonly onFocus?: () => void;
  /** The parent delivers a transfer only to its intended session. */
  readonly draftTransfer?: ComposerDraftTransfer;
  readonly onDraftTransferConsumed?: (id: string) => void;
  readonly running: boolean;
  /** Accept input while a turn runs; the parent lines it up instead. */
  readonly allowQueue?: boolean;
  readonly disabled: boolean;
  readonly disabledMessage?: string;
  /** Describes where a follow-up goes when background work has its own run. */
  readonly messageHint?: string;
  readonly clearOnSend?: boolean;
  readonly chips?: ComposerChipConfig;
  /** Verified vision of the active model; anything but true uses path fallback. */
  readonly modelSeesImages?: boolean | null;
  /** Lifted so a mode survives the welcome-to-session swap. */
  readonly modes?: readonly string[];
  /** Live agent-owned modes. They are visible but never added to prompt text. */
  readonly runtimeModes?: readonly string[];
  readonly onModesChange?: (next: readonly string[]) => void;
  /**
   * Pushed in from the browser panel, newest nonce wins: prose goes into
   * the input, an image is attached as a thumbnail.
   */
  readonly inject?: {
    readonly text?: string;
    readonly image?: string;
    /** Replace what is in the box rather than adding to it. */
    readonly replace?: boolean;
    readonly restoredPrompt?: boolean;
    readonly nonce: number;
  };
  /** Fired once the payload is in; the owner drops it so it lands once. */
  readonly onInjectConsumed?: () => void;
  /** New sessions land in this workspace; shown top-right of the input. */
  readonly workspace?: WorkspaceConfig;
  readonly workspaceAccessory?: ReactNode;
  /** Returns false when a synchronous admission latch rejects the send. */
  readonly onSend: (
    content: string,
    imageAttachments?: readonly string[],
    textAttachments?: readonly string[],
  ) => boolean;
  /** Dedicated evidence recovery route; never forwarded as chat text. */
  readonly onResolve?: (command: ResolveToolCallCommand) => Promise<boolean>;
  /** The session a /resolve answer belongs to; a confirmation never outlives a session switch. */
  readonly resolveSessionId?: string;
  readonly onStop: () => void;
  /** A Core chat whose Core advertised session.compact (the chat look): "/" lists compact. */
  readonly onCompact?: () => void;
  readonly onToggleWhisper?: () => void;
  readonly whisperAvailable?: boolean;
  readonly whisperPreparing?: boolean;
  /** The agent of this chat (AgenC, or the person's own Claude Code or Codex); shown only when that switch is on. */
  readonly agentPicker?: AgentPickerProps;
  /**
   * An outside chat's own controls: `lead` before the agent pill, `trail` where
   * the model picker sits, and `paused`, what the composer says while it waits
   * (an outside chat never needs the Core daemon, so never says it is offline). `commandsSeq`: the chat state's
   * mark for the agent's own commands (the chat look); absent until the agent listed them. `permission`: the
   * chat's agent and permission mode, from which the chat look draws what its permissions can be.
   */
  readonly outsideControls?: {
    readonly permission?: OutsidePermission; readonly lead: ReactNode; readonly trail: ReactNode; readonly paused?: string;
    readonly commandsSeq?: number | undefined;
  };
}): ReactNode {
  const shownDisabledMessage = disabledMessage
    ?? (outsideControls !== undefined ? outsideControls.paused ?? "This chat waits." : "daemon offline, reconnect to continue");
  const [localValue, setLocalValue] = useState("");
  // One composer serves every chat: a chat's text is its own (chatDrafts.ts).
  const chatText = useChatDraft(projectSessionId);
  const draftKey = textDraft?.key ?? projectSessionId;
  const value = textDraft?.value ?? (projectSessionId === undefined ? localValue : chatText);
  const recall = useRef<Recall | null>(null);
  useEffect(() => { recall.current = null; }, [projectSessionId, draftKey]);
  const setValue = (update: SetStateAction<string>): void => {
    recall.current = null;
    if (textDraft !== undefined) textDraft.setValue(update);
    else if (projectSessionId !== undefined) setChatDraft(projectSessionId, update);
    else setLocalValue(update);
  };
  const parity = timelineEnabled();
  const fileMenu = parity || projectOnly !== undefined;
  const outsideFiles = parity && outsideControls !== undefined;
  const attachDisabled = outsideFiles && modelSeesImages !== true
    ? (modelSeesImages === null ? "Checking picture support for this agent." : "This agent or model cannot accept pictures.")
    : undefined;
  // An outside agent's chat: "+" offers what that agent does, its own modes picked through its own
  // mechanism; Core's modes (and their wording on a message) never reach it.
  const agentMenu = outsideFiles;
  const agentModes = useOutsideModes(agentMenu ? projectSessionId ?? null : null);
  // Its permission control: Desktop's choices where its CLI has them, else a set of its own modes where one is
  // always on (an ACP agent's), drawn in the same place, with the one in use on it. The "+" then lists none of that set.
  const desktopChoices = agentMenu && outsideControls?.permission !== undefined && outsidePermissionChoices(outsideControls.permission.harness) !== null;
  const modeSetInComposer = agentMenu && !desktopChoices;
  // A turn may move the agent to another of its modes by itself: asked again once it ends, the control says so.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running && agentMenu) agentModes.refresh();
    wasRunning.current = running;
  }, [running, agentMenu, agentModes.refresh]);
  const cwd = projectCwd ?? workspace?.value ?? undefined;
  const mentionMenuId = useId();
  // The outside agents switch: then the agent and its model are picked in one control.
  const agentState = useOutsideAgents(agentPicker !== undefined);
  const oneAgentPicker = agentState?.enabled === true;
  const whisper = useWhisperMode();
  const whisperActive = whisperAvailable && (whisperPreparing || whisper.starting
    || (whisper.enabled && whisper.phase !== "paused"));
  const [typing, setTyping] = useState(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopTypingPulse = (): void => {
    if (typingTimer.current !== null) clearTimeout(typingTimer.current);
    typingTimer.current = null;
    setTyping(false);
  };
  useEffect(() => {
    stopTypingPulse();
    const hidden = (): void => { if (!isWindowVisible()) stopTypingPulse(); };
    const unsubscribeVisibility = onWindowVisibility(hidden);
    return () => {
      if (typingTimer.current !== null) clearTimeout(typingTimer.current);
      unsubscribeVisibility();
    };
  }, [draftKey, disabled, running, whisperActive]);
  /** Modes picked from "+", pinned as icons beside the permission chip. */
  const [localModes, setLocalModes] = useState<readonly string[]>([]);
  const modes = modesProp ?? localModes;
  const setModes = (
    update: readonly string[] | ((current: readonly string[]) => readonly string[]),
  ): void => {
    const next = typeof update === "function" ? update(modes) : update;
    if (onModesChange !== undefined) onModesChange(next);
    else setLocalModes(next);
  };
  // The model browser: the same searchable dialog the Providers pane
  // uses, opened from the chip's "Browse all models…" row. Live rows
  // come from the provider's /v1/models when the catalog knows the
  // endpoint; `liveFor` keeps one provider's listing from bleeding into
  // another's after a switch.
  const [modelBrowser, setModelBrowser] = useState(false);
  const openModelChoice = chips?.onOpenModelChoice;
  // The setup chip also handles the shortcut and turn recovery.
  useEffect(() => {
    if (!parity || openModelChoice === undefined) return;
    window.addEventListener("agenc:open-chat-picker", openModelChoice);
    return () => window.removeEventListener("agenc:open-chat-picker", openModelChoice);
  }, [parity, openModelChoice]);
  const openModelMenu = () => {
    if (openModelChoice !== undefined) openModelChoice();
    else if (parity) window.dispatchEvent(new Event("agenc:open-chat-picker"));
    else setModelBrowser(true);
  };
  const [liveModels, setLiveModels] = useState<readonly string[]>([]);
  const [liveDetails, setLiveDetails] = useState<
    Readonly<Record<string, LocalModelDetail>>
  >({});
  const [liveFor, setLiveFor] = useState<string | null>(null);
  const [probing, setProbing] = useState(false);
  const [openaiAuthMode, setOpenaiAuthMode] = useState<
    "chatgpt" | "apiKey" | null
  >(null);
  const [openaiAuthModeKnown, setOpenaiAuthModeKnown] = useState(false);
  const modelProbeEpochRef = useRef(0);
  const providerMeta = PROVIDER_CATALOG.find(
    (meta) => meta.id === chips?.providerId,
  );
  const probeUrl = providerMeta?.listModelsUrl ?? providerMeta?.localUrl ?? null;
  // `quiet` refreshes a listing already on screen without "Fetching…".
  const probeModels = async (quiet = false): Promise<void> => {
    const providerId = chips?.providerId;
    if (providerId === undefined || probeUrl === null) return;
    const epoch = ++modelProbeEpochRef.current;
    if (!quiet) setProbing(true);
    if (providerId === "openai" && !quiet) {
      setOpenaiAuthModeKnown(false);
      try {
        const mode = await window.agenc.openaiAuthMode();
        if (epoch === modelProbeEpochRef.current) {
          setOpenaiAuthMode(mode);
          setOpenaiAuthModeKnown(true);
        }
      } catch {
        if (epoch === modelProbeEpochRef.current) {
          setOpenaiAuthMode(null);
          setOpenaiAuthModeKnown(false);
        }
      }
    }
    try {
      const result = await readLiveModels(
        providerId,
        probeUrl,
        providerMeta?.envVar,
      );
      if (result.ok) storeLiveModels(liveModelKey(providerId, probeUrl), result.models, result.details ?? {});
      if (result.ok && epoch === modelProbeEpochRef.current) {
        setLiveModels(result.models);
        setLiveDetails(result.details ?? {});
        setLiveFor(providerId);
      }
    } catch {
      // A dead endpoint just means no live rows; the curated list stands.
    } finally {
      if (epoch === modelProbeEpochRef.current) setProbing(false);
    }
  };
  // While the browser is open, a provider switch (from its panel) makes
  // this effect fetch the new provider's live listing right away — the
  // same path first-open runs through.
  useEffect(() => {
    if (!modelBrowser) return;
    if (chips?.providerId === undefined) return;
    if (liveFor === chips.providerId) return;
    modelProbeEpochRef.current += 1;
    setProbing(false);
    // Another chat may have read this provider's listing already: show it at
    // once, and refresh it behind the list only when it is not fresh.
    const listing = probeUrl === null ? undefined : cachedLiveModels(liveModelKey(chips.providerId, probeUrl));
    if (listing !== undefined) {
      setLiveModels(listing.models);
      setLiveDetails(listing.details);
      setLiveFor(chips.providerId);
      if (Date.now() - listing.at >= LIVE_MODEL_FRESH_MS) void probeModels(true);
      return;
    }
    setLiveModels([]);
    setLiveDetails({});
    void probeModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelBrowser, chips?.providerId, liveFor === null]);
  // A setting the listing depends on changed (OpenRouter's zero data
  // retention): the listing is read again, now if the list is open.
  useEffect(() => onLiveModelsStale((providerId) => {
    setLiveFor((current) => (current === providerId ? null : current));
  }), []);
  useEffect(() => {
    if (!modelBrowser || chips?.providerId !== "openai") return;
    let alive = true;
    void window.agenc
      .openaiAuthMode()
      .then((mode) => {
        if (alive) {
          setOpenaiAuthMode(mode);
          setOpenaiAuthModeKnown(true);
        }
      })
      .catch(() => {
        if (alive) setOpenaiAuthModeKnown(false);
      });
    return () => {
      alive = false;
    };
  }, [modelBrowser, chips?.providerId]);
  // The whole catalog, not the chip's seven: this dialog is where those
  // seven get picked, so it has to offer everything the provider serves.
  const chatgptOnly =
    chips?.providerId === "openai" && openaiAuthMode === "chatgpt";
  const openAiModePending =
    chips?.providerId === "openai" && !openaiAuthModeKnown;
  const catalogRows = (openAiModePending
    ? []
    : modelsForProvider(chips?.providerId ?? null, { chatgptOnly })
  ).map((entry) => ({
      id: entry.model,
      label: entry.label,
      contextWindow: entry.contextWindow,
    }),
  );
  const catalogIds = new Set(catalogRows.map((row) => row.id));
  const curatedRows: readonly PickerModel[] = [
    ...catalogRows,
    // A pinned id the catalog does not know (a live one) still belongs in
    // the list, or its star would have nowhere to live.
    ...(chatgptOnly || openAiModePending ? [] : (chips?.modelOptions ?? []))
      .filter((option) => !catalogIds.has(option.value))
      .map((option) => ({
        id: option.value,
        label: option.label,
        contextWindow: catalogContextWindow(option.value, chips?.providerId),
      })),
  ];
  const browserModels: readonly PickerModel[] = modelsForPicker({
    providerId: chips?.providerId,
    curated: curatedRows,
    discovered: liveModels,
    discoveredDetails: liveDetails,
    discoveryCurrent: liveFor === chips?.providerId,
  });
  // What the menu ticks: the session's real permission wins over local
  // state, so the two can never disagree.
  const enforcedKey =
    chips === undefined ? null : modeKeyForPermission(chips.permissionValue);
  const armedModes =
    enforcedKey !== null && !modes.includes(enforcedKey)
      ? [...modes, enforcedKey]
      : modes.filter((key) => !isEnforcedMode(key) || key === enforcedKey);
  // Runtime ownership supersedes the local request immediately, including
  // during the render before the lifted mode state is cleaned up below.
  const promptModes = composerModesAfterRuntimeAuthority(
    armedModes,
    runtimeModes,
  );
  const activeModes = displayedComposerModes(promptModes, runtimeModes);
  /** What the permission chip said before a mode took it over. */
  const [attachments, setAttachmentState] = useState<readonly string[]>([]);
  const attachmentsRef = useRef<readonly string[]>([]);
  const attachmentSizesRef = useRef<Readonly<Record<string, number>>>({});
  const updateAttachments = (
    update:
      | readonly string[]
      | ((current: readonly string[]) => readonly string[]),
  ): void => {
    const next =
      typeof update === "function" ? update(attachmentsRef.current) : update;
    attachmentsRef.current = next;
    setAttachmentState(next);
  };
  const [pendingAttachments, setPendingAttachments] = useState(0);
  const [voiceNotes, setVoiceNotes] = useState<
    Readonly<Record<string, VoiceNoteState>>
  >({});
  const transcriptionGenerationsRef = useRef(
    new VoiceTranscriptionGenerations(),
  );
  const consumedDraftTransfersRef = useRef(new Set<string>());
  const onDraftChangeRef = useRef(onDraftChange);
  const onDraftTransferConsumedRef = useRef(onDraftTransferConsumed);
  useLayoutEffect(() => {
    onDraftChangeRef.current = onDraftChange;
    onDraftTransferConsumedRef.current = onDraftTransferConsumed;
  });
  useLayoutEffect(() => {
    if (
      draftTransfer !== undefined &&
      !consumedDraftTransfersRef.current.has(draftTransfer.id)
    ) {
      consumedDraftTransfersRef.current.add(draftTransfer.id);
      const draft = copyComposerDraft(draftTransfer.draft);
      for (const path of attachmentsRef.current) {
        transcriptionGenerationsRef.current.invalidate(path);
      }
      setValue(draft.text);
      attachmentSizesRef.current = draft.attachmentSizes ?? {};
      updateAttachments(draft.attachments);
      setVoiceNotes(draft.voiceNotes ?? {});
      // A request owned by the unmounted source cannot update this composer.
      // Continue unfinished audio work here; ready transcripts remain intact.
      for (const path of draft.attachments) {
        if (draft.voiceNotes?.[path]?.status === "transcribing") {
          void transcribeVoiceNote(path);
        }
      }
      onDraftTransferConsumedRef.current?.(draftTransfer.id);
      // Publish after the transferred state commits, never the empty mount.
      return;
    }
    onDraftChangeRef.current?.(copyComposerDraft({
      text: value,
      attachments,
      ready: pendingAttachments === 0,
      attachmentSizes: attachmentSizesRef.current,
      voiceNotes,
    }));
    // Transfer IDs are one-shot deliveries. Callback/packet identity changes
    // must not reapply a draft or make a publishing parent rerender forever.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftTransfer?.id, draftKey, value, attachments, voiceNotes, pendingAttachments]);
  const injectedRef = useRef(0);
  const [attachHint, setAttachHint] = useState<string | null>(null);
  const imagePolicyHintRef = useRef<string | null>(null);
  const [resolutionPending, setResolutionPending] = useState(false);
  // A bare /resolve records the user's own word as evidence; it waits here
  // until the user has read what that means and confirmed it. It belongs to
  // the session it was asked in: switching sessions closes it, and it never
  // answers for another session.
  const [pendingAttestation, setPendingAttestation] = useState<{
    readonly command: Extract<ResolveToolCallCommand, { readonly attestation: "operator" }>;
    readonly sessionId: string | undefined;
  } | null>(null);
  useEffect(() => {
    setPendingAttestation(null);
  }, [resolveSessionId]);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => {
    if (parity && !disabled && document.activeElement === document.body) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [parity, disabled]);
  const focusMessage = (): void => textareaRef.current?.focus({ preventScroll: true });
  // Typing anywhere in the window lands in this box (typeToComposer.ts).
  useTypeToComposer(textareaRef, !disabled);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const pendingInsertFocusRef = useRef<{ draftKey: string | undefined } | null>(null);
  const [mention, setMention] = useState<ComposerMentionState | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const pluginStatus = useSyncExternalStore(
    subscribePluginStatus,
    pluginStatusSnapshot,
    pluginStatusSnapshot,
  );
  useEffect(() => {
    if (projectOnly || mention === null || pluginStatus !== null || (parity && mention.trigger !== "/")) return;
    let cancelled = false;
    void window.agenc
      .pluginStatus()
      .then((status) => {
        if (!cancelled) setPluginStatus(status);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [mention, pluginStatus, parity]);
  const mentionCatalog = composerMentionCatalog(pluginStatus);
  const [discovery, setDiscovery] = useState<{
    key: string; items: readonly ComposerMentionItem[]; note: string;
  } | null>(null);
  const skillInventoryRef = useRef<{
    key: string; at: number; request: ReturnType<typeof window.agenc.composerSkills>;
  } | null>(null);
  const discoveryKey = fileMenu && mention && (mention.trigger === "@" || mention.trigger === "$")
    ? JSON.stringify([cwd, projectSessionId, mention.trigger, mention.query]) : "";
  useEffect(() => {
    if (!discoveryKey || !cwd || !mention) return;
    let cancelled = false;
    const { trigger, query } = mention;
    const project = { cwd, ...(projectSessionId ? { sessionId: projectSessionId } : {}) };
    const timer = window.setTimeout(() => {
      const skillsForProject = (): ReturnType<typeof window.agenc.composerSkills> => {
        const key = JSON.stringify(project);
        const cached = skillInventoryRef.current;
        if (cached?.key === key && Date.now() - cached.at < 30_000) return cached.request;
        const request = window.agenc.composerSkills(project);
        skillInventoryRef.current = { key, at: Date.now(), request };
        void request.catch(() => { if (skillInventoryRef.current?.request === request) skillInventoryRef.current = null; });
        return request;
      };
      const request = trigger === "@"
        ? (projectOnly
            ? projectOnly.files(query).then(paths => ({ paths, limited: paths.length === 30 }))
            : window.agenc.composerFiles(project, query)).then(result => ({
            items: result.paths.map(path => ({ slug: path, label: path, kind: "file" as const })),
            note: result.limited ? "Showing a limited set. Type more to narrow it down." : "",
          }))
        : skillsForProject().then(skills => {
            // Bare $ opens on this project's skills. Typing also searches the personal and bundled inventory.
            const candidates = query ? skills : skills.filter(skill => !skill.origin || skill.origin === "project");
            return {
              items: matchComposerMentions(candidates.map(skill => ({ slug: skill.name, label: skill.name,
                kind: "skill" as const, detail: skill.description })), query, 30),
              note: !query && !candidates.length ? "No project skills" : "",
            };
          });
      void request.then(result => {
        if (!cancelled) setDiscovery({ key: discoveryKey, ...result });
      }).catch(() => {
        if (!cancelled) setDiscovery({ key: discoveryKey, items: [], note: trigger === "@"
          ? "Project files could not be loaded." : "Core skills could not be loaded. Try again." });
      });
    }, 100);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [discoveryKey]);
  useEffect(() => { if (parity) { setMention(null); setDiscovery(null); } }, [parity, cwd, projectSessionId]);
  // An outside agent's chat: "/" lists that agent's own commands, sent to it as the message's text, and nothing
  // until it listed them. Desktop's own actions keep their controls there.
  const agentSlash = outsideFiles;
  const agentCommands = useOutsideCommands(agentSlash ? projectSessionId ?? null : null, outsideControls?.commandsSeq);
  const agentItems = useMemo(() => agentCommandItems(agentCommands), [agentCommands]);
  const agentNames = useMemo(() => new Set(agentItems.map(item => item.slug)), [agentItems]);
  const desktopCommands = !projectOnly && parity && !agentSlash ? composerDesktopCommands({ model: chips !== undefined,
    stop: running, compact: onCompact !== undefined && !running }) : [];
  const pluginCommands = useMemo(() => {
    if (!parity || agentSlash) return [];
    const descriptions = new Map((pluginStatus?.plugins ?? []).flatMap(plugin =>
      (plugin.commands ?? []).map(command => [command.name, command.description] as const)));
    return mentionCatalog.items.filter(item => item.kind === "command").map(item => ({
      ...item, detail: descriptions.get(item.slug) || "Run this Core plugin command",
    }));
  }, [parity, agentSlash, pluginStatus, mentionCatalog]);
  const slashItems = agentSlash ? agentItems : [...desktopCommands, ...pluginCommands];
  const mentionMatches = mention === null ? []
    : !fileMenu ? matchComposerMentions(mentionCatalog.items.filter(item => mention.trigger === "/" || item.kind !== "command"), mention.query)
    : mention.trigger === "/" ? matchComposerMentions(slashItems, mention.query, agentSlash ? slashItems.length : 30)
    : discovery?.key === discoveryKey ? discovery.items : [];
  // The agent's menu holds its commands only: no note, and no menu when none matches.
  const agentSlashMenu = agentSlash && mention?.trigger === "/";
  const menuOpen = mention !== null && (mentionMatches.length > 0 || (fileMenu && !agentSlashMenu));
  const discoveryNote = !fileMenu || !mention || agentSlashMenu ? "" : mention.trigger === "/"
    ? mentionMatches.length === 0 ? "No matching commands." : ""
    : !cwd ? "Choose a project to see its files and skills."
    : discovery?.key !== discoveryKey ? "Searching..."
    : discovery.note || (mentionMatches.length === 0 ? "No matches." : "");
  const mentionSlugs = mentionCatalog.slugs;
  const argumentHint = composerArgumentHint(value, agentSlash ? { items: agentItems, slugs: agentNames } : mentionCatalog);
  const activeMentionIndex = fileMenu ? Math.min(mentionIndex, Math.max(0, mentionMatches.length - 1)) : mentionIndex;
  useEffect(() => {
    if (fileMenu && mention) document.getElementById(`${mentionMenuId}-${activeMentionIndex}`)?.scrollIntoView({ block: "nearest" });
  }, [fileMenu, mention, activeMentionIndex, mentionMenuId, mentionMatches]);

  const actionHandlers = {
    model: openModelMenu,
    attach: () => { void attach("any"); },
    stop: onStop,
    compact: () => { onCompact?.(); },
  };

  const mentionAt = (text: string, caret: number) => {
    const found = detectComposerMention(text, caret, fileMenu, { skills: !outsideFiles });
    return projectOnly && found?.trigger !== "@" ? null : found;
  };
  const applyMention = (item: ComposerMentionItem): void => {
    if (mention === null || (fileMenu ? !mentionMatches.includes(item)
      : !currentComposerMention(item, composerMentionCatalog(pluginStatusSnapshot())))) return;
    if (parity && item.kind === "command" && !item.action && item.source !== "agent" &&
        !currentComposerMention(item, composerMentionCatalog(pluginStatusSnapshot()))) return;
    const caret = textareaRef.current?.selectionStart ?? value.length;
    if (parity && item.action) {
      setValue(value.slice(0, mention.start) + value.slice(caret));
      setMention(null);
      runComposerAction(item.action, actionHandlers);
      return;
    }
    const insertion = insertComposerMention(value, mention.start, caret, mention.trigger, item);
    setValue(insertion.value);
    setMention(null);
    window.setTimeout(() => {
      const textarea = textareaRef.current;
      if (textarea === null) return;
      textarea.focus();
      textarea.setSelectionRange(insertion.selectionStart, insertion.selectionEnd);
    }, 0);
  };

  /** The visible text layer: known @/-mentions use an accent color. */
  const renderHighlighted = (text: string): ReactNode[] => {
    const nodes: ReactNode[] = [];
    const pattern = parity ? /([@/$])([a-z0-9][a-z0-9:._-]*)/giu : /([@/])([a-z0-9][a-z0-9:_-]*)/giu;
    let cursor = 0;
    for (const match of text.matchAll(pattern)) {
      const index = match.index ?? 0;
      const previous = index === 0 ? "" : text[index - 1];
      const boundary =
        (match[1] === "@" || (parity && match[1] === "$"))
          ? previous === "" || /\s|\(/u.test(previous ?? "")
          : previous === "" || previous === "\n";
      const known = agentSlash && match[1] === "/" ? agentNames.has(match[2] ?? "")
        : mentionSlugs.has(match[2] ?? "") || (parity && discovery?.items.some(item => item.slug === match[2]) === true);
      if (!boundary || !known) continue;
      if (index > cursor) nodes.push(text.slice(cursor, index));
      nodes.push(
        <span className="composer-mention" key={`${index}`}>
          {match[0]}
        </span>,
      );
      cursor = index + match[0].length;
    }
    if (cursor < text.length) nodes.push(text.slice(cursor));
    if (text.endsWith("\n") || text.length === 0) nodes.push("\u200b");
    return nodes;
  };
  const sendLatchRef = useRef(false);
  /** Plan mode was lit by the word in the draft, so the word can take it
   *  back. Cleared once the message is sent or the mode is picked by hand,
   *  because from then on it is the conversation's stance. */
  const planFromTextRef = useRef(false);
  useEffect(() => {
    const next = composerModesAfterRuntimeAuthority(modes, runtimeModes);
    if (next === modes) return;
    // The local Plan request has been fulfilled. Runtime exit now removes
    // the indicator instead of uncovering a stale sticky Plan underneath.
    if (modes.includes("plan") && !next.includes("plan")) {
      planFromTextRef.current = false;
    }
    if (onModesChange !== undefined) onModesChange(next);
    else if (modesProp === undefined) setLocalModes(next);
  }, [modes, modesProp, onModesChange, runtimeModes]);
  const voiceNotesReady = voiceNotesReadyForSend(attachments, voiceNotes);

  // Re-evaluate attachments when a provider/model switch settles. A WebP
  // selected for another provider must never slip through Cerebras merely
  // because it was already sitting in the composer.
  useEffect(() => {
    const next = outsideFiles && !modelSeesImages ? (attachments.length ? attachDisabled ?? null : null) : nativeImageTransportHint(
      attachments,
      modelSeesImages,
      chips?.providerId,
      attachmentSizesRef.current,
    );
    setAttachHint((current) =>
      current === null || current === imagePolicyHintRef.current
        ? next
        : current,
    );
    imagePolicyHintRef.current = next;
  }, [attachments, chips?.providerId, modelSeesImages, outsideFiles, attachDisabled]);

  useEffect(() => {
    if (!running) sendLatchRef.current = false;
  });

  // The textarea sizes itself to its content (`field-sizing: content` in the
  // stylesheet), so nothing here measures scrollHeight or writes a height.

  // Ordinary draft restoration never steals focus. An explicit Add insertion
  // owns its new caret position after React commits the text, before painting.
  useLayoutEffect(() => {
    const pending = pendingInsertFocusRef.current;
    if (pending === null) return;
    pendingInsertFocusRef.current = null;
    if (pending.draftKey !== draftKey) return;
    const textarea = textareaRef.current;
    if (textarea === null) return;
    textarea.focus();
    const end = textarea.value.length;
    textarea.setSelectionRange(end, end);
    textarea.scrollTop = textarea.scrollHeight;
    if (highlightRef.current !== null) {
      highlightRef.current.scrollTop = textarea.scrollTop;
    }
  }, [value, draftKey]);

  const insert = (text: string): void => {
    pendingInsertFocusRef.current = { draftKey };
    setValue((current) => {
      const spacer = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
      return `${current}${spacer}${text.trimEnd()} `;
    });
  };

  /*
   * Every attachment goes through one door: validated, capped, then a
   * thumbnail chip — never a raw path dumped into the message text.
   */
  const addAttachment = async (path: string): Promise<boolean> => {
    if (attachDisabled) { setAttachHint(attachDisabled); return false; }
    setAttachHint(null);
    setPendingAttachments((current) => current + 1);
    try {
      if (attachmentsRef.current.length >= MAX_ATTACHMENTS) {
        setAttachHint(`Up to ${MAX_ATTACHMENTS} attachments per message`);
        return false;
      }
      const info = await window.agenc.fileInfo(path).catch(() => null);
      if (info === null || !info.exists) {
        setAttachHint(`File not found: ${attachmentBasename(path)}`);
        return false;
      }
      const approvedPath = info.approvedPath ?? path;
      if (
        !attachmentsRef.current.includes(approvedPath) &&
        attachmentsRef.current.length >= MAX_ATTACHMENTS
      ) {
        setAttachHint(`Up to ${MAX_ATTACHMENTS} attachments per message`);
        return false;
      }
      if (info.size > MAX_ATTACHMENT_BYTES) {
        setAttachHint(
          `${attachmentBasename(approvedPath)} is over 50MB. Point the agent at the path instead.`,
        );
        return false;
      }
      if (isAudioPath(approvedPath) && info.size > MAX_VOICE_NOTE_BYTES) {
        setAttachHint(
          "Audio must be 10MB or smaller to transcribe before sending.",
        );
        return false;
      }
      if (outsideFiles && !nativeImageCandidates([approvedPath]).length) {
        if (!isOutsideTextFile(approvedPath) || info.size > MAX_OUTSIDE_TEXT_BYTES) {
          setAttachHint("Choose a PNG, JPEG, WebP or a text file up to 256 KB.");
          return false;
        }
      }
      const nextAttachmentPaths = attachmentsRef.current.includes(approvedPath)
        ? attachmentsRef.current
        : [...attachmentsRef.current, approvedPath];
      // Size every image candidate, not only the formats native to the
      // provider visible in this render. A queued prompt can be promoted by
      // a later provider/model switch, and must already fit the native frame
      // when that happens.
      const imageCandidates = nativeImageCandidates(nextAttachmentPaths);
      const nextSizes = {
        ...attachmentSizesRef.current,
        [approvedPath]: info.size,
      };
      if (
        nativeImageSourceBytes(imageCandidates, nextSizes) >
        MAX_NATIVE_IMAGE_SOURCE_BYTES
      ) {
        setAttachHint("Images are limited to 7 MB total per message.");
        return false;
      }
      attachmentSizesRef.current = nextSizes;
      updateAttachments((current) =>
        current.includes(approvedPath) ? current : [...current, approvedPath],
      );
      if (isAudioPath(approvedPath)) {
        setVoiceNotes((current) => ({
          ...current,
          [approvedPath]: {
            path: approvedPath,
            mimeType: info.mimeType ?? "audio/mpeg",
            durationMs: 0,
            status: "transcribing",
          },
        }));
        await transcribeVoiceNote(approvedPath);
      }
      return true;
    } finally {
      setPendingAttachments((current) => Math.max(0, current - 1));
    }
  };

  /*
   * Browser annotation screenshots enter through the same validation and
   * inode-approval door as picker, paste and drag/drop attachments.
   */
  useEffect(() => {
    if (inject === undefined || inject.nonce === injectedRef.current) return;
    injectedRef.current = inject.nonce;
    let cancelled = false;
    void (async () => {
      if (inject.image !== undefined) {
        await addAttachment(inject.image);
      }
      if (cancelled) return;
      const text = inject.text;
      if (inject.replace === true) {
        setValue(text ?? "");
      } else if (text !== undefined && text.length > 0) {
        setValue((current) => {
          // Undo keeps the draft. Recovering the same prompt again adds it only once.
          if (inject.restoredPrompt && `\n\n${current}\n\n`.includes(`\n\n${text}\n\n`)) return current;
          return current.trim().length === 0 ? text : `${current}\n\n${text}`;
        });
      }
      onInjectConsumed?.();
    })();
    return () => {
      cancelled = true;
    };
    // The nonce is the injection identity. addAttachment deliberately uses
    // the current render's model/attachment policy for that one delivery.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inject, onInjectConsumed]);

  const attach = async (kind: "any" | "image" | "folder"): Promise<void> => {
    if (attachDisabled) { setAttachHint(attachDisabled); return; }
    setAttachHint(null);
    setPendingAttachments((current) => current + 1);
    try {
      for (const path of await window.agenc.pickFile(kind)) if (!await addAttachment(path)) break;
    } finally {
      setPendingAttachments((current) => Math.max(0, current - 1));
    }
  };

  /** Clipboard images (screenshots) land on disk, then ride as chips. */
  const attachClipboardImage = async (file: File): Promise<void> => {
    if (outsideFiles && file.size > MAX_NATIVE_IMAGE_SOURCE_BYTES) {
      setAttachHint("Images are limited to 7 MB total per message.");
      return;
    }
    setPendingAttachments((current) => current + 1);
    try {
      const buffer = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (const byte of buffer) binary += String.fromCharCode(byte);
      const ext = (file.type.split("/")[1] ?? "png").replace("jpeg", "jpg");
      const path = await window.agenc.savePastedImage(btoa(binary), ext);
      await addAttachment(path);
    } catch {
      setAttachHint("Could not read the pasted image");
    } finally {
      setPendingAttachments((current) => Math.max(0, current - 1));
    }
  };

  const onPaste = (event: React.ClipboardEvent): void => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (outsideFiles && files.length) {
      event.preventDefault();
      attachDroppedTransfer(event.clipboardData);
      return;
    }
    const image = files.find((file) => file.type.startsWith("image/"));
    if (image !== undefined) {
      event.preventDefault();
      void attachClipboardImage(image);
      return;
    }
    const audio = files.find((file) => isAudioPath(file.name));
    if (audio !== undefined) {
      try {
        const path = window.agenc.pathForFile(audio);
        if (path.length > 0) {
          event.preventDefault();
          void addAttachment(path);
          return;
        }
      } catch {
        setAttachHint("Could not read the pasted audio file");
        return;
      }
    }
    const text = event.clipboardData?.getData("text/plain").trim() ?? "";
    if (BARE_PATH.test(text)) {
      // A pasted path IS an attachment; the message stays the user's words.
      event.preventDefault();
      void addAttachment(text);
    }
  };

  /**
   * One door for every drop: the textarea, the rest of the composer and the
   * transcript all land here. A file with a path attaches by path; a file
   * that only has bytes (an image dragged out of a page in some browsers)
   * is saved like a pasted image; a bare image URL is fetched by the main
   * process. Returns false when nothing attachable was in the transfer.
   */
  const attachDroppedTransfer = (transfer: DataTransfer | null): boolean => {
    const plan = planDroppedTransfer(transfer);
    if (plan.files.length === 0 && plan.imageUrls.length === 0) return false;
    if (attachDisabled) { setAttachHint(attachDisabled); return true; }
    if (outsideFiles && plan.files.length) {
      setPendingAttachments(count => count + 1);
      void (async () => {
        for (const file of plan.files.slice(0, MAX_ATTACHMENTS)) {
          const path = window.agenc.pathForFile(file);
          if (path) await addAttachment(path);
          else if (file.type.startsWith("image/")) await attachClipboardImage(file);
          else if (isOutsideTextFile(file.name) && file.size <= MAX_OUTSIDE_TEXT_BYTES) {
            const path = await window.agenc.savePastedText(file.name, new Uint8Array(await file.arrayBuffer()));
            await addAttachment(path);
          } else setAttachHint("Choose an image or a text file of 256 KB or smaller.");
        }
      })().catch(() => setAttachHint("Could not read the attachment"))
        .finally(() => setPendingAttachments(count => count - 1));
      return true;
    }
    for (const file of plan.files.slice(0, MAX_ATTACHMENTS)) {
      let path = "";
      try {
        path = window.agenc.pathForFile(file);
      } catch {
        path = "";
      }
      if (path.length > 0) {
        void addAttachment(path);
      } else if (file.type.startsWith("image/")) {
        void attachClipboardImage(file);
      } else {
        setAttachHint("Could not read the dropped file");
      }
    }
    for (const url of plan.imageUrls.slice(0, MAX_ATTACHMENTS)) {
      setPendingAttachments((current) => current + 1);
      void window.agenc
        .fetchImageAttachment(url)
        .then((path) => {
          if (path === null) {
            setAttachHint("Could not fetch the dropped image");
            return;
          }
          return addAttachment(path);
        })
        .catch(() => setAttachHint("Could not fetch the dropped image"))
        .finally(() =>
          setPendingAttachments((current) => Math.max(0, current - 1)),
        );
    }
    return true;
  };

  const onDrop = (event: React.DragEvent): void => {
    if (attachDroppedTransfer(event.dataTransfer ?? null)) {
      event.preventDefault();
    }
  };

  // The textarea is 22px tall; a drop that misses it by a few pixels used
  // to do nothing, and a drop on the transcript navigated the window. The
  // whole window is the drop target now, and the composer lights up while
  // something attachable is being dragged over it.
  const [dropActive, setDropActive] = useState(false);
  const dropIdleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (disabled || projectOnly) return;
    // dragover fires every few milliseconds while something hovers the
    // window and stops the moment the drag leaves or is cancelled, so an
    // idle timer is the one signal that never misses an exit (dragleave
    // is not delivered for every way a drag can end).
    const clearDrop = (): void => {
      if (dropIdleTimerRef.current !== null) {
        clearTimeout(dropIdleTimerRef.current);
        dropIdleTimerRef.current = null;
      }
      setDropActive(false);
    };
    const armDrop = (): void => {
      if (dropIdleTimerRef.current !== null) clearTimeout(dropIdleTimerRef.current);
      dropIdleTimerRef.current = setTimeout(clearDrop, DROP_IDLE_MS);
      setDropActive(true);
    };
    const onDragEnter = (event: DragEvent): void => {
      if (!transferCarriesAttachable(event.dataTransfer)) return;
      event.preventDefault();
      if (!attachDisabled) armDrop();
    };
    const onDragOver = (event: DragEvent): void => {
      if (!transferCarriesAttachable(event.dataTransfer)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = attachDisabled ? "none" : "copy";
      if (!attachDisabled) armDrop();
    };
    const onDragLeave = (event: DragEvent): void => {
      // relatedTarget is null when the pointer leaves the window.
      if (event.relatedTarget === null) clearDrop();
    };
    const onDocumentDrop = (event: DragEvent): void => {
      clearDrop();
      // The textarea's own handler ran first for drops on it.
      if (event.defaultPrevented) return;
      if (attachDroppedTransfer(event.dataTransfer ?? null)) {
        event.preventDefault();
      } else if (transferCarriesAttachable(event.dataTransfer)) {
        // Never let a stray drop replace the app with the file.
        event.preventDefault();
      }
    };
    document.addEventListener("dragenter", onDragEnter);
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("dragleave", onDragLeave);
    document.addEventListener("drop", onDocumentDrop);
    return () => {
      document.removeEventListener("dragenter", onDragEnter);
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("dragleave", onDragLeave);
      document.removeEventListener("drop", onDocumentDrop);
      clearDrop();
    };
    // attachDroppedTransfer closes over the latest attachment policy; the
    // listeners are cheap to re-register when the gate flips.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disabled, outsideFiles, attachDisabled, modelSeesImages, chips?.providerId]);

  /**
   * An explicitly attached audio file or restored legacy voice note.
   * Core transcribes it before any model turn can
   * begin, so a text-only model never has to discover local audio tooling.
   */
  async function transcribeVoiceNote(path: string): Promise<void> {
    const requestGeneration = transcriptionGenerationsRef.current.begin(path);
    setAttachHint(null);
    setVoiceNotes((current) => {
      const note = current[path];
      return note === undefined
        ? current
        : { ...current, [path]: { ...note, status: "transcribing" } };
    });
    try {
      const result = await window.agenc.transcribeRecording({
        path,
        preferredProvider: preferredAudioProvider(chips?.providerId),
      });
      if (
        !transcriptionGenerationsRef.current.isCurrent(
          path,
          requestGeneration,
        )
      ) {
        return;
      }
      const transcript = result.text.trim();
      if (transcript.length === 0) {
        throw new Error("The recording did not contain recognizable speech");
      }
      setVoiceNotes((current) => {
        const note = current[path];
        return note === undefined
          ? current
          : {
              ...current,
              [path]: {
                ...note,
                status: "ready",
                transcript,
                model: result.model,
                provider: result.provider,
              },
            };
      });
    } catch (error) {
      if (
        !transcriptionGenerationsRef.current.isCurrent(
          path,
          requestGeneration,
        )
      ) {
        return;
      }
      const detail = sanitizeTranscriptionError(error);
      setVoiceNotes((current) => {
        const note = current[path];
        return note === undefined
          ? current
          : {
              ...current,
              [path]: {
                ...note,
                status: "failed",
                error: detail,
              },
            };
      });
      setAttachHint(
        `Transcription unavailable: ${detail}. Retry or remove the audio.`,
      );
    }
  }

  const removeAttachment = (path: string): void => {
    transcriptionGenerationsRef.current.invalidate(path);
    const nextSizes = { ...attachmentSizesRef.current };
    delete nextSizes[path];
    attachmentSizesRef.current = nextSizes;
    updateAttachments((current) => current.filter((entry) => entry !== path));
    setVoiceNotes((current) => {
      if (current[path] === undefined) return current;
      const next = { ...current };
      delete next[path];
      return next;
    });
  };

  /** A message that starts with a plan word asks for plan mode, chip or no chip. */
  const wantsPlan = (text: string) => !projectOnly && textAsksForPlan(text);

  const submitResolution = (command: ResolveToolCallCommand): void => {
    if (onResolve === undefined) return;
    setResolutionPending(true);
    void onResolve(command)
      .then((resolved) => {
        if (!resolved) return;
        setValue("");
      })
      .catch(() => {
        setAttachHint("Core could not resolve that tool call.");
      })
      .finally(() => setResolutionPending(false));
  };

  const send = (): void => {
    stopTypingPulse();
    // The single action belongs to capture until the user explicitly stops it.
    if (whisperActive) return;
    const asked = value.trim();
    const action = parity ? desktopCommands.find(item => item.action && asked === `/${item.slug}`)?.action : undefined;
    if (action && !disabled) {
      setValue(""); setMention(null);
      runComposerAction(action, actionHandlers);
      return;
    }
    // An outside agent gets its own commands as text: Core's /resolve is not one of them.
    const submission = agentSlash || projectOnly ? { kind: "message" as const, text: asked } : routeComposerSubmission(asked);
    if (pendingAttachments > 0) {
      setAttachHint("Finish processing the attachment before sending.");
      return;
    }
    if (!voiceNotesReady) {
      const failure = attachments
        .map((path) => voiceNotes[path])
        .find((note) => note?.status === "failed");
      setAttachHint(
        `Transcription unavailable: ${failure?.error ?? "provider not configured"}. Retry or remove the audio.`,
      );
      return;
    }
    if (submission.kind !== "message") {
      if (attachments.length > 0) {
        setAttachHint("Remove attachments before running /resolve.");
        return;
      }
      if (submission.kind === "invalid-resolve") {
        setAttachHint(submission.message);
        return;
      }
      if (onResolve === undefined) {
        setAttachHint("Open the affected session before running /resolve.");
        return;
      }
      if (disabled || resolutionPending) return;
      setAttachHint(null);
      if ("attestation" in submission.command) {
        setPendingAttestation({ command: submission.command, sessionId: resolveSessionId });
        return;
      }
      submitResolution(submission.command);
      return;
    }
    // Asking for a plan arms plan mode for this message, and pins it. Not for an outside
    // agent: Core's plan wording means nothing to it, and its own plan mode is in "+".
    const withPlan =
      !agentMenu &&
      !promptModes.includes("plan") &&
      !runtimeModes.includes("plan") &&
      wantsPlan(asked)
        ? [...promptModes, "plan"]
        : promptModes;
    if (withPlan !== promptModes) setModes(withPlan);
    // Sent: the stance belongs to the conversation now, so clearing the box
    // or writing a different message next does not undo it.
    planFromTextRef.current = false;
    // Media attachments ride as markdown so the transcript renders them
    // inline; other files ride as named paths the agent's file tools can
    // open. Either way the agent gets the real path.
    // Preserve every candidate until App's final delivery gate. A queued
    // prompt may cross a model/provider switch and become eligible for native
    // vision even when the model visible in this render is blind.
    if (attachments.length && attachDisabled) { setAttachHint(attachDisabled); return; }
    const imageAttachments = nativeImageCandidates(attachments);
    if (
      modelSeesImages === true &&
      (chips?.providerId?.trim().toLowerCase() === ZAI_PROVIDER_ID ||
        chips?.providerId?.trim().toLowerCase() ===
          ZAI_CODING_PLAN_PROVIDER_ID) &&
      imageAttachments.some((path) =>
        !providerAcceptsNativeImageSourceBytes(
          attachmentSizesRef.current[path] ?? Number.POSITIVE_INFINITY,
          chips?.providerId,
        )
      )
    ) {
      setAttachHint(
        "Z.AI image input requires every image to be smaller than 5 MiB.",
      );
      return;
    }
    if (
      nativeImageSourceBytes(
        imageAttachments,
        attachmentSizesRef.current,
      ) >
      MAX_NATIVE_IMAGE_SOURCE_BYTES
    ) {
      setAttachHint("Images are limited to 7 MB total per message.");
      return;
    }
    const imageCandidateSet = new Set(imageAttachments);
    const content = formatComposerContent({
      text: `${agentMenu ? "" : modePrefix(withPlan)}${asked}`,
      attachments,
      voiceNotes,
      // Keep candidate identity in the queued/optimistic text. App converts
      // unsupported candidates to honest path lines immediately before IPC.
      isImage: (path) => imageCandidateSet.has(path),
    });
    if (content.length === 0 || disabled || sendLatchRef.current) return;
    if (running && !allowQueue) return;
    sendLatchRef.current = true;
    const files = outsideFiles ? attachments.filter(isOutsideTextFile) : [];
    if (!(files.length ? onSend(content, imageAttachments, files) : onSend(content, imageAttachments))) {
      sendLatchRef.current = false;
      return;
    }
    // Sent: a menu the message's last word opened closes with it.
    setMention(null);
    if (clearOnSend) {
      for (const path of attachments) {
        transcriptionGenerationsRef.current.invalidate(path);
      }
      setValue("");
      // Prefix modes are per message; an enforced one is session state and
      // survives the send, or the menu would say off while core says on.
      // From the value this send computed, not from the prop: with the
      // modes lifted, the prop is still the pre-send list here, so a
      // functional update would drop a mode this very message just armed.
      setModes(composerModesAfterSend(withPlan));
      updateAttachments([]);
      attachmentSizesRef.current = {};
      setVoiceNotes({});
      // The latch guards one in-flight submit, and it clears when the turn
      // ends. Queued messages never wait for that, so an emptied input is
      // the guard instead: a second Enter has nothing to send.
      sendLatchRef.current = false;
    }
  };

  const modifiedSend = useContext(ModifiedSend);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (fileMenu && menuOpen && event.key === "Escape") {
      event.preventDefault(); setMention(null); return;
    }
    // An agent's command it has not listed (or before it listed any) still goes to it: the agent decides.
    if (fileMenu && mention !== null && mentionMatches.length === 0 && !agentSlashMenu && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault(); return;
    }
    if (mention !== null && mentionMatches.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setMentionIndex(
          (current) => moveComposerMentionIndex(current, mentionMatches.length, event.key as "ArrowUp" | "ArrowDown"),
        );
        return;
      }
      if ((event.key === "Enter" && (!fileMenu || !event.shiftKey)) || event.key === "Tab") {
        event.preventDefault();
        const item = mentionMatches[activeMentionIndex] ?? mentionMatches[0];
        // A whole command runs only on the configured send shortcut. Plain Enter otherwise completes it.
        if (agentSlashMenu && item?.slug === mention.query && sendsMessage(event, modifiedSend, window.agenc.platform)) {
          setMention(null);
          send();
          return;
        }
        if (item !== undefined) applyMention(item);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    if ((event.key === "ArrowUp" || event.key === "ArrowDown") && sentMessages && !menuOpen && !mention
      && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey
      && !attachments.length && !pendingAttachments) {
      const next = recalledMessage(event.key, value, recall.current, sentMessages);
      if (next) {
        event.preventDefault();
        setValue(next.messages[next.index] ?? "");
        recall.current = next.index < next.messages.length ? next : null;
      }
      return;
    }
    if (sendsMessage(event, modifiedSend, window.agenc.platform)) {
      event.preventDefault();
      send();
    }
  };

  return (
    <div className="composer" data-chat-composer={parity || undefined}>
      {pendingAttestation !== null && (
        <ResolveAttestationDialog
          toolCallId={pendingAttestation.command.toolCallId}
          disposition={pendingAttestation.command.disposition}
          onCancel={() => {
            setPendingAttestation(null);
            textareaRef.current?.focus();
          }}
          onConfirm={() => {
            const pending = pendingAttestation;
            setPendingAttestation(null);
            if (pending.sessionId !== resolveSessionId) return;
            submitResolution(pending.command);
          }}
        />
      )}
      {!parity && workspace !== undefined && <WorkspaceChip config={workspace} compact={false} />}
      <div className={`composer-inner${dropActive ? " drop-active" : ""}`}>
        {dropActive && (
          <div className="composer-drop-target" aria-hidden="true">
            Drop to attach
          </div>
        )}
        {attachments.length > 0 && (
          <div className="composer-attachments">
            {attachments.map((path) => (
              <div
                className={`composer-attachment ${isAudioPath(path) ? "audio" : ""}`}
                key={path}
                title={
                  voiceNotes[path]?.status === "failed"
                    ? `Transcription unavailable: ${voiceNotes[path]?.error ?? "provider not configured"}`
                    : voiceNotes[path]?.status === "ready"
                      ? `Transcribed by ${voiceNotes[path]?.provider ?? "provider"} · ${voiceNotes[path]?.model ?? "model"}`
                      : path
                }
              >
                {isAudioPath(path) ? (
                  <span className="composer-attachment-audio">
                    <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                      <rect x="6" y="1.8" width="4" height="7.4" rx="2" fill="none" stroke="currentColor" strokeWidth="1.35" />
                      <path d="M3.6 7.4a4.4 4.4 0 0 0 8.8 0M8 11.8v2.4" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
                    </svg>
                    {voiceNotes[path]?.status === "transcribing"
                      ? "transcribing…"
                      : voiceNotes[path]?.status === "failed"
                        ? "transcription unavailable"
                        : (voiceNotes[path]?.durationMs ?? 0) > 0
                          ? `voice note · ${voiceDurationLabel(
                              voiceNotes[path]?.durationMs ?? 0,
                            )}`
                          : "audio · ready"}
                  </span>
                ) : isNativeImagePath(path) ? (
                  <img src={mediaSrc(path)} alt="" />
                ) : (
                  <span
                    className="composer-attachment-letter"
                    title={attachmentBasename(path)}
                  >
                    {isFolderPath(path) ? <FolderIcon /> : attachmentExtLabel(path)}
                  </span>
                )}
                {parity && <span className="composer-attachment-name">{pictureName(path)}</span>}
                {voiceNotes[path]?.status === "failed" && (
                  <button
                    className="composer-attachment-retry"
                    type="button"
                    title="Retry transcription"
                    aria-label="Retry transcription"
                    onClick={() => void transcribeVoiceNote(path)}
                  >
                    <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                      <path d="M12.6 5.3A5.2 5.2 0 1 0 13 9" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                      <path d="M9.8 5.2h2.9V2.3" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                )}
                <button
                  className="composer-attachment-x"
                  type="button"
                  title="Remove"
                  aria-label={parity ? `Remove ${pictureName(path)}` : undefined}
                  onClick={() => removeAttachment(path)}
                >
                  <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
                    <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="composer-input-stack">
        <div className="composer-highlight" aria-hidden="true" ref={highlightRef}>
          {renderHighlighted(value)}
          {argumentHint !== undefined && (
            <span className="composer-mention-ghost">{argumentHint}</span>
          )}
        </div>
        <textarea
          ref={textareaRef}
          rows={1}
          aria-label="Message"
          value={value}
          {...(onFocus !== undefined ? { onFocus } : {})}
          onPaste={projectOnly ? undefined : onPaste}
          onDrop={projectOnly ? event => event.preventDefault() : onDrop}
          maxLength={projectOnly ? 65_536 : undefined}
          onDragOver={(event) => event.preventDefault()}
          placeholder={
            disabled
              ? shownDisabledMessage
              : messageHint
          }
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value;
            setValue(next);
            const inputType = (event.nativeEvent as InputEvent).inputType;
            if (next.trim().length > 0 && !running && !disabled
              && inputType !== "insertFromPaste" && inputType !== "insertFromDrop") {
              if (typingTimer.current !== null) clearTimeout(typingTimer.current);
              setTyping(true);
              typingTimer.current = setTimeout(stopTypingPulse, 1100);
            } else stopTypingPulse();
            // Typing "plan" is asking for plan mode: light it now, so the
            // stance is visible before the message goes anywhere. Taking
            // the word back takes the mode back, but only when the word is
            // what lit it: a mode picked from "+" is a decision and stays.
            // Not while Goal has the input: the word would light a stance
            // that never reaches the run.
            if (
              !agentMenu &&
              wantsPlan(next) &&
              !runtimeModes.includes("plan") &&
              !modes.some(isExclusiveMode)
            ) {
              if (!modes.includes("plan")) {
                planFromTextRef.current = true;
                setModes([...modes, "plan"]);
              }
            } else if (planFromTextRef.current && modes.includes("plan")) {
              planFromTextRef.current = false;
              setModes(modes.filter((mode) => mode !== "plan"));
            }
            const caret = event.target.selectionStart ?? next.length;
            setMention(mentionAt(next, caret));
            setMentionIndex(0);
          }}
          onScroll={(event) => {
            const highlight = highlightRef.current;
            if (highlight !== null) {
              highlight.scrollTop = event.currentTarget.scrollTop;
            }
          }}
          onSelect={fileMenu ? (event) => {
            const field = event.currentTarget;
            const next = field.selectionStart === field.selectionEnd
              ? mentionAt(field.value, field.selectionStart) : null;
            setMention(current => current?.start === next?.start && current?.trigger === next?.trigger && current?.query === next?.query ? current : next);
          } : undefined}
          onBlur={() => { stopTypingPulse(); window.setTimeout(() => setMention(null), 120); }}
          {...(fileMenu ? { role: "combobox", "aria-autocomplete": "list" as const,
            "aria-expanded": menuOpen, "aria-controls": menuOpen ? mentionMenuId : undefined,
            "aria-activedescendant": mention && mentionMatches.length ? `${mentionMenuId}-${activeMentionIndex}` : undefined } : {})}
          onKeyDown={onKeyDown}
        />
        <ComposerCaret textareaRef={textareaRef} highlightRef={highlightRef} value={value} disabled={disabled} />
        {mention !== null && menuOpen && (
          <div className={`add-menu composer-mention-menu${fileMenu ? " composer-catalog-menu" : ""}`} role="listbox"
            {...(fileMenu ? { id: mentionMenuId, "aria-label": mention.trigger === "@" ? "Project files" : mention.trigger === "$" ? "Core skills" : "Commands" } : {})}>
            {fileMenu && <div className="composer-catalog-heading">{mention.trigger === "@" ? "project files" : mention.trigger === "$" ? "skills" : "commands"}</div>}
            {discoveryNote && <div className="composer-catalog-note" role="status">{discoveryNote}</div>}
            {mentionMatches.map((item, index) => (
              <button
                key={`${item.kind}:${item.slug}`}
                type="button"
                role="option" tabIndex={fileMenu ? -1 : undefined}
                aria-selected={index === activeMentionIndex}
                {...(fileMenu ? { id: `${mentionMenuId}-${index}`, title: [item.detail, item.argumentHint].filter(Boolean).join(" ") || item.slug } : {})}
                className={`add-item ${index === activeMentionIndex ? "active" : ""}`}
                onMouseEnter={fileMenu ? (event) => {
                  const label = event.currentTarget.querySelector<HTMLElement>(".composer-catalog-label");
                  if (label?.parentElement) label.style.setProperty("--catalog-overflow", `${Math.max(0, label.scrollWidth - label.parentElement.clientWidth)}px`);
                } : undefined}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyMention(item);
                }}
              >
                <span className="composer-mention-menu-slug">
                  {fileMenu ? <span className="composer-catalog-label">{mention.trigger}{item.slug}</span> : <>{mention.trigger}{item.slug}</>}
                </span>
                {(!fileMenu || item.source === "agent") && item.detail !== undefined && (
                  <span className="composer-mention-menu-kind">{item.detail}</span>
                )}
                {!fileMenu && item.argumentHint !== undefined && item.argumentHint.length > 0 && (
                  <span className="composer-mention-menu-hint">{item.argumentHint}</span>
                )}
              </button>
            ))}
          </div>
        )}
        </div>
        <div className="composer-row">
          <div className="composer-icons">
            {projectOnly ? (
              <button type="button" className="composer-chip" aria-label="Project files" title="Project files (@)"
                disabled={disabled} onMouseDown={event => event.preventDefault()} onClick={() => {
                  const next = value + (value && !/\s$/.test(value) ? " @" : "@");
                  setValue(next);
                  setMention(mentionAt(next, next.length));
                  setMentionIndex(0);
                  focusMessage();
                }}>
                <FolderIcon /> Files
              </button>
            ) : <ComposerAdd
              activeModes={activeModes}
              onToggleMode={(key) => {
                // The agent owns live Plan state. Clicking its checked Add
                // row must not hide the indicator or inject another enter
                // instruction into the next message.
                if (runtimeModes.includes(key)) return;
                // Picked by hand: the draft's wording no longer governs it.
                if (key === "plan") planFromTextRef.current = false;
                setModes(() => {
                  const current = promptModes;
                  const next = toggleComposerMode(current, key);
                  // Plan is enforced, not asked for: hand the permission
                  // mode to the chip that owns it, and put it back when the
                  // mode is switched off.
                  const wanted = modePermission(next);
                  if (wanted !== undefined) {
                    chips?.onEnforcedMode?.(wanted, true);
                  } else if (modePermission(current) !== undefined) {
                    chips?.onEnforcedMode?.(modePermission(current) ?? "", false);
                  }
                  return next;
                });
              }}
              {...(attachDisabled ? { attachDisabled } : {})}
              onAttach={() => void attach("any")}
              {...(typeof window !== "undefined" && (window.agenc.platform === "linux" || window.agenc.platform === "win32") ? { onAttachFolder: () => void attach("folder") } : {})}
              onInsert={(text) => insert(text)}
              {...(agentMenu ? { agent: {
                files: modelSeesImages ?? null,
                modes: agentModes.modes,
                setInComposer: modeSetInComposer,
                onOpen: agentModes.refresh,
                onMode: (id: string | null) => {
                  setAttachHint(null);
                  void agentModes.pick(id).then((problem) => { if (problem !== null) setAttachHint(problem); });
                },
              } } : {})}
            />}
            {/* An outside chat's permissions, where Desktop can change them (the chat look); else the agent's own modes. */}
            {parity && outsideControls?.permission !== undefined && <OutsidePermissionChoices {...outsideControls.permission} />}
            {modeSetInComposer && (
              <OutsideModeChoices modes={agentModes.modes} onPick={(id, label) => {
                setAttachHint(null);
                // Once the agent took it, the app says which, as for its own choices; else why not, here.
                void agentModes.pick(id).then((problem) => {
                  if (problem !== null) setAttachHint(problem);
                  else outsideControls?.permission?.onAgentMode?.(label);
                });
              }} />
            )}
            {chips !== undefined && (
              <PermissionSelector
                label={chips.permissionLabel}
                value={chips.permissionValue}
                options={chips.permissionOptions}
                onPick={chips.onPickPermission}
                toneClass={`perm-${chips.permissionValue}`}
              />
            )}
            {COMPOSER_MODES.filter((mode) => !agentMenu && activeModes.includes(mode.key)).map(
              (mode) => (
                <ModeChip
                  key={mode.key}
                  mode={mode}
                  locked={runtimeModes.includes(mode.key)}
                  onRemove={() =>
                    setModes((current) =>
                      current.filter((entry) => entry !== mode.key),
                    )
                  }
                />
              ),
            )}
            {/* An outside agent's own mode switched on (Codex's Plan), unless its permission chip already says it. */}
            {agentMenu && agentModes.modes?.toggles === true && agentModes.modes.asPermission !== true &&
              agentModes.modes.modes.filter((mode) => mode.id === agentModes.modes?.current).map((mode) => (
                <ModeChip
                  key={`agent:${mode.id}`}
                  mode={{ key: mode.id, label: mode.label, icon: agentModeIcon(mode.id, mode.label) }}
                  onRemove={() => {
                    setAttachHint(null);
                    void agentModes.pick(null).then((problem) => { if (problem !== null) setAttachHint(problem); });
                  }}
                />
              ))}
            {attachHint !== null && (
              <span className="attach-hint">{attachHint}</span>
            )}
          </div>
          <div className="composer-icons">
            <span className="composer-model-controls">
              {/* The chat's look puts the open-in-CLI control after the model trigger (below). */}
              {!parity && outsideControls?.lead}
              {/* With the switch on, the agent is picked in the model pill's menu (one control); the
                  separate agent pill is left only where no model pill is drawn. With or without a project:
                  without one, an agent's chat gets a private folder of its own. */}
              {agentPicker !== undefined && !(oneAgentPicker && (chips !== undefined || outsideControls !== undefined))
                && <AgentPicker {...agentPicker} />}
              {projectOnly?.model}
              {outsideControls?.trail}
              {chips?.responseDetail !== undefined && (
                <ResponseDetailSelector
                  value={chips.responseDetail.value}
                  onChange={chips.responseDetail.onChange}
                  {...(chips.responseDetail.disabledReason !== undefined
                    ? { disabledReason: chips.responseDetail.disabledReason }
                    : {})}
                />
              )}
              {chips?.onOpenModelChoice !== undefined ? (
                <button type="button" className="mep-pill model-choice-chip" aria-haspopup="dialog" onClick={chips.onOpenModelChoice}>
                  <RecipientMarks agent={agentPicker?.active ?? "agenc"} />
                  <span>{chips.modelLabel}</span>
                </button>
              ) : chips !== undefined && (
                <ModelEffortPill
                  {...(parity ? { defaultMark: <RecipientMarks agent={agentPicker?.active ?? "agenc"} /> } : {})}
                  modelLabel={chips.modelLabel}
                  modelValue={chips.modelValue ?? null}
                  providerId={chips.providerId}
                  modelOptions={parity && modelBrowser ? browserModels.map(model => pickerMenuOption(chips.providerId, model)) : chips.modelOptions}
                  {...(parity ? { onMenuChange: setModelBrowser, providers: chips.providerOptions, onProvider: chips.onPickProvider } : {})}
                  onModelSelected={focusMessage}
                  effortValue={chips.effortValue ?? null}
                  speedValue={chips.speedValue ?? null}
                  onPickModel={chips.onPickModel}
                  onPickEffort={chips.onPickEffort}
                  onPickSpeed={chips.onPickSpeed}
                  onBrowseAll={() => setModelBrowser(true)}
                  {...(oneAgentPicker && agentPicker !== undefined ? { agent: {
                    mark: <RecipientMarks agent={agentPicker.active} recipients={agentPicker.recipients} />,
                    label: (agentPicker.recipients?.agents ?? [agentPicker.active]).map(id => id === "agenc" ? "AgenC" : agentLabel(id)).join(" + "),
                    rows: agentState ? agentState.agents.length + 1 : AGENT_LIST_ROWS,
                    list: (close: () => void) => <AgentList recipients={agentPicker.recipients} active={agentPicker.active} onPick={agentPicker.onPick} onDone={close}
                      cwd={agentPicker.cwd} />,
                  } } : {})}
                />
              )}
              {parity && outsideControls?.lead}
            </span>
            <ComposerAction
              {...(parity ? { look: true } : {})}
              running={running}
              hasContent={value.trim().length > 0 || attachments.length > 0 || pendingAttachments > 0}
              sendDisabled={disabled || resolutionPending || pendingAttachments > 0 || !voiceNotesReady}
              voiceDisabled={disabled || resolutionPending || pendingAttachments > 0}
              typing={typing}
              whisperAvailable={whisperAvailable && onToggleWhisper !== undefined}
              whisperPreparing={whisperPreparing}
              onSend={send}
              onStop={onStop}
              onToggleWhisper={() => onToggleWhisper?.()}
            />
          </div>
        </div>
      </div>
      {parity && workspace !== undefined && (
        <div className="composer-project-row">
          <WorkspaceChip config={workspace} compact />
          {workspaceAccessory}
        </div>
      )}
      {!parity && modelBrowser && chips !== undefined && (
        <ModelPickerDialog
          providerName={chips.providerName ?? chips.providerId ?? ""}
          {...(chips.providerId !== undefined
            ? { providerId: chips.providerId }
            : {})}
          {...(chips.providerOptions !== undefined &&
          chips.onPickProvider !== undefined
            ? {
                providers: chips.providerOptions.map((option) => ({
                  id: option.value,
                  name: option.label,
                  ...(option.kind !== undefined ? { kind: option.kind } : {}),
                })),
                onPickProvider: chips.onPickProvider,
              }
            : {})}
          models={browserModels}
          allowCustom={!providerHasAuthoritativeModelDiscovery(chips.providerId)}
          current={chips.modelValue ?? ""}
          refreshing={probing}
          {...(probeUrl !== null
            ? { onRefresh: () => void probeModels() }
            : {})}
          onPick={(model) => { chips.onPickModel(model); focusMessage(); }}
          pinned={chips.modelOptions.map((option) => option.value)}
          {...(chips.onTogglePin !== undefined
            ? {
                onTogglePin: chips.onTogglePin,
                ...(chips.pinLimit !== undefined
                  ? { pinLimit: chips.pinLimit }
                  : {}),
              }
            : {})}
          onClose={() => setModelBrowser(false)}
        />
      )}
    </div>
  );
}
