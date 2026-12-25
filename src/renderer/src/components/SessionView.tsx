import type { ChatSegment } from "../../../shared/chatTransfer.js";
import { HistorySegment } from "./HistorySegment.js";
import { agentLabel } from "../../../shared/outsideAgents.js";
import { modelRefused } from "../../../shared/providerWait.js";
import { ChatContextRing } from "./ChatUsage.js";
import type { ChatContextUsage } from "../../../shared/chatUsage.js";
import { WorktreeSetupStep } from "./WorktreeSetupStep.js";
import { AskCard } from "./timeline/AskCard.js";
import { isQuestionAsk, useAskHistory, type AskActions } from "./timeline/askHistory.js";
import { EffectReviewCard } from "./EffectReviewCard.js";
/**
 * The active session pane: a project header (name + folder chip with a
 * small menu), transcript and composer.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import type { CompactSessionResult, SessionInfo } from "../../../shared/types.js";
import type { TranscriptItem } from "../store.js";
import { isTurnInterruption } from "../sessionProjection.js";
import type { ResolveToolCallCommand } from "../resolveCommand.js";
import { continueInterruptedTurn, unansweredUserItem } from "../sessionRecovery.js";
import { PRIVATE_FOLDER_NAME, sidebarSessionProject } from "../sidebarModel.js";
import {
  ContextIcon,
  CopyIcon,
  FolderArrowIcon,
  FolderIcon,
  OverflowIcon,
} from "./ActionIcons.js";
import type { ContinueGoal } from "./GoalContinue.js";
import { Transcript, visibleUserMessageFrom } from "./Transcript.js";
import { GitRail } from "./GitRail.js";
import { Composer, type ComposerChipConfig, type ComposerDraftTransfer } from "./Composer.js";
import { QueuedMessages, type QueueHold, type QueuedMessage } from "./QueuedMessages.js";
import { SESSION_MENU_ID } from "./SessionMenu.js";
import { HeaderIcon } from "./HeaderIcons.js";
import { timelineEnabled } from "../timeline.js";
import { compactCommandCanHelp } from "../compactChat.js";
import { installTurnExtras, useSessionExtras } from "../turnExtras.js";
import { outsideTurnSaysWhy, outsideUnansweredUser, reloadOutsideTurns, useOutsideTurns } from "../outsideTurns.js";
import { useCheckpoints } from "../checkpoints.js";
import { RestoreTurn, RestoreUndo } from "./timeline/RestoreTurn.js";
import { timelineStepTitle } from "./TimelineWork.js";
import { TodoCard, checklistWrittenInLatestTurn, latestTodos } from "./TodoCard.js";
import { WhisperRecovery } from "./WhisperRecovery.js";
import { WhisperModelNote } from "./WhisperModelNote.js";
import { ChatMarketCards } from "./market/ChatMarketCard.js";

/* Words and commands that mean the conversation is about the repo's git
   life. The rail keys off them: presence of a repo alone is not a reason
   to show pull requests to someone who only said hi. */
const GIT_SIGNAL =
  /\b(git|github|pull[- ]request|pr|prs|branch|branches|commit|commits|merge|merged|rebase|push|pushed|ci|checks?)\b/i;

function sessionTouchesGit(items: readonly TranscriptItem[]): boolean {
  for (const item of items) {
    if (
      (item.kind === "user" || item.kind === "assistant") &&
      GIT_SIGNAL.test(item.text)
    ) {
      return true;
    }
    if (item.kind === "tool") {
      const input = (item.input ?? {}) as Record<string, unknown>;
      const command = [input.cmd, input.command].find(
        (value): value is string => typeof value === "string",
      );
      if (command !== undefined && /(^|[\s(;&|])(git|gh)\s/.test(command)) {
        return true;
      }
    }
  }
  return false;
}

function compactWorkspacePath(cwd: string): string {
  return cwd
    .replace(/^\/Users\/[^/]+(?=\/|$)/, "~")
    .replace(/^\/home\/[^/]+(?=\/|$)/, "~");
}

export function SessionView({
  askActions,
  session,
  sourceProjectCwd,
  group,
  chatTitle,
  headerHost,
  items: projectionItems,
  continuedChat = false,
  opening = false,
  running,
  linkPreviews = true,
  showCostInGoals = false,
  snapshotTruncated = false,
  activeWork,
  onOpenModelPicker,
  model,
  turnStartedAt,
  ticker,
  daemonOffline,
  composerDisabledReason,
  composerAccessory,
  recoverEmptyTurns = true,
  composerChips,
  modelSeesImages,
  composerModes,
  composerRuntimeModes,
  onComposerModesChange,
  compose,
  onComposeConsumed,
  draftTransfer,
  onDraftTransferConsumed,
  streamFailure,
  notice,
  onDismissNotice,
  queued,
  queueHold,
  queueUnsaved = false,
  onQueueResume,
  authorityWait,
  onQueueSteer,
  onQueueEdit,
  onQueueRemove,
  onQueueSideChat,
  onQueueDisable,
  onQueueReorder,
  onSend,
  onContinue,
  onContinueGoal,
  onResolve,
  onRetry,
  onRetryChatOpen,
  onStop,
  onStopForRecovery,
  onCompact,
  onCompactCommand,
  onToggleWhisper,
  whisperAvailable = false,
  whisperPreparing = false,
  onOpenSessionContext,
  chatContext,
  projectTaskCount = 1,
  projectActiveCount = 0,
  sessionMenuOpen = false,
  onOpenSessionMenu,
  onCloseSessionMenu,
  onAttachSelection,
  onReloadChat,
  readOnly = false,
  onOpenRoutines,
  agentPicker,
  outsideControls,
}: {
  readonly askActions?: AskActions;
  readonly session: SessionInfo;
  /** Presentation only; tools and file actions still use session.cwd. */
  readonly sourceProjectCwd?: string;
  /** User-selected presentation group; never changes the execution directory. */
  readonly group?: string;
  /** The chat's title for the header (timeline switch); the project name stands in without one. */
  readonly chatTitle?: string;
  /** Scheduler-owned runs expose transcript/permission UI, not a second prompt writer. */
  readonly readOnly?: boolean;
  /** The chat's agent and how to change it (only with AGENC_DESKTOP_OUTSIDE_AGENTS=1). */
  readonly agentPicker?: import("./AgentPicker.js").AgentPickerProps;
  /** An outside chat's own controls (its model pill, "Open in ..."), shown only for such a chat. */
  readonly outsideControls?: {
    readonly permission?: import("./OutsideChatControls.js").OutsidePermission; readonly lead: ReactNode; readonly trail: ReactNode;
    readonly paused?: string; readonly commandsSeq?: number | undefined;
  };
  readonly onOpenRoutines?: () => void;
  /**
   * Integrated window chrome mounts this row into the native title strip.
   * `undefined` keeps the in-panel fallback used by framed Windows; `null`
   * suppresses the duplicate row while React is attaching the portal host.
   */
  readonly headerHost?: HTMLElement | null;
  readonly opening?: boolean;
  readonly items: readonly TranscriptItem[];
  readonly continuedChat?: boolean;
  readonly running: boolean;
  readonly linkPreviews?: boolean;
  readonly showCostInGoals?: boolean;
  readonly snapshotTruncated?: boolean;
  /** The work the session is on, so a card from earlier work stops pulsing. */
  readonly activeWork?: { readonly turnId?: string; readonly operationId?: string };
  readonly onToggleWhisper?: () => void;
  readonly whisperAvailable?: boolean;
  readonly whisperPreparing?: boolean;
  /** Model running this session, used by the empty-turn recovery notice. */
  readonly model: string | null;
  readonly turnStartedAt?: number;
  /** Present while a goal run narrates into this session. */
  /** Passed straight through to the transcript; see its own `ticker` doc. */
  readonly ticker?: {
    readonly label: string;
    readonly tokens: number;
    readonly asVerb?: boolean;
  };
  readonly daemonOffline: boolean;
  /** Setup can use the chat surface before there is a provider-backed session. */
  readonly composerDisabledReason?: string;
  readonly composerAccessory?: ReactNode;
  readonly recoverEmptyTurns?: boolean;
  readonly composerChips?: ComposerChipConfig;
  readonly modelSeesImages?: boolean | null;
  readonly composerModes?: readonly string[];
  /** Agent-owned modes displayed beside, but independent from, permission. */
  readonly composerRuntimeModes?: readonly string[];
  readonly onComposerModesChange?: (next: readonly string[]) => void;
  /** Context handed over by the browser panel, dropped into the input. */
  readonly compose?: {
    readonly text?: string;
    readonly image?: string;
    readonly replace?: boolean;
    readonly nonce: number;
  };
  readonly onComposeConsumed?: () => void;
  /** Welcome input delivered only to the session prepared for that draft. */
  readonly draftTransfer?: ComposerDraftTransfer;
  readonly onDraftTransferConsumed?: (id: string) => void;
  /** Why the model phase threw this turn, in the daemon's own words. */
  readonly streamFailure?: string;
  /** Transient line above the composer (model switches, and their refusals). */
  readonly notice?: {
    readonly tone: "info" | "error" | "pending";
    readonly text: string;
    /** What the person can do about it, on the line's own button. */
    readonly action?: { readonly label: string; readonly run: () => void };
  };
  readonly onDismissNotice?: () => void;
  readonly authorityWait?: { failed: boolean; retry: () => void; cancel: () => void } | undefined;
  /** Prompts waiting for this turn to end. */
  readonly queued: readonly QueuedMessage[];
  /** The queue is held until the user sends again, and why. */
  readonly queueHold?: QueueHold;
  /** A failed write left the queue in memory only. */
  readonly queueUnsaved?: boolean;
  readonly onQueueResume?: () => void;
  /** Live steps of the turn in flight, shown above the composer. */
  readonly onQueueSteer: (id: string) => void;
  readonly onQueueEdit: (id: string, text: string) => void;
  readonly onQueueRemove: (id: string) => void;
  readonly onQueueSideChat: (id: string) => void;
  readonly onQueueDisable: () => void;
  readonly onQueueReorder: (id: string, toIndex: number) => void;
  readonly onSend: (
    content: string,
    imageAttachments?: readonly string[],
    textAttachments?: readonly string[],
  ) => boolean;
  readonly onContinue: (content: string) => boolean;
  readonly onContinueGoal?: ContinueGoal;
  readonly onResolve?: (command: ResolveToolCallCommand) => Promise<boolean>;
  readonly onRetry: (
    item: Extract<TranscriptItem, { kind: "user" }>,
  ) => boolean;
  readonly onRetryChatOpen?: () => void;
  readonly onStop: () => void;
  readonly onStopForRecovery?: () => Promise<boolean>;
  /**
   * A Core chat whose Core advertised session.compact (the chat look): Compact
   * on a failed line runs this, then Retry. `onCompactCommand` is the
   * composer's "/" entry, which says how it went in the chat's notice.
   */
  readonly onCompact?: () => Promise<CompactSessionResult>;
  readonly onCompactCommand?: () => void;
  readonly chatContext?: ChatContextUsage | null;
  /** Opens context, cache and spend details for the active session. */
  readonly onOpenSessionContext?: () => void;
  /** Number of visible sessions filed under this workspace. */
  readonly projectTaskCount?: number;
  /** Number of those sessions currently working. */
  readonly projectActiveCount?: number;
  /** Shared SessionMenu state owned by App. */
  readonly sessionMenuOpen?: boolean;
  readonly onOpenSessionMenu?: (trigger: HTMLButtonElement) => void;
  readonly onCloseSessionMenu?: () => void;
  /** Opens the global model picker (the turn-died-empty escape hatch). */
  readonly onOpenModelPicker?: () => void;
  /** Hands a chat text selection to the composer as quoted context. */
  readonly onAttachSelection?: (text: string) => void;
  /** Rollback (timeline switch): read the chat again after a restore. */
  readonly onReloadChat?: (sessionId: string) => void;
}): ReactNode {
  // Timeline: the turn extras listen to the main process only with the switch on.
  const timelineOn = timelineEnabled();
  const [sentMessage, setSentMessage] = useState(0);
  const sendAndFollow: typeof onSend = (...args) => {
    const accepted = onSend(...args);
    if (accepted && !running) setSentMessage(n => n + 1);
    return accepted;
  };
  const asks = useAskHistory(session.sessionId, timelineOn);
  const question = asks.find(ask => ask.state === "pending" && isQuestionAsk(ask));
  if (timelineOn) installTurnExtras();
  const timelineExtras = useSessionExtras(session.sessionId, timelineOn);
  // An outside agent's chat with the timeline on: its turns come whole from
  // the main process and draw with the same timeline and cards as Core's.
  const outsideView = useOutsideTurns(session.sessionId, timelineOn && session.outsideAgent !== undefined, running, timelineStepTitle);
  const [history, setHistory] = useState<{ id: string; segments: ChatSegment[] } | null>(null);
  const [historyError, setHistoryError] = useState<string | null>(null);
  useEffect(() => {
    if (!timelineOn || !continuedChat) return;
    let live = true;
    void window.agenc.chatHistory(session.sessionId).then(segments => {
      if (live) setHistory({ id: session.sessionId, segments });
    }, () => { if (live) setHistoryError(session.sessionId); });
    return () => { live = false; };
  }, [timelineOn, continuedChat, session.sessionId]);
  const items = outsideView?.items ?? projectionItems;
  const chatUserIds = useMemo(() => items.filter(item => item.kind === "user").map(item => item.id), [items]);
  // The chat look: "/" offers compact by the failed line's rule, only after a finished turn since the last
  // compaction line. On a chat's first turn Core can only answer "Nothing to compact yet". App makes a new
  // callback on every render, so only whether there is one decides when this is asked again.
  const compactOffered = timelineOn && !readOnly && onCompactCommand !== undefined;
  const compactHelps = useMemo(() => compactOffered && !running && compactCommandCanHelp(items, timelineExtras),
    [compactOffered, running, items, timelineExtras]);
  const compactCommand = compactHelps ? onCompactCommand : undefined;
  const segments = history?.id === session.sessionId ? history.segments : undefined;
  const loadingHistory = timelineOn && continuedChat && history?.id !== session.sessionId && historyError !== session.sessionId;
  // Rollback: each turn with a checkpoint gets a restore under its message.
  const reloadChat = useCallback((sessionId: string) => {
    onReloadChat?.(sessionId);
    if (session.outsideAgent !== undefined) void reloadOutsideTurns(sessionId);
  }, [onReloadChat, session.outsideAgent]);
  const checkpoints = useCheckpoints(session.sessionId, timelineOn && !readOnly, running, reloadChat);
  const [restoredPrompt, setRestoredPrompt] = useState<{ session: string; text: string; nonce: number } | null>(null);
  const restoreNonce = useRef(0);
  const promptForChat = restoredPrompt?.session === session.sessionId ? restoredPrompt : null;
  const userTools = useCallback((item: Extract<TranscriptItem, { kind: "user" }>) =>
    checkpoints !== null && !running && item.clientMessageId !== undefined && checkpoints.turns.has(item.clientMessageId)
      ? <RestoreTurn turn={item.clientMessageId} preview={checkpoints.preview} restore={async (turn, selected) => {
          const message = await checkpoints.restore(turn, selected);
          if (message === null) setRestoredPrompt({ session: session.sessionId, text: visibleUserMessageFrom(item.text).text, nonce: --restoreNonce.current });
          return message;
        }} /> : null,
  [checkpoints, running, session.sessionId]);
  const [projectOpen, setProjectOpen] = useState(false);
  const [projectAnchor, setProjectAnchor] = useState<{
    readonly top: number;
    readonly left: number;
  } | null>(null);
  const [copied, setCopied] = useState(false);
  const projectPopoverRef = useRef<HTMLDivElement | null>(null);
  const projectButtonRef = useRef<HTMLButtonElement | null>(null);
  const projectOpenedWithKeyboard = useRef(false);
  const projectFocusPlaced = useRef(false);
  /*
   * The task list folds itself away as soon as something is queued: the
   * queue is where the user's attention is, and two open panels on the
   * input leave no transcript. Opening it back up is a real choice, and
   * then the queue yields instead — three rows and a scroll.
   */
  const [todoOpen, setTodoOpen] = useState(true);
  const hasQueue = queued.length > 0;
  useEffect(() => {
    if (hasQueue) setTodoOpen(false);
  }, [hasQueue]);
  // The card follows the work: it folds when the turn stops and opens again
  // when one starts. A manual toggle still wins until the next transition.
  useEffect(() => {
    setTodoOpen(running && !hasQueue);
    // hasQueue is read, not tracked: the queue effect above owns that axis.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);
  const cwd = session.cwd ?? "";
  const hasWorkspace = cwd.trim().length > 0;
  // A chat with no project works in the private folder Desktop made for it; it says so, never the folder's own name.
  const privateFolder = session.privateFolder === true && hasWorkspace;
  const projectName =
    sidebarSessionProject(session, { sourceProjectCwd, group })?.name ?? "Workspace";
  const emptyTurnUser = outsideView !== null ? outsideUnansweredUser(outsideView) : unansweredUserItem(items);
  // Who ended the turn: Core's daemon, or the person's own agent in an outside chat.
  const turnSource = session.outsideAgent !== undefined ? agentLabel(session.outsideAgent) : "the daemon";
  // The turn ended with no answer: Retry it. The chat look offers that on the turn's own end line
  // (product decision, 2026-11-18: no box); without the switch it is the note over the composer.
  const emptyTurnShown = recoverEmptyTurns && !running && emptyTurnUser !== undefined &&
    !(timelineOn && (modelRefused(streamFailure ?? "") || items.slice(items.indexOf(emptyTurnUser) + 1).some(item => item.kind === "turn-result" && item.stopReason === "stopped"))) &&
    !items.slice(items.findIndex(item => item.id === emptyTurnUser.id) + 1)
      .some(isTurnInterruption);
  /*
   * The transcript already shows the daemon's reason as its own row when
   * the turn failed. Quoting it again inside this banner printed the same
   * sentence twice in a row; the banner's job here is the action.
   */
  const failureAlreadyShown =
    // An outside agent's turn says on its own line why it ended; it never sends a stream failure.
    (outsideView !== null && emptyTurnUser !== undefined && outsideTurnSaysWhy(outsideView, emptyTurnUser)) || (
    streamFailure !== undefined &&
    streamFailure.length > 0 &&
    items.some(
      (item) =>
        (item.kind === "error" || item.kind === "status") &&
        item.text === streamFailure,
    ));

  useEffect(() => {
    if (!projectOpen) return;
    const onPointerDown = (event: MouseEvent): void => {
      if (
        event.target instanceof Node &&
        !projectPopoverRef.current?.contains(event.target) &&
        !projectButtonRef.current?.contains(event.target)
      ) {
        setProjectOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setProjectOpen(false);
      projectButtonRef.current?.focus();
    };
    const onFocusIn = (event: FocusEvent): void => {
      if (
        event.target instanceof Node &&
        !projectPopoverRef.current?.contains(event.target) &&
        !projectButtonRef.current?.contains(event.target)
      ) {
        setProjectOpen(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focusin", onFocusIn);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focusin", onFocusIn);
    };
  }, [projectOpen]);

  useLayoutEffect(() => {
    if (!projectOpen) {
      setProjectAnchor(null);
      return;
    }
    const position = (): void => {
      const button = projectButtonRef.current;
      const popover = projectPopoverRef.current;
      if (button === null || popover === null) return;
      const rect = button.getBoundingClientRect();
      // Use layout dimensions, not the scale of the entrance animation.
      const width = popover.offsetWidth;
      const height = popover.offsetHeight;
      const next = {
        top: Math.max(
          12,
          Math.min(rect.bottom + 6, window.innerHeight - height - 12),
        ),
        left: Math.max(12, Math.min(rect.left, window.innerWidth - width - 12)),
      };
      setProjectAnchor((previous) =>
        previous?.top === next.top && previous.left === next.left
          ? previous
          : next,
      );
    };
    position();
    window.addEventListener("resize", position);
    const observer = new ResizeObserver(position);
    if (projectButtonRef.current !== null) {
      observer.observe(projectButtonRef.current);
    }
    if (projectPopoverRef.current !== null) {
      observer.observe(projectPopoverRef.current);
    }
    return () => {
      window.removeEventListener("resize", position);
      observer.disconnect();
    };
  }, [projectOpen]);

  useEffect(() => {
    if (!projectOpen) {
      projectFocusPlaced.current = false;
      return;
    }
    if (projectAnchor === null || projectFocusPlaced.current) return;
    const frame = window.requestAnimationFrame(() => {
      const popover = projectPopoverRef.current;
      if (popover === null) return;
      // Pointer opening should not paint a selected action. Focusing the
      // container still lets Tab enter the portalled dialog naturally.
      const target = projectOpenedWithKeyboard.current
        ? popover.querySelector<HTMLButtonElement>("button") ?? popover
        : popover;
      target.focus({ preventScroll: true });
      projectFocusPlaced.current = true;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [projectAnchor, projectOpen]);

  useEffect(() => {
    setProjectOpen(false);
    setCopied(false);
  }, [session.sessionId]);

  useEffect(() => {
    if (sessionMenuOpen) setProjectOpen(false);
  }, [sessionMenuOpen]);

  // The look's header (timeline switch): the folder opens the project details, the chat's
  // title and its chevron open the session menu, which replaces the overflow button.
  const headerTitle = chatTitle?.trim() || projectName;
  const sessionHeader = (
    <div className="session-meta">
        <div className="cwd-chip-wrap">
          <button
            ref={projectButtonRef}
            className={`session-title-btn ${projectOpen ? "open" : ""}`}
            title={hasWorkspace ? cwd : "No working directory"}
            {...(timelineOn ? { "aria-label": projectName } : {})}
            disabled={!hasWorkspace}
            aria-haspopup={hasWorkspace ? "dialog" : undefined}
            aria-expanded={hasWorkspace ? projectOpen : undefined}
            aria-controls={projectOpen ? "session-project-popover" : undefined}
            onClick={(event) => {
              if (!hasWorkspace) return;
              projectOpenedWithKeyboard.current = event.detail === 0;
              onCloseSessionMenu?.();
              setProjectOpen((open) => !open);
            }}
          >
            <span className="session-icon" aria-hidden="true">
              {timelineOn ? <HeaderIcon name="folder" /> : <FolderIcon />}
            </span>
            {!timelineOn && <span className="session-name">{projectName}</span>}
          </button>
          {projectOpen &&
            createPortal(
              <div
                ref={projectPopoverRef}
                className="cwd-menu session-project-popover"
                id="session-project-popover"
                role="dialog"
                tabIndex={-1}
                aria-label={privateFolder ? "Private folder details" : `Project details for ${projectName}`}
                style={projectAnchor ?? { top: 12, left: 12 }}
              >
                <div className="session-project-summary">
                  <span className="session-project-folder" aria-hidden="true">
                    <FolderIcon open />
                  </span>
                  <span className="session-project-copy">
                    <strong title={projectName}>{projectName}</strong>
                    {privateFolder ? <span>made for this chat</span> : (
                      <span>
                        {projectTaskCount}{" "}
                        {projectTaskCount === 1 ? "task" : "tasks"}
                        {" · "}
                        {projectActiveCount} active
                      </span>
                    )}
                  </span>
                </div>
                <div className="session-project-path" title={cwd}>
                  <FolderIcon />
                  <span>{compactWorkspacePath(cwd)}</span>
                </div>
                <div className="session-project-actions">
                  {onOpenSessionContext !== undefined && (
                    <button
                      type="button"
                      onClick={() => {
                        setProjectOpen(false);
                        onOpenSessionContext();
                      }}
                    >
                      <ContextIcon />
                      <span>Session context</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      void window.agenc.revealFolder(cwd).catch(() => {});
                      setProjectOpen(false);
                    }}
                  >
                    <FolderArrowIcon />
                    <span>Show in file manager</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1200);
                      void window.agenc.clipboardWrite(cwd).catch(() => {});
                    }}
                  >
                    <CopyIcon />
                    <span aria-live="polite">
                      {copied ? "Copied" : "Copy path"}
                    </span>
                  </button>
                </div>
              </div>,
              document.body,
            )}
        </div>
        {timelineOn ? (
          onOpenSessionMenu !== undefined ? (
            <button
              className={`session-title-menu ${sessionMenuOpen ? "open" : ""}`}
              type="button"
              title="Session options"
              aria-haspopup="menu"
              aria-expanded={sessionMenuOpen}
              aria-controls={sessionMenuOpen ? SESSION_MENU_ID : undefined}
              onClick={(event) => {
                setProjectOpen(false);
                onOpenSessionMenu(event.currentTarget);
              }}
            >
              <span className="session-name">{headerTitle}</span>
              <HeaderIcon name="chevron" className="session-title-chevron" />
            </button>
          ) : (
            <span className="session-title-text">
              <span className="session-name">{headerTitle}</span>
            </span>
          )
        ) : onOpenSessionMenu !== undefined && (
          <button
            className={`session-header-menu-btn ${sessionMenuOpen ? "open" : ""}`}
            type="button"
            title="Session options"
            aria-label="Session options"
            aria-haspopup="menu"
            aria-expanded={sessionMenuOpen}
            aria-controls={sessionMenuOpen ? SESSION_MENU_ID : undefined}
            onClick={(event) => {
              setProjectOpen(false);
              onOpenSessionMenu(event.currentTarget);
            }}
          >
            <OverflowIcon />
          </button>
        )}
        <span className="spacer" />
        {timelineOn && chatContext !== undefined && <ChatContextRing usage={chatContext} onOpen={onOpenSessionContext} tooltip />}
      </div>
  );

  const composerFirst = timelineOn && question === undefined;
  const sentMessages = (): string[] => items.flatMap(item =>
    item.kind === "user" && item.delivery !== "failed" ? [visibleUserMessageFrom(item.text).text] : []);

  const input = question !== undefined ? <AskCard key={question.id} ask={question} panel {...(askActions ? { actions: askActions } : {})} /> : readOnly && running ? null : <Composer
        projectCwd={cwd}
        projectSessionId={session.sessionId}
        sentMessages={sentMessages}
        running={running}
        whisperAvailable={!readOnly && whisperAvailable}
        whisperPreparing={whisperPreparing}
        {...(onToggleWhisper !== undefined ? { onToggleWhisper } : {})}
        allowQueue
        {...(hasWorkspace && agentPicker !== undefined ? { agentPicker } : {})}
        {...(outsideControls !== undefined ? { outsideControls } : {})}
        clearOnSend={!composerModes?.includes("goal")}
        disabled={daemonOffline || composerDisabledReason !== undefined}
        {...(composerDisabledReason !== undefined ? { disabledMessage: composerDisabledReason } : {})}
        {...(composerChips !== undefined ? { chips: composerChips } : {})}
        {...(modelSeesImages !== undefined ? { modelSeesImages } : {})}
        {...(composerModes !== undefined ? { modes: composerModes } : {})}
        {...(composerRuntimeModes !== undefined
          ? { runtimeModes: composerRuntimeModes }
          : {})}
        {...(onComposerModesChange !== undefined
          ? { onModesChange: onComposerModesChange }
          : {})}
        {...(promptForChat ? { inject: { ...promptForChat, restoredPrompt: true } } : compose !== undefined ? { inject: compose } : {})}
        {...(promptForChat ? { onInjectConsumed: () => setRestoredPrompt(null) } : onComposeConsumed !== undefined
          ? { onInjectConsumed: onComposeConsumed }
          : {})}
        {...(draftTransfer !== undefined ? { draftTransfer } : {})}
        {...(onDraftTransferConsumed !== undefined
          ? { onDraftTransferConsumed }
          : {})}
        onSend={timelineOn ? sendAndFollow : onSend}
        {...(onResolve !== undefined ? { onResolve, resolveSessionId: session.sessionId } : {})}
        {...(compactCommand !== undefined ? { onCompact: compactCommand } : {})}
        onStop={onStop}
      />;

  return (
    <>
      {headerHost === undefined
        ? sessionHeader
        : headerHost === null
          ? null
          : createPortal(sessionHeader, headerHost)}
      {timelineOn && session.cwd && <WorktreeSetupStep key={session.cwd} cwd={session.cwd} />}
      {/* The chat look has no git strip in the chat (product decision, 2026-11-18): the branch, what is uncommitted and the
          pull requests are in the header's workspace and git panel. */}
      {composerFirst && input}
      <Transcript
        findInChat
        {...(timelineOn && notice?.tone === "error" ? { announcedError: notice.text } : {})}
        {...(timelineOn ? { asks, sentMessage, ...(askActions ? { askActions } : {}), ...(emptyTurnShown && emptyTurnUser !== undefined ? { unanswered: emptyTurnUser.id } : {}) } : {})}
        {...(timelineOn && !readOnly ? { onStopForRecovery, recoveryModel: model ?? undefined, onChangeModel: onOpenModelPicker } : {})}
        {...(timelineOn && !readOnly && onCompact !== undefined ? { onCompact } : {})}
        {...(timelineOn && !readOnly && session.outsideAgent && (session.outsideChat?.signingIn || !session.outsideChat?.openInCli)
          ? { login: session.outsideChat?.signingIn
              ? { label: "Back to chat", run: () => window.agenc.outsideChatBack(session.sessionId) }
              : { label: "Sign in", run: turnId => window.agenc.outsideChatOpenCli(session.sessionId, turnId) } } : {})}
        opening={opening || loadingHistory}
        history={segments?.map(segment => <HistorySegment key={segment.snapshot.sessionId} segment={segment} linkPreviews={linkPreviews} />)}
        {...(timelineOn && !opening && !running && !loadingHistory && !items.length && !segments?.some(s => s.snapshot.entries.length) ? { emptyLabel:
          historyError === session.sessionId ? "Earlier messages unavailable" :
          [session.outsideAgent ? agentLabel(session.outsideAgent) : "AgenC",
            privateFolder ? PRIVATE_FOLDER_NAME : session.cwd?.split(/[\\/]/).filter(Boolean).pop()].filter(Boolean).join(" · ")
        } : {})}
        items={items}
        marketCards={<ChatMarketCards sessionId={session.sessionId} />}
        marketCardsAt={(at, last) => <ChatMarketCards key={`cards-${at ?? ""}`} sessionId={session.sessionId} at={at} last={last} userIds={chatUserIds} />}
        snapshotTruncated={snapshotTruncated}
        streaming={running}
        {...(!readOnly ? { onContinue: () => continueInterruptedTurn(onContinue) } : {})}
        linkPreviews={linkPreviews}
        showCostInGoals={showCostInGoals}
        {...(!readOnly && onContinueGoal !== undefined ? { onContinueGoal } : {})}
        {...(!(readOnly && running) && !session.outsideChat?.signingIn ? { onRetry: (item) => {
          const original = outsideView && item.clientMessageId ? projectionItems.find(entry => entry.kind === "user" && entry.clientMessageId === item.clientMessageId) : undefined;
          return onRetry(original?.kind === "user" ? original : item);
        } } : {})}
        {...(onRetryChatOpen !== undefined ? { onRetryChatOpen } : {})}
        sessionKey={session.sessionId}
        {...(onAttachSelection !== undefined ? { onAttachSelection } : {})}
        {...(session.cwd !== undefined ? { cwd: session.cwd } : {})}
        {...(turnStartedAt !== undefined ? { turnStartedAt } : {})}
        {...(ticker !== undefined ? { ticker } : {})}
        {...(timelineEnabled() ? { timeline: true, timelineExtras } : {})}
        {...(outsideView !== null ? { timelineTurns: outsideView.turns } : {})}
        {...(checkpoints !== null ? { userTools } : {})}
      />
      {checkpoints?.undo != null && !running && <RestoreUndo conversation={checkpoints.undo.conversation} undo={checkpoints.undoRestore} />}
      {!timelineOn && emptyTurnShown && emptyTurnUser !== undefined && (
          <div className="empty-turn-note">
            <span>
              {failureAlreadyShown ? (
                <>The turn ended with no answer.</>
              ) : streamFailure !== undefined && streamFailure.length > 0 ? (
                <>
                  The turn ended with no answer. {turnSource === "the daemon" ? "The daemon" : turnSource} reported:{" "}
                  <code className="empty-turn-reason">{streamFailure}</code>
                </>
              ) : (
                <>
                  The turn ended with no answer, and {turnSource} gave no reason.
                </>
              )}
            </span>
            <button
              type="button"
              className="empty-turn-action"
              onClick={() => void onRetry(emptyTurnUser)}
            >
              Retry
            </button>
            {onOpenModelPicker !== undefined && (
              <button
                type="button"
                className="empty-turn-action"
                title={
                  model !== null && model.length > 0
                    ? `Switch from ${model}`
                    : "Switch model"
                }
                onClick={onOpenModelPicker}
              >
                Switch model
              </button>
            )}
          </div>
        )}
      {!readOnly && !opening && <EffectReviewCard key={session.sessionId} sessionId={session.sessionId} running={running} onResolve={onResolve} />}
      <WhisperRecovery />
      {!readOnly && <WhisperModelNote {...(onToggleWhisper !== undefined ? { onStartListening: onToggleWhisper } : {})} />}
      {authorityWait && (
        <div className={`session-notice session-authority-wait ${authorityWait.failed ? "error" : "pending"}`} role="status">
          <span className="session-notice-text">{authorityWait.failed
            ? "Effort could not be verified. Your message was not sent."
            : "Verifying effort before sending your message."}</span>
          {authorityWait.failed && <button className="btn-secondary" onClick={authorityWait.retry}>Retry</button>}
          <button className="btn-secondary" onClick={authorityWait.cancel}>cancel</button>
        </div>
      )}
      {notice !== undefined && (
        <div className={`session-notice ${notice.tone}${notice.action !== undefined ? " with-action" : ""}`}>
          <span className="session-notice-text" role={timelineOn ? notice.tone === "error" ? "alert" : "status" : undefined}>{notice.text}</span>
          {notice.action !== undefined && <button className="btn-secondary" onClick={notice.action.run}>{notice.action.label}</button>}
          {onDismissNotice !== undefined && (
            <button className="btn-secondary" onClick={onDismissNotice}>
              Dismiss
            </button>
          )}
        </div>
      )}
      {/* Two panels share the space above the input, and the queue is the
          one the user is actively adding to, so it takes the top of the
          stack. Each layer is inset a little further than the one below, so
          the queue reads as nested into the task list and the task list
          into the composer. */}
      <QueuedMessages
        items={queued}
        compact={!timelineOn && todoOpen && latestTodos(items).length > 0}
        {...(queueHold !== undefined ? { hold: queueHold } : {})}
        unsaved={queueUnsaved}
        {...(onQueueResume !== undefined ? { onResume: onQueueResume } : {})}
        onSteer={onQueueSteer}
        onEdit={onQueueEdit}
        onRemove={onQueueRemove}
        onSideChat={onQueueSideChat}
        onDisableQueueing={onQueueDisable}
        onReorder={onQueueReorder}
      />
      {!timelineOn && <TodoCard
        todos={latestTodos(items)}
        open={todoOpen}
        working={running && checklistWrittenInLatestTurn(items, activeWork)}
        onToggle={() => setTodoOpen((value) => !value)}
      />}
      {/* A routine's session is a conversation like any other: it gets the same
          composer and can be asked follow-up questions once its run is done.
          Nothing is bolted on top of it. */}
      {composerAccessory}
      {!composerFirst && input}
      {/* Under the input: the sheets that ride the composer (goal, plan,
          todo, permissions) all mount above it, so down here PRs never
          fight them for room. The expansion opens upward as a sheet.
          Only once the session actually touches git — a "hi" in a repo
          folder does not need the repo's pull requests in its face. */}
      {!timelineOn && cwd !== "" && sessionTouchesGit(items) && <GitRail cwd={cwd} />}
    </>
  );
}
