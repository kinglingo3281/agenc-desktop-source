import { startMarketPresence } from "./marketPresence.js";
import { isWindowVisible, onWindowVisibility } from "./windowVisibility.js";
import { windowTitle } from "./windowTitle.js";
import { useAgentRecipients } from "./useAgentRecipients.js";
import { newChatAheadOptions } from "./newChatAhead.js";
import { AgentChatPane } from "./components/AgentChatPane.js";
import { useOutsideImages } from "./useOutsideImages.js";
import { timelineEnabled } from "./timeline.js";
import { useMotionRoot } from "./motion.js";
import { observeAskEvent, beginAskAnswer, failAskAnswer, restoreAnsweredAsks } from "./components/timeline/askHistory.js";
import { setJobChatOpener, useDelegationJobs } from "./delegationJobs.js";
import { delegateAgentLabel } from "../../shared/delegation.js";
import { continuationStorageKey, goalContinuationError, prepareGoalContinuation, readPendingGoalContinuation, type GoalContinuationDraft } from "./goalContinuation.js";
import type { EarlierRows, GoalApplyTarget } from "./sessionProjection.js";
import { ownValue } from "../../shared/ownValue.js";
import { DesktopUiPreDispatchError } from "../../shared/desktopControl.js";
/**
 * App shell: the Figma layout: floating sidebar card and the work row
 * (content panel plus browser pane), wired to the renderer store and the
 * modal decision flows. Settings is a full-window view; the welcome
 * composer quick-starts sessions with the configured defaults.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { Fragment } from "react";
import { flushSync } from "react-dom";
import { executeDesktopUiCommand } from "./desktopControl.js";
import { createRoutineOwnerReconciler, establishRoutineOwner, routineOwnedSessions, type RoutineOwnerRecord } from "./routineOwner.js";
import { saveSessionMeta } from "./sessionMeta.js";
import { ensureZeroDataRetentionDefault } from "./zeroDataRetentionDefault.js";
import { zeroDataRetentionConfigKey } from "./providerCatalog.js";
import type { DesktopUiRequest } from "../../shared/desktopControl.js";
import { usesRendererWindowControls } from "../../shared/windowChromeGeometry.js";

import type {
  AgentInfo,
  BrowserPaneState,
  CompactSessionResult,
  ElicitationResponsePayload,
  GoalRunStatus,
  LocalModelDetail,
  PermissionMode,
  PermissionDecisionPayload,
  SessionInfo,
  ProviderStatusEntry,
} from "../../shared/types.js";
import { onLiveModelsStale } from "./liveModelCache.js";
import { readLiveModels, unknownModelRefusal } from "./liveModels.js";
import { pickableModels } from "./openRouterRows.js";
import { unofferedModel } from "./unofferedModel.js";
import { agentLabel, AGENT_LIST_ROWS, AgentList, RecipientMarks, useOutsideAgents, type AgentPickFailure, type ChatAgent } from "./components/AgentPicker.js";
import { AgentSignInLine, useAgentSignIn } from "./components/AgentSignIn.js";
import { isOutsideChatId, outsideModelLabel, outsidePermissionChoices, type OutsideAgentId, type OutsideChatState } from "../../shared/outsideAgents.js";
import { agentModeNotice, OpenInCliButton, OutsideCliBanner, OutsideModelPill, outsideCliOpenText } from "./components/OutsideChatControls.js";
import { cleanTurnError, sessionNoticeAfterTranscript, sessionNoticeAfterTurnEvent, type SessionNotice } from "./sessionNotice.js";
import { moveChatDraft, setChatDraft } from "./chatDrafts.js";
import { compactingNotice, compactNotice } from "./compactChat.js";
import { agentSwitchFailure, continueInAgencFailure, newChatFailure, PlainWords, type NewChatFailure } from "./coreRefusal.js";
import { QuickStartError } from "./components/QuickStartError.js";
import {
  nativeImageCapability,
  nativeImageDelivery,
} from "../../shared/promptAttachments.js";
import {
  busySessions,
  sameFlatRecord,
  sessionIsBusy,
  transcriptForSession,
  uid,
  useRendererStore,
  type TranscriptItem,
} from "./store.js";
import { icons } from "./icons.js";
import { useBrowserSuspension } from "./useBrowserSuspension.js";
import {
  avatarSrc,
  loadAvatarChoice,
  saveAvatarChoice,
  type AvatarChoice,
} from "./avatar.js";
import {
  DEFAULT_SHORTCUT_MODEL_PICKER,
  PINNED_MODEL_LIMIT,
  applyTheme,
  composerModelsFor,
  configuredProjectCwd,
  loadSettings,
  saveSettings,
  togglePinnedModel,
  type AppSettings,
} from "./settings.js";
import { imageAttachmentPathsFromContent } from "./audioNotes.js";
import { cleanIpcError, prefetchSettingsData, setPluginStatus, settingsCache } from "./settingsData.js";
import { matchesShortcut } from "./shortcutValidation.js";
import {
  archivedSessionRowIsVisible,
  confirmedSessionModelIdentity,
  displayTitle,
  hasOldTitle,
  hasSessionPresentation,
  isLeakedPrefixTitle,
  loadSessionMeta,
  oldTitleMessages,
  restoredSessionModelIdentity,
  sessionLastInteractionIsGoal,
  sessionRowIsVisible,
  titleFromPrompt,
  updateSessionMeta as updatePersistedSessionMeta,
  withAgentTitles,
  withRetitledOldChats,
  type SessionMeta,
  type SessionMetaMap,
} from "./sessionMeta.js";
import {
  sidebarSessionProject,
  sidebarSessionProjectCwd,
  sidebarWorkspaceLabel,
  stableSidebarWorkspaceOrder,
} from "./sidebarModel.js";
import { AppShortcuts } from "./components/ShortcutSheet.js";
import type { SettingsSection } from "./components/SettingsView.js";
import { SearchPalette } from "./components/SearchPalette.js";
import { OpenSourceNoticesDialog } from "./components/InfoDialogs.js";
import { BrowserPane } from "./components/BrowserPane.js";
import { SidebarReveal } from "./components/SidebarToggle.js";
import { ChatNavigationControls } from "./components/ChatNavigationControls.js";
import { TerminalPane } from "./components/TerminalPane.js";
import { clearBlockRunsForSession } from "./components/Markdown.js";
import { AgentsPane } from "./components/AgentsPane.js";
import { SessionMenu } from "./components/SessionMenu.js";
import { editQueuedMessage } from "./components/QueuedMessages.js";
import { Sidebar } from "./components/Sidebar.js";
import { useArchiveUndo } from "./components/ArchiveUndo.js";
import { RoutinesPane, type RoutineEditorState } from "./components/routines/RoutinesPane.js";
import { MarketBoundary } from "./components/market/MarketBoundary.js";
import { MarketPane } from "./components/market/MarketPane.js";
import { MarketApprovalToast } from "./components/market/MarketApprovalToast.js";
import { ModifiedSend } from "./sendShortcut.js";
import { MarketChatCardsContext, focusChatCard, keepChatCards, type MarketChatCards } from "./components/market/ChatMarketCard.js";
import { selectMarketJob, useMarketApprovals } from "./market.js";
import { waitingCount } from "./components/market/WaitingForYou.js";
import { keepMarketPlace, keptMarketPlace } from "./components/market/openJobsMemory.js";
import { useRoutineNotifications } from "./components/routines/useRoutineNotifications.js";
import { asksForFolderTrust, mayAutoTrustSession } from "./components/routines/routineSessionPolicy.js";
import { projectTrustNotice } from "./projectTrustNotice.js";
import { activeSessionPermission } from "../../shared/sessionPermission.js";
import { toolDisplayName } from "../../shared/toolNames.js";
import type { Routine, RoutineRun } from "../../shared/routines.js";
import {
  catalogContextWindow,
  catalogLabel,
  catalogVision,
  compactComposerModelLabel,
  formatModelName,
  isModelUnavailable,
  modelsForProvider,
  usableProviderDefault,
  type CatalogModel,
} from "./modelCatalog.js";
import { useSessionEffort } from "./useSessionEffort.js";
import { useSessionVerbosity } from "./sessionVerbosity.js";
import type { SessionVerbosity } from "../../shared/responseDetail.js";
import { resolvedEffort } from "./effort.js";
import { serviceTierForSpeed, speedLevelsFor } from "./speed.js";
import { providerCanBeDefault } from "./defaultModelPersistence.js";
import { defaultsForInstalledLocalModel } from "./localModelDefaults.js";
import { goalChatRunId } from "./goalChatAssociation.js";
import { goalRunBounds } from "./goalBounds.js";
import { forgetSavedGoalRun, savedGoalRun, watchGoalStatus } from "./goalRunRecovery.js";
import { goalClosingMessage, goalDeliveredCommit, goalRunEndNotice, goalStageChildRunId, goalStageNarration } from "./goalNarration.js";
import { missingGoalItems, rememberedGoalItems, rememberGoalItems } from "./goalNarrationStore.js";
import { goalInitNotice } from "./goalInitNotice.js";
import { goalStartErrorNotice, goalStartModel, sendGoalStart, type GoalModelSource } from "./goalStart.js";
import { goalCheckForFolder, goalVerification } from "./goalVerification.js";
import { resolveActiveSessionModel } from "./activeSessionModel.js";
import { requireWhisperChatReady } from "./whisperChatReady.js";
import { PROVIDER_CATALOG } from "./providerCatalog.js";
import {
  modelsForPicker,
  preferredAvailableModel,
  providerHasAuthoritativeModelDiscovery,
} from "./modelPickerModels.js";
import {
  ModelPickerDialog,
  type PickerModel,
} from "./components/ModelPickerDialog.js";
import { TokenCorePanel } from "./components/TokenCore.js";
import { lastSessionTurnModels, matchContextMeasurement, measuredContextTokens } from "./sessionUsage.js";
import { coreChatContext } from "./chatContext.js";
import { cycleChatArea } from "./chatAreaFocus.js";
import { resolveContextIdentity } from "./contextInspection.js";
import {
  composerModesAfterSend,
  stripModePrefixes,
} from "./components/composerModes.js";
import { SessionView } from "./components/SessionView.js";
import { DiffReviewProvider } from "./components/DiffReview.js";
import { ResponseDetailSelector } from "./components/ResponseDetailSelector.js";
import { GitPanel } from "./components/GitPanel.js";
import { LineageDock, LineageToggle, type LineageSource } from "./components/LineagePanel.js";
import { closeChild, openChild, registerChildSessionOpener } from "./childView.js";
import { openLineageJob, registerLineageJobOpener, registerLineageJobs, type LineageOpen } from "./lineage.js";
import { connectDelegationLineage } from "./delegationLineage.js";
import { WorktreeStartToggle } from "./components/WorktreeStartToggle.js";
import { EFFECT_REVIEWS_CHANGED } from "./effectReviewController.js";
import { describeChatOpenFailure } from "./chatOpenErrorText.js";
import { chatClosedSentence } from "../../shared/chatClosed.js";
import { WhisperRecovery } from "./components/WhisperRecovery.js";
import { WhisperModelNote } from "./components/WhisperModelNote.js";
import { SettingsView, permissionOptionsFor, PERMISSION_LABELS as permissionLabels } from "./components/SettingsView.js";
import { WindowControls } from "./components/WindowControls.js";
import { useAppUpdate } from "./useAppUpdate.js";
import { appUpdateIndicatorLabel, showAppUpdateIndicator, updateInstallingNotice } from "./appUpdatePresentation.js";
import { Composer, type ComposerDraft } from "./components/Composer.js";
import { WhisperIcon } from "./components/WhisperMode.js";
import { HeaderIcon } from "./components/HeaderIcons.js";
import { isWhisperAvailable, isWhisperPreview, setWhisperEnabled, useWhisperMode, useWhisperTarget, whisperModelReady } from "./whisperMode.js";
import { GoalStageLine } from "./components/GoalStageLine.js";
import { PermissionDialog } from "./components/PermissionDialog.js";
import { CrossProviderConsentDialog, crossProviderConsentQueue } from "./components/CrossProviderConsentDialog.js";
import { ElicitationDialog } from "./components/ElicitationDialog.js";
import { ReviewsPanel } from "./components/ReviewsPanel.js";
import { PluginsSurface } from "./components/plugins/PluginsSurface.js";
import { EmptyState } from "./components/Onboarding.js";
import { cleanPersonName } from "../../shared/personName.js";
import { MARKET_EARNING_SETTINGS_EVENT } from "../../shared/market.js";
import { CyclingDescription, WelcomeCards } from "./components/WelcomeCards.js";
import { ModelChoice } from "./components/ModelChoice.js";
import {
  availableCodingAgents, codingAgentUsable, LOCAL_MODEL_PROVIDERS, MODEL_CHOICE_KEY,
  usableCoreModel, useLocalModelInventory,
} from "./modelChoice.js";
import { LocalModelSheet } from "./components/LocalModelSheet.js";
import { RuntimeSheet } from "./components/RuntimeSheet.js";
import type { WelcomeCardId } from "./welcomeCards.js";
import { readableFlowError, runLocalModelFlow, type FlowNarration } from "./localModelFlow.js";
import { installWithProgress } from "./localModelInstall.js";
import { startLocalRuntimeForDefault } from "./localRuntimeAutostart.js";
import {
  LOCAL_MODEL_CONTEXT_TOKENS,
  type LocalModelCandidate,
  type RuntimeInstallOption,
} from "../../shared/localModels.js";
import {
  projectionResyncSignature,
  resyncRetryDelay,
} from "./resync.js";
import {
  absenceMeansSessionDied,
  deadSessionRecoveryAction,
  failedAdmissionRetryItem,
  recoverySessionRequest,
  existingSessionLightMode,
  type RecoverySessionRequest,
} from "./sessionRecovery.js";
import { allowsSomething, answersThisAsk } from "./nextAsk.js";
import { nextQueuedPrompt } from "./queuedPromptDrain.js";
import {
  carryQueuedPrompt,
  dropDeliveredPrompts,
  forgetQueuedPrompts,
  handOffQueuedPrompt,
  heldQueuedSessions,
  loadQueuedPrompts,
  pauseQueuedPrompts,
  resolveHandOff,
  resumeQueuedPrompts,
  retryItemFor,
  returnQueuedPrompt,
  saveQueuedPrompts,
  settleQueuedPrompt,
  transcriptConfirmsMessages,
  transferQueuedPrompt,
  withQueued,
  type QueuedPromptState,
} from "./queuedPromptStore.js";
import { whisperQueueAdmission, type QueuedPromptAdmissionObserver } from "./whisperQueueAdmission.js";
import type { ResolveToolCallCommand } from "./resolveCommand.js";
import {
  canGoBackSessionNavigation,
  canGoForwardSessionNavigation,
  createSessionNavigationHistory,
  goBackSessionNavigation,
  goForwardSessionNavigation,
  replaceSessionNavigation,
  visitSessionNavigation,
  type SessionNavigationHistory,
} from "./sessionNavigation.js";
import {
  createdSessionModelMetadata,
  defaultSessionCreationModels,
  resolveDefaultSessionModel,
  withDefaultSessionModel,
  type ResolvedDefaultSessionModel,
} from "./defaultSessionModel.js";
import { installTurnExtras, noteTranscriptSnapshot } from "./turnExtras.js";
import { personStayed } from "./createdChatView.js";

/** The two things that can share the column to the right of the chat. */
type SidePane = "browser" | "terminal" | "agents";
/** Presentation state for the active session's context inspector. */
type SessionContextMode = "closed" | "floating" | "docked";
type HydrationAttempt = "succeeded" | "failed" | "deferred" | "skipped";

/**
 * A model with no catalog row still gets the house naming rule, rather than
 * its raw id with the dashes knocked out ("qwen/qwen3 14b"). See
 * formatModelName in modelCatalog.ts for the rule itself.
 *
 * At module scope because callbacks created early in the component use it,
 * and the component can return before a local `const` would initialise —
 * the placeholder branch does exactly that. A handler firing in that render
 * then died on "Cannot access 'modelDisplay' before initialization", which
 * is how a model switch could silently do nothing.
 */
/** One message to several agents at once (Agent list toggles). Off until there is an orchestrator. */
const MULTI_AGENT_SEND = false;

/** Session context for an outside agent's chat: the model its CLI last reported, and that CLI's own reading. */
function outsideContextProps(harness: OutsideAgentId, chat: OutsideChatState | undefined) {
  const model = chat?.reportedModel ?? chat?.pick?.model ?? null;
  return {
    model, provider: harness, chatContext: chat?.contextUsage ?? null, providerLabel: agentLabel(harness),
    modelLabel: model === null ? "Your own setting" : outsideModelLabel(model),
    // What the CLI reported for every turn, kept by the chat host, and the account windows the picker shows.
    outsideUsage: chat?.usage ?? null, planWindows: chat?.planWindows ?? [],
  };
}

function modelDisplay(name: string): string {
  return formatModelName(name);
}

const EMPTY_SESSIONS: readonly SessionInfo[] = [];

function workspaceName(cwd: string): string {
  return sidebarWorkspaceLabel(cwd).name;
}

/** The chat's title for the header strip (timeline switch), read the way the sidebar row reads it. */
function chatHeaderTitle(session: SessionInfo, meta: SessionMeta | undefined): string | undefined {
  if (meta?.title !== undefined && !isLeakedPrefixTitle(meta.title)) return displayTitle(meta.title);
  return session.title || session.objective || undefined;
}

/**
 * How much carried conversation makes a model switch worth warning about.
 * Below this the reprocessing is quick enough that a notice is just noise.
 */
const CONTEXT_REPROCESS_NOTICE_TOKENS = 25_000;


/**
 * Picking bypass is the trust decision. The daemon gates an unknown folder
 * with "approve every call" and that gate sits above the session mode, so
 * without this the user chooses bypass and still gets a sheet per tool.
 * Failure stays quiet: the worst case is the old behavior, being asked.
 */
/**
 * Short sentences the live line rotates through, per stage. A stage can
 * take minutes, and one frozen sentence for that long reads as a hang; the
 * rotation narrates what that stage is actually about, with the run's own
 * check spliced in where it belongs.
 */
const GOAL_STAGE_PHRASES: Readonly<Record<string, readonly string[]>> = {
  intake: ["reading the goal", "freezing it into a spec with a digest"],
  worktree: ["taking an isolated worktree", "your tree stays untouched"],
  plan: [
    "reading the repo before touching anything",
    "mapping what exists against the goal",
    "deciding what to change and what to leave alone",
    "writing the plan the run will be held to",
  ],
  implement: [
    "making the change in the worktree",
    "following the plan, nothing outside it",
    "the change stays isolated until proven",
  ],
  verify: [
    "running {check}",
    "the change must pass {check}",
    "a verify agent double-checks the result",
  ],
  review: [
    "an independent reviewer reads the patch",
    "it sees only the goal, the diff and the evidence",
    "waiting for the verdict",
  ],
  finalize: ["committing the change", "sealing the evidence ledger"],
};

const GOAL_NO_CHECK_VERIFY_PHRASES: readonly string[] = [
  "this project has no test command to run",
  "a verify agent checks the result",
];

async function trustForBypass(cwd: string, mode: string): Promise<void> {
  if (mode !== "bypassPermissions" || cwd.trim().length === 0) return;
  await window.agenc.trustWorkspace(cwd).catch(() => {});
}

interface SessionCreationGuard {
  readonly current: () => boolean;
  readonly deferActivation: (sessionId: string, activate: () => void) => void;
}
interface WhisperPreparation {
  cancelled: boolean;
  sessionId: string | null;
  navigation: number;
  timer: number | null;
  activate: (() => void) | null;
  current: () => boolean;
}

/**
 * Keeps the previous object while a derived record's entries are unchanged,
 * so a memoized child sees one identity per content rather than a fresh
 * object on every parent render. Plain function over a ref the component
 * owns: the records are derived below App's early returns, where no hook
 * may be called.
 */
function stableRecord<T extends Readonly<Record<string, unknown>>>(ref: { current: T }, value: T): T {
  if (ref.current !== value && !sameFlatRecord(ref.current, value)) ref.current = value;
  return ref.current;
}

/** The composer's words in a chat Core could not reopen (TranscriptSnapshot.notContinuable). */
export const CHAT_NOT_CONTINUABLE = "this chat can't be continued here, start a new session to keep working";

export function App({
  justOnboarded = false,
}: {
  /** True only when setup finished in this launch. Gates the model choices. */
  readonly justOnboarded?: boolean;
} = {}): ReactNode {
  useMotionRoot();
  const updateSessionMeta = useCallback((map: SessionMetaMap, sessionId: string, patch: SessionMeta): SessionMetaMap =>
    updatePersistedSessionMeta(map, sessionId, patch), []);
  useEffect(() => { if (timelineEnabled()) installTurnExtras(); }, []);
  const [state, dispatch] = useRendererStore();
  const appUpdate = useAppUpdate();
  const [creating, setCreating] = useState(false);
  const whisperPreparationRef = useRef<WhisperPreparation | null>(null);
  const [whisperPreparing, setWhisperPreparing] = useState(false);
  const whisperNavigationEpochRef = useRef(0);
  const welcomeDraftRef = useRef<ComposerDraft>({ text: "", attachments: [] });
  const [, refreshWhisperReadiness] = useState(0);
  const rememberWelcomeDraft = useCallback((draft: ComposerDraft): void => {
    const readinessChanged = welcomeDraftRef.current.ready !== draft.ready;
    welcomeDraftRef.current = draft;
    if (readinessChanged && whisperPreparationRef.current !== null) refreshWhisperReadiness(value => value + 1);
  }, []);
  /*
   * A new chat Core refused gives its message back. The pending shell took the
   * welcome composer's place while the chat was made, and Settings (the
   * refusal's Add key) takes it again, so until the next send each welcome
   * composer starts with what the last one held, attachments included.
   */
  const [welcomeDraftKept, setWelcomeDraftKept] = useState<string | null>(null);
  const [whisperDraftTransfer, setWhisperDraftTransfer] = useState<{
    sessionId: string; id: string; draft: ComposerDraft;
  } | null>(null);
  const cancelWhisperPreparation = useCallback((): void => {
    const pending = whisperPreparationRef.current;
    if (!pending) return;
    pending.cancelled = true;
    if (pending.timer !== null) window.clearTimeout(pending.timer);
    pending.timer = null;
    setWhisperPreparing(false);
    setWhisperEnabled(false);
  }, []);
  const [createError, setCreateError] = useState<string | NewChatFailure | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  /**
   * macOS and frameless Linux own a real title strip. SessionView portals
   * its project/session controls into this host so identity and pane tools
   * occupy one physical row instead of stacking two 44px headers.
   */
  const [sessionHeaderHost, setSessionHeaderHost] =
    useState<HTMLDivElement | null>(null);
  /**
   * The default effort preference is read and persisted through the config
   * bridge, solely for new sessions. Existing sessions own their selection.
   * Declared up here with the other state: App returns early for the
   * settings view, and a hook below that runs on only some renders.
   */
  const [effort, setEffort] = useState<string | null>(null);
  const effortRef = useRef<string | null | Promise<string | null>>(null);
  useEffect(() => {
    const read = window.agenc.configGet("reasoning_effort").then(value => value.trim() || null);
    // A first send can beat the config read. Carry that read into the new
    // chat, unless the person picked an effort on the welcome composer.
    const pending = timelineEnabled() ? read.catch(() => null) : null;
    if (pending) effortRef.current = pending;
    void (pending ?? read)
      .then((stored) => {
        if (pending && effortRef.current !== pending) return;
        effortRef.current = stored;
        setEffort(stored);
      })
      .catch(() => setEffort(null));
  }, []);
  const pickEffort = useCallback((value: string): void => {
    effortRef.current = value;
    setEffort(value);
    void window.agenc.configSet("reasoning_effort", value).catch(() => {});
  }, []);
  /**
   * Response detail for the conversation the welcome composer will start.
   * It belongs to that conversation only: each new one starts Balanced
   * (inherited), so an untouched control changes nothing Core sends.
   */
  const [welcomeVerbosity, setWelcomeVerbosity] = useState<SessionVerbosity>(null);
  const welcomeVerbosityRef = useRef<SessionVerbosity>(null);
  const pickWelcomeVerbosity = useCallback((value: SessionVerbosity): void => {
    welcomeVerbosityRef.current = value;
    setWelcomeVerbosity(value);
  }, []);
  /**
   * Speed is the `service_tier` key: "priority" is Fast (OpenAI priority
   * processing, Anthropic fast mode), anything else is Standard, which
   * clears the key rather than storing a second spelling of the default.
   */
  const [speed, setSpeed] = useState<string | null>(null);
  const speedRef = useRef<string | null>(null);
  useEffect(() => {
    void window.agenc
      .configGet("service_tier")
      .then((value) => {
        const stored = value.trim().length > 0 ? value.trim() : null;
        speedRef.current = stored;
        setSpeed(stored);
      })
      .catch(() => setSpeed(null));
  }, []);
  const pickSpeed = useCallback((value: string): void => {
    const next = serviceTierForSpeed(value);
    speedRef.current = next;
    setSpeed(next);
    void (next === null
      ? window.agenc.configUnset("service_tier")
      : window.agenc.configSet("service_tier", next)
    ).catch(() => {});
  }, []);
  /**
   * A stored Fast only means something on a model with a fast tier. Clear
   * it when the active model has none, so switching back to a fast-tier
   * model later cannot silently resume the premium price.
   */
  const syncSpeedForModel = useCallback(
    (model: string, provider: string): Promise<void> => {
      if (speedRef.current === null || speedLevelsFor(model, provider).length > 0) {
        return Promise.resolve();
      }
      speedRef.current = null;
      setSpeed(null);
      return window.agenc.configUnset("service_tier").catch(() => {});
    },
    [],
  );

  /** Anchor for the panel header's session menu; null while it is shut. */
  const [sessionMenuAt, setSessionMenuAt] = useState<{
    readonly top: number;
    readonly left: number;
    readonly trigger: HTMLElement;
  } | null>(null);
  const [browserState, setBrowserState] = useState<BrowserPaneState>({
    visible: false,
    tabs: [],
    activeTabId: "",
    viewport: "responsive",
    inspecting: false,
    annotating: false,
    url: "",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    agentDriving: false,
  });
  /**
   * Whatever the app pushes into the composer: element picks and annotated
   * shots from the browser panel, and a prompt handed back when the session
   * it was meant for died before answering.
   */
  const [browserContext, setBrowserContext] = useState<{
    readonly text?: string;
    readonly image?: string;
    readonly replace?: boolean;
    readonly nonce: number;
  } | null>(null);
  /*
   * The verified-change run. It is not a session, so it does not live in
   * the transcript: the panel opens from "+", and while the daemon works
   * the run's stages sit on the input like the task list does.
   */
  const [goalRun, setGoalRun] = useState<GoalRunStatus | null>(null);
  // Admission must be synchronous: repository setup and run.start both await
  // IPC, and a second send can arrive before React renders the first run.
  const goalStartPendingRef = useRef(false);
  const goalRunRef = useRef<GoalRunStatus | null>(null);
  goalRunRef.current = goalRun;
  /** The session a run is narrating into, and the stage it last announced. */
  const goalSessionRef = useRef<string | null>(null);
  /** Invalidates pending stop notices when another Goal starts or the chat changes. */
  const goalNoticeGenerationRef = useRef(0);
  /** The folder the running Goal was sent from, for its Apply button. */
  const goalCwdRef = useRef<string | null>(null);
  /** The run the user pressed stop on: its end is not an error. */
  const goalCancelledByUserRef = useRef<string | null>(null);
  /*
   * A Goal's words are written only by this app, never into Core's
   * transcript of the chat, so they are also kept per chat and put back
   * after a restart (goalNarrationStore.ts).
   */
  const narrateGoal = useCallback((sessionId: string, items: readonly TranscriptItem[]): boolean => {
    dispatch({ type: "appendLocal", sessionId, items });
    return rememberGoalItems(sessionId, items);
  }, [dispatch]);
  const [goalStage, setGoalStage] = useState<string | undefined>(undefined);
  const [goalStatusWarning, setGoalStatusWarning] = useState<string | null>(null);
  const goalStatusGenerationRef = useRef(0);
  const [goalControlRevision, setGoalControlRevision] = useState(0);
  const [goalControlPending, setGoalControlPending] = useState<string | null>(null);
  const goalControlPendingRef = useRef<{ runId: string; token: string } | null>(null);
  const goalPauseRequestRef = useRef<{ runId: string; requestId: string } | null>(null);
  /** Stage messages already written into the chat, so none repeats. */
  const goalToldRef = useRef<Set<string>>(new Set());
  const goalMessagesRef = useRef(new Map<string, Map<string, Promise<void>>>());
  /** One line for the ticker: rotating short sentences for the stage. */
  const [goalThought, setGoalThought] = useState<string | null>(null);
  useEffect(() => {
    if (goalRun === null || goalRun.terminal) return;
    if (goalRun.runtimeFailure !== undefined || goalRun.control?.state === "paused") {
      setGoalThought(null);
      return;
    }
    const key = goalStage?.replace(/^workflow\./, "") ?? "";
    const check = goalRun.check?.trim() || "the planned verification commands";
    // Legacy saved runs can carry `true`: "running true" and
    // "the change must pass true" would read as nonsense, or as a real check.
    const phrases = (
      key === "verify" && goalRun.check === "true"
        ? GOAL_NO_CHECK_VERIFY_PHRASES
        : ownValue(GOAL_STAGE_PHRASES, key) ?? ["working on the goal"]
    ).map((phrase) => phrase.replace(/\{check\}/g, check));
    let index = 0;
    setGoalThought(phrases[0] ?? null);
    const timer = window.setInterval(() => {
      index = (index + 1) % phrases.length;
      setGoalThought(phrases[index] ?? null);
    }, 7000);
    return () => window.clearInterval(timer);
  }, [goalStage, goalRun?.runId, goalRun?.terminal, goalRun?.check, goalRun?.control?.state, goalRun?.runtimeFailure]);
  /** When the live run began, so the chat's ticker counts from there. */
  const [goalStartedAt, setGoalStartedAt] = useState<number | null>(null);
  /*
   * A run outlives the window: it belongs to the daemon, and reloading or
   * restarting the app used to orphan it — the work carried on, and nobody
   * was left watching to report how it ended. Remember which run is in
   * flight and pick it back up on load.
   */
  const GOAL_RUN_KEY = "agenc-desktop:goal-run";
  useEffect(() => {
    let saved;
    try { saved = savedGoalRun(window.localStorage.getItem(GOAL_RUN_KEY)); }
    catch { return; }
    if (saved === null) return;
    goalSessionRef.current = saved.sessionId ?? null;
    if (saved.sessionId !== undefined) changeSessionMeta(saved.sessionId, { goalRunId: saved.runId });
    goalCwdRef.current = saved.cwd ?? null;
    setGoalStartedAt(saved.startedAtMs ?? null);
    // Feed restored runs through the ordinary observer, including runs that
    // finished while this window was closed. A transient error retains this
    // identity and retries instead of deleting the only recovery pointer.
    goalRunRef.current = {
      runId: saved.runId, status: "restoring", terminal: false,
      ...(saved.check !== undefined ? { check: saved.check } : {}),
      costUnknown: "unavailable", tokens: 0, steps: [],
    };
    setGoalRun(goalRunRef.current);
    setGoalStatusWarning("Checking saved Goal status.");
    // Once, on load: later runs set the key themselves.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /*
   * A chat's kept Goal items go back in once its transcript has loaded:
   * Core's transcript never held them, so after a restart the chat showed
   * nothing of its runs and no way to apply their changes. Once per load of
   * the chat (a reload hands the projection a new hydration record), and
   * only the items it does not show already.
   */
  const goalItemsRestoredRef = useRef(new Map<string, unknown>());
  useEffect(() => {
    const sessionId = state.activeSessionId;
    if (sessionId === null) return;
    const hydration = state.sessions[sessionId]?.hydration;
    if (hydration?.status !== "ready") return;
    if (goalItemsRestoredRef.current.get(sessionId) === hydration) return;
    goalItemsRestoredRef.current.set(sessionId, hydration);
    const missing = missingGoalItems(rememberedGoalItems(sessionId), transcriptForSession(state, sessionId));
    if (missing.length > 0) dispatch({ type: "appendLocal", sessionId, items: missing });
  }, [state, dispatch]);

  useEffect(() => {
    if (goalRun === null || goalRun.terminal) return;
    const runId = goalRun.runId;
    // Bind all delayed stage/result reads to this run's original chat and
    // folder. A new run may start before the old result finishes loading.
    const narrating = goalSessionRef.current;
    const applyCwd = goalCwdRef.current;
    const pendingMessages = goalMessagesRef.current.get(runId) ?? new Map<string, Promise<void>>();
    goalMessagesRef.current.set(runId, pendingMessages);
    const generation = ++goalStatusGenerationRef.current;
    return watchGoalStatus({
      read: () => window.agenc.goalStatus(runId, narrating ?? undefined),
      onStatus: (status) => {
          if (generation !== goalStatusGenerationRef.current || status.runId !== runId || goalRunRef.current?.runId !== runId) return;
          setGoalStatusWarning(null);
          if (status.startedAt !== undefined) {
            const startedAt = Date.parse(status.startedAt);
            if (Number.isFinite(startedAt)) setGoalStartedAt(startedAt);
          }
          // Core's status does not carry the check; keep the one the run
          // was started with, which the ticker and the closing message name.
          goalRunRef.current = { ...status, check: status.check ?? goalRunRef.current?.check };
          setGoalRun(goalRunRef.current);
          setGoalStage(
            status.steps.find((step) => step.status === "running")?.stage,
          );
          /*
           * The agent's words, as each stage settles. A run with only a
           * spinner shows nothing of what is being done; the plan, the
           * change, the verification verdict are all in the children's
           * final messages, and that is what a chat is for.
           */
          if (narrating !== null) {
            for (const step of status.steps) {
              if (step.status !== "committed") continue;
              const key = `${status.runId}:${step.stage.replace(/^workflow\./, "")}#${step.attempts}`;
              if (goalToldRef.current.has(key)) continue;
              goalToldRef.current.add(key);
              const child = goalStageChildRunId(status.runId, step.stage, step.attempts);
              if (child === null) continue;
              const pending = window.agenc
                .goalStepMessage(child)
                .then((message) => {
                  if (message === null) {
                    goalToldRef.current.delete(key);
                    return;
                  }
                  const text = goalStageNarration(step.stage, message, step.verdict);
                  if (text === null) return;
                  narrateGoal(narrating, [{ kind: "assistant", id: `goal-stage:${key}`, text }]);
                })
                .catch(() => { goalToldRef.current.delete(key); });
              pendingMessages.set(key, pending);
            }
          }
          /*
           * The run is the daemon's business until it ends. Watching it
           * step through its stages was a panel parked on the input, so
           * the app keeps the poll and reports only the outcome.
           */
          if (!status.terminal) {
            /*
             * Say it every poll, not once at the start: a reload clears the
             * notice while the run carries on in the daemon, and the window
             * then showed nothing at all for the length of the work.
             */
            // The view carries the progress now; the strip would repeat it.
            return;
          }
          const failed = status.status !== "completed";
          const cancelledByUser = goalCancelledByUserRef.current === status.runId;
          // Core's own words for the failed step: no credits, an unpriced
          // model, a provider's refusal. Without them every such stop read
          // only "one of its steps kept failing".
          const stopDetail: Promise<string | null> = failed && !cancelledByUser && status.stopReason === "step_retries_exhausted"
            ? window.agenc.goalStopDetail(status.runId).catch(() => null)
            : Promise.resolve(null);
          const closing = narrating;
          const noticeSession = closing ?? activeSessionIdRef.current;
          const noticeGeneration = goalNoticeGenerationRef.current;
          if (closing !== null) {
            const check = status.check ?? goalRunRef.current?.check;
            // The closing line comes after the last stages' own messages,
            // and names the commit Core delivered: the change is not in the
            // user's files until they take it.
            void Promise.all([Promise.all(pendingMessages.values()), stopDetail])
              .then(async ([, detail]) => ({
                detail,
                finalMessage: status.finalMessage ?? await window.agenc.goalStepMessage(status.runId).catch(() => null),
              }))
              .then(({ detail, finalMessage }) => {
                // A completed run's change can be applied from the message.
                const saved = narrateGoal(closing, [
                  {
                    kind: "assistant",
                    id: `goal-result:${status.runId}`,
                    text: goalClosingMessage({
                      runId: status.runId,
                      status: status.status,
                      costUsd: status.costUsd,
                      costEstimated: status.costEstimated,
                      costUnknown: status.costUnknown,
                      stopReason: status.stopReason,
                      check,
                      finalMessage,
                      applyButton: !failed && applyCwd !== null,
                      cancelledByUser,
                      detail,
                      recovery: status.recovery,
                    }),
                    ...(!failed && applyCwd !== null
                      ? {
                          goalApply: {
                            runId: status.runId,
                            cwd: applyCwd,
                            commit: goalDeliveredCommit(finalMessage),
                          },
                        }
                      : {}),
                  },
                ]);
                if (saved) forgetSavedGoalRun(window.localStorage, GOAL_RUN_KEY, status.runId);
                goalMessagesRef.current.delete(status.runId);
              });
            goalSessionRef.current = null;
            setGoalStage(undefined);
            setGoalThought(null);
          } else {
            forgetSavedGoalRun(window.localStorage, GOAL_RUN_KEY, status.runId);
          }
          void stopDetail.then((detail) => {
            if (goalNoticeGenerationRef.current !== noticeGeneration
              || activeSessionIdRef.current !== noticeSession) return;
            setSessionNotice(goalRunEndNotice({
              status: status.status,
              stopReason: status.stopReason,
              cancelledByUser,
              detail,
              finalMessage: status.finalMessage,
            }));
          });
      },
      onError: () => {
        if (generation !== goalStatusGenerationRef.current) return;
        setGoalStatusWarning(goalRunRef.current?.runtimeFailure !== undefined
          ? "Goal status is unavailable. Reconnecting. Its last observed state was stopped."
          : "Goal status is unavailable. Reconnecting. The run may still be working.");
      },
    });
  }, [goalRun?.runId, goalRun?.terminal, goalControlRevision]);

  /*
   * With the Goal tag lit, the message is not a message: it is the goal of
   * a verified run. Nothing goes to the conversation; the run's one open
   * question is asked first, then the daemon takes it from there.
   */
  /*
   * A goal run is the app's work, so it belongs in a chat like any other:
   * the message the user sent, then the agent working. The run itself lives
   * in the daemon and has no conversation of its own, so the session is
   * opened here and each stage it reaches is written into that transcript.
   */
  const startGoalRun = (
    goal: string,
    cwd: string,
    check: string,
    inSession?: string,
    root: string | null = null,
    /** Modes handed to the new chat until run.start accepts the Goal. */
    chatModes?: readonly string[],
  ): Promise<void> => {
    goalNoticeGenerationRef.current += 1;
    // Home Goals use the welcome pick, never the chat created to narrate them.
    // Read refs at dispatch so async setup cannot retain an earlier selection.
    const readModelSource = (): GoalModelSource => ({
      settings: inSession === undefined ? draftSettingsRef.current : settingsRef.current,
      snapshot: stateRef.current.snapshot ?? { defaultProvider: null, defaultModel: null, providers: [] },
      ...(inSession === undefined ? {} : {
        session: stateRef.current.snapshot?.sessions.find(session => session.sessionId === inSession) ?? {},
        stored: persistedSessionMetaRef.current[inSession],
        confirmed: sessionMetaRef.current[inSession],
      }),
    });
    let dispatchedProvider: string | undefined;
    // Goal is a one-run request. The stage line owns progress after dispatch;
    // leaving the tag armed would turn every follow-up into another run.
    // Sent from an open chat, the run narrates right there — switching the
    // "+" option never moves the user to another session. A fresh session
    // is only opened when the goal was sent from the home screen.
    const narrateIn = (sessionId: string): Promise<void> => {
      /*
       * Core runs a Goal at the repository root and grants bypass only in a
       * trusted project ("Bypass permissions mode requires project trust;
       * using default mode"). Trust is keyed by project root, and a folder
       * picked inside a repository that holds its own package.json is its
       * own project: trusting it left the root untrusted, and a bypass Goal
       * ran in default mode, asking before every tool. Picking bypass trusts
       * the folder it runs in, as it does for a chat (trustForBypass).
       */
      return trustForBypass(root ?? cwd, sessionPermission).then(() => sendGoalStart(
        request => {
          dispatchedProvider = request.provider;
          return window.agenc.goalStart(request);
        },
        {
          goal,
          cwd,
          // A goal's children run headless in their worktree; in the composer's
          // default mode nothing could approve their edits and every one was
          // refused (soak F63). Leave the mode to the workflow's own default.
          ...(sessionPermission !== "default"
            ? { permissionMode: sessionPermission as PermissionMode }
            : {}),
          // The daemon enforces a spend cap and a deadline; until now the app
          // sent neither and a goal could run until it finished or was
          // stopped by hand (#196).
          ...goalRunBounds({
            maxCostUsd: settings.goalMaxCostUsd,
            maxHours: settings.goalMaxHours,
            startedAtMs: Date.now(),
          }),
          verification: goalVerification(check),
        },
        readModelSource,
      )
        .then(({ runId }) => {
          goalSessionRef.current = sessionId;
          goalCwdRef.current = cwd;
          clearComposer(sessionId);
          setModesBySession((current) => ({
            ...current,
            [sessionId]: (current[sessionId] ?? []).filter((key) => key !== "goal"),
          }));
          if (inSession === undefined) setHomeModes([]);
          changeSessionMeta(sessionId, { lastInteraction: "goal", goalRunId: runId });
          narrateGoal(sessionId, [{ kind: "user", id: `goal-ask:${uid()}`, text: goal }]);
          const startedAtMs = Date.now();
          setGoalStartedAt(startedAtMs);
          setGoalStatusWarning(null);
          goalRunRef.current = {
            runId,
            status: "starting",
            terminal: false,
            goal,
            check,
            costUnknown: "unavailable",
            tokens: 0,
            steps: [],
          };
          setGoalRun(goalRunRef.current);
          try {
            window.localStorage.setItem(
              GOAL_RUN_KEY,
              JSON.stringify({ runId, sessionId, check, cwd, startedAtMs }),
            );
          } catch {
            setSessionNotice({
              tone: "info",
              text: "The Goal is running, but AgenC could not save its tracking state. Keep this window open to follow its progress.",
            });
          }
        }));
    };
    const failed = (error: unknown): void => {
      setSessionNotice(goalStartErrorNotice(error, dispatchedProvider ?? goalStartModel(readModelSource()).provider));
    };
    if (inSession !== undefined) {
      return narrateIn(inSession).catch(failed);
    }
    return createSession({
      cwd,
      ...goalStartModel(readModelSource()),
      permissionMode: sessionPermission as PermissionMode,
      projectless: settings.defaultProjectMode === "none",
      origin: "settings-default",
    })
      .then((sessionId) => {
        if (sessionId === null) return;
        changeSessionMeta(sessionId, { title: titleFromPrompt(goal), titleSource: "prompt" });
        if (chatModes !== undefined) {
          setModesBySession((current) => ({ ...current, [sessionId]: chatModes }));
          // Keep the submitted draft visible if the daemon refuses the run.
          returnPromptToComposer(goal, sessionId);
        }
        return narrateIn(sessionId);
      })
      .catch(failed);
  };

  const continueGoalRun = async (sessionId: string, target: GoalApplyTarget, draft: GoalContinuationDraft): Promise<void> => {
    if (stateRef.current.snapshot?.goalContinuationAvailable !== true) throw new Error("Continuing a Goal requires an updated AgenC Core.");
    if (goalStartPendingRef.current || (goalRunRef.current !== null && !goalRunRef.current.terminal)) {
      throw new Error("A Goal is already starting or running. Wait for it to finish before continuing this result.");
    }
    goalStartPendingRef.current = true;
    try {
      let pending = readPendingGoalContinuation(target.runId, window.localStorage);
      if (pending !== null && (pending.sessionId !== sessionId || pending.request.cwd !== target.cwd)) {
        throw new Error("Retry this continuation from its original chat and project.");
      }
      if (pending === null) {
        const model = goalStartModel({ settings: settingsRef.current,
          snapshot: stateRef.current.snapshot ?? { defaultProvider: null, defaultModel: null, providers: [] },
          session: stateRef.current.snapshot?.sessions.find(session => session.sessionId === sessionId) ?? {},
          stored: persistedSessionMetaRef.current[sessionId], confirmed: sessionMetaRef.current[sessionId],
        });
        pending = prepareGoalContinuation({ target, sessionId, draft, requestId: uid(), now: Date.now(),
          model: { ...model, ...(sessionPermission !== "default" ? { permissionMode: sessionPermission as PermissionMode } : {}) }, verification: [] });
        try { window.localStorage.setItem(continuationStorageKey(target.runId), JSON.stringify(pending)); }
        catch { throw new Error("The continuation request could not be saved. Restore storage access before starting it."); }
      }
      const request = pending.request;
      const context = await window.agenc.goalContext(target.cwd);
      await trustForBypass(context.root ?? target.cwd, request.permissionMode ?? "default");
      let runId: string;
      try { ({ runId } = await window.agenc.goalStart(request)); }
      catch (failure) { throw new Error(goalContinuationError(failure)); }
      goalNoticeGenerationRef.current += 1;
      goalSessionRef.current = sessionId;
      goalCwdRef.current = target.cwd;
      setModesBySession(current => ({ ...current, [sessionId]: (current[sessionId] ?? []).filter(key => key !== "goal") }));
      changeSessionMeta(sessionId, { lastInteraction: "goal", goalRunId: runId });
      narrateGoal(sessionId, [{ kind: "user", id: `goal-continue-ask:${request.continuation.requestId}`, text: request.goal }]);
      const startedAtMs = Date.now();
      setGoalStartedAt(startedAtMs);
      setGoalStatusWarning(null);
      goalRunRef.current = { runId, status: "starting", terminal: false, goal: request.goal,
        costUnknown: "unavailable", tokens: 0, steps: [] };
      setGoalRun(goalRunRef.current);
      try {
        window.localStorage.setItem(GOAL_RUN_KEY, JSON.stringify({ runId, sessionId, cwd: target.cwd, startedAtMs }));
        window.localStorage.removeItem(continuationStorageKey(target.runId));
      } catch {
        setSessionNotice({ tone: "info", text: "The continuation is running, but its tracking state could not be saved. Keep this window open to follow it." });
      }
    } finally { goalStartPendingRef.current = false; }
  };

  const changeGoalControl = async (action: "pause" | "resume"): Promise<void> => {
    const run = goalRunRef.current;
    if (run === null || run.terminal || run.runtimeFailure !== undefined || run.controlsAvailable !== true || goalCancelledByUserRef.current === run.runId
      || goalControlPendingRef.current?.runId === run.runId) return;
    if (action === "pause" && (run.control?.state === "paused" || run.control?.state === "pause_requested")) return;
    if (action === "resume" && (run.control?.state !== "paused" || run.control.suspensionId === undefined)) return;
    const runId = run.runId;
    const token = uid();
    const narrating = goalSessionRef.current;
    goalControlPendingRef.current = { runId, token };
    setGoalControlPending(runId);
    // Reads issued before a control request cannot undo its acknowledged state.
    goalStatusGenerationRef.current += 1;
    setGoalControlRevision(value => value + 1);
    try {
      if (action === "pause" && goalPauseRequestRef.current?.runId !== runId) {
        goalPauseRequestRef.current = { runId, requestId: uid() };
      }
      // A resume may commit even when its reply is lost. The previous pause
      // key must never be reused once this checkpoint is being resumed.
      if (action === "resume") goalPauseRequestRef.current = null;
      const control = action === "pause"
        ? await window.agenc.goalPause(runId, goalPauseRequestRef.current!.requestId)
        : await window.agenc.goalResume(runId, run.control!.suspensionId!);
      if (control.runId !== runId || goalRunRef.current?.runId !== runId || goalRunRef.current.terminal) return;
      goalRunRef.current = { ...goalRunRef.current, control };
      setGoalRun(goalRunRef.current);
    } catch {
      const text = `The Goal could not ${action}. Check its latest status and try again.`;
      if (activeSessionIdRef.current === narrating) setSessionNotice({ tone: "error", text });
      else if (narrating !== null) narrateGoal(narrating, [{ kind: "assistant", id: `goal-control-error:${token}`, text }]);
    } finally {
      if (goalControlPendingRef.current?.token === token) {
        goalControlPendingRef.current = null;
        setGoalControlPending(null);
        goalStatusGenerationRef.current += 1;
        setGoalControlRevision(value => value + 1);
      }
    }
  };

  /**
   * The stop button during a goal run. The run belongs to the daemon and has
   * no turn of its own to cancel, so the daemon is asked to cancel the run;
   * the status poll reports how it ended and clears the state.
   */
  const cancelGoalRun = (): void => {
    if (goalRun === null || goalRun.terminal) return;
    goalCancelledByUserRef.current = goalRun.runId;
    const narrating = goalSessionRef.current;
    if (narrating !== null) {
      narrateGoal(narrating, [{ kind: "assistant", id: `goal-cancel:${goalRun.runId}`, text: "Cancelling the goal run." }]);
    }
    void window.agenc.goalCancel(goalRun.runId).catch((error: unknown) => {
      if (goalCancelledByUserRef.current === goalRun.runId) goalCancelledByUserRef.current = null;
      setSessionNotice({
        tone: "error",
        text: cleanTurnError(
          error instanceof Error ? error.message : String(error),
        ),
      });
    });
  };

  /** undefined means ordinary chat; false rejects without losing the draft. */
  const divertToGoal = (
    content: string,
    cwd: string,
    inSession?: string,
    chatModes?: readonly string[],
  ): boolean | undefined => {
    if (!composerModeKeys.includes("goal")) return undefined;
    const goal = stripModePrefixes(content).trim();
    if (goal.length === 0) return false;
    if (goalStartPendingRef.current || (goalRunRef.current !== null && !goalRunRef.current.terminal)) {
      setSessionNotice({
        tone: "info",
        text: "A Goal is already starting or running. Remove the Goal tag to ask in chat, or wait for it to finish before starting another.",
      });
      return false;
    }
    goalStartPendingRef.current = true;
    // Keep ownership of the admission latch through all setup and dispatch
    // awaits, including failures. A failed setup must remain retryable.
    void (async () => {
      let context = await window.agenc.goalContext(cwd);
      if (context.root === null) {
        const initialized = await window.agenc.goalInitRepo(cwd);
        if (!initialized.ok) {
          setSessionNotice({
            tone: "error",
            text: `A goal run needs a git repository and ${cwd} could not be initialized: ${initialized.error ?? "git init failed"}`,
          });
          return;
        }
        setSessionNotice({ tone: "info", text: goalInitNotice(cwd, initialized.leftOut ?? []) });
        context = await window.agenc.goalContext(cwd);
      }
      if (context.blocked) {
        setSessionNotice({
          tone: "error",
          text: `A goal run cannot use ${context.root} as its workspace: the daemon's sandbox helper lives inside it. Pick the project's own folder instead.`,
        });
        return;
      }
      await startGoalRun(
        goal,
        cwd,
        goalCheckForFolder(context.checks[0] ?? "", context.root ?? cwd, cwd),
        inSession,
        context.root,
        chatModes,
      );
    })().catch((error: unknown) => {
      setSessionNotice(goalStartErrorNotice(error));
    }).finally(() => { goalStartPendingRef.current = false; });
    return true;
  };

  /*
   * The composer takes a push only when its nonce differs from the last one it
   * took. The push is dropped once taken, so a nonce counted from the current
   * push started again at 1, and the second push into an open composer was
   * skipped: a Goal's text stayed in the box after the Goal started. One
   * counter for the app's lifetime never repeats.
   */
  const composerNonceRef = useRef(0);
  const pushToComposer = useCallback((payload: { readonly text?: string; readonly image?: string; readonly replace?: boolean }): void => {
    composerNonceRef.current += 1;
    setBrowserContext({ ...payload, nonce: composerNonceRef.current });
  }, []);

  /**
   * Empties that chat's box: the goal it held went to a run, not to the chat.
   * By the time the run starts, the person may be writing in another chat.
   */
  const clearComposer = useCallback((chat: string): void => setChatDraft(chat, ""), []);

  /** Without a chat, into the box on screen. */
  const returnPromptToComposer = useCallback((text: string, chat?: string): void => {
    if (chat !== undefined) setChatDraft(chat, text);
    else pushToComposer({ text });
  }, [pushToComposer]);
  useEffect(() => {
    return window.agenc.onBrowserContext((payload) => pushToComposer(payload));
  }, [pushToComposer]);
  /**
   * The side stack: the browser and the terminal share one column to the
   * right of the chat. Order is arrival order, so whichever opened last
   * sits at the bottom, and a lone pane takes the whole column.
   */
  const [terminalOpen, setTerminalOpen] = useState(false);
  /** The swarm tray: opened by the "N agents working" indicator, reopenable. */
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [sessionContextMode, setSessionContextMode] =
    useState<SessionContextMode>("closed");
  /** The workspace and git panel (AGENC_DESKTOP_TIMELINE=1), docked right of the chat. */
  const [gitPanelOpen, setGitPanelOpen] = useState(false);
  const [lineageOpen, setLineageOpen] = useState(false);
  /** Run the next chat started from the welcome screen in a new worktree (git panel). */
  const [worktreeNext, setWorktreeNext] = useState(false);
  const worktreeNextRef = useRef(false);
  worktreeNextRef.current = worktreeNext && timelineEnabled();
  const [sideOrder, setSideOrder] = useState<readonly SidePane[]>([]);
  const [sideWide, setSideWide] = useState(false);
  const [groupChats, setGroupChats] = useState<string[]>([]);
  /** Share of the column the top pane gets, as a percentage. */
  const [splitPct, setSplitPct] = useState(50);
  // Kept mounted while it animates out, so closing is not a jump cut.
  const [sideMounted, setSideMounted] = useState(false);
  const [sideShown, setSideShown] = useState(false);
  const stackRef = useRef<HTMLElement | null>(null);
  /** Bumped whenever the column's geometry changes, to re-glue the page. */
  const [sidePulse, setSidePulse] = useState(0);

  useEffect(() => {
    setSideOrder((current) => {
      const open = new Set<SidePane>();
      if (browserState.visible) open.add("browser");
      if (terminalOpen) open.add("terminal");
      if (agentsOpen) open.add("agents");
      const kept = current.filter((pane) => open.has(pane));
      // Fixed order for the ones we did not watch arrive (a reload knows
      // what is open, not what opened first); arrivals append, so whatever
      // the user opens last lands at the bottom.
      const added = (["browser", "terminal", "agents"] as const).filter(
        (pane) => open.has(pane) && !kept.includes(pane),
      );
      const next = [...kept, ...added];
      return next.length === current.length &&
        next.every((pane, i) => pane === current[i])
        ? current
        : next;
    });
  }, [browserState.visible, terminalOpen, agentsOpen]);

  // The composer's "N agents working" indicator opens the tray from deep
  // inside the transcript; a window event keeps that reach out of the prop
  // chain, the same shape as the terminal's own open signal.
  useEffect(() => {
    const onOpen = (): void => {
      setSessionContextMode((mode) => mode === "docked" ? "closed" : mode);
      setAgentsOpen(true);
    };
    window.addEventListener("agenc:agents-pane-open", onOpen);
    return () => window.removeEventListener("agenc:agents-pane-open", onOpen);
  }, []);

  // The agent asked for a shell: show one rather than failing the tool.
  useEffect(() => {
    return window.agenc.onTerminalOpen(() => {
      setSessionContextMode("closed");
      setTerminalOpen(true);
    });
  }, []);

  // A worktree is asked for one chat at a time: opening any chat turns the switch off.
  useEffect(() => {
    if (state.activeSessionId !== null) setWorktreeNext(false);
  }, [state.activeSessionId]);

  // The git panel shares the right-hand lane: whatever else opens there after it closes it.
  const rightLane = useRef({ browser: false, terminal: false, agents: false, docked: false });
  useEffect(() => {
    const now = { browser: browserState.visible, terminal: terminalOpen, agents: agentsOpen, docked: sessionContextMode === "docked" };
    const before = rightLane.current;
    rightLane.current = now;
    if ((now.browser && !before.browser) || (now.terminal && !before.terminal) || (now.agents && !before.agents) || (now.docked && !before.docked)) {
      setGitPanelOpen(false);
    }
  }, [browserState.visible, terminalOpen, agentsOpen, sessionContextMode]);
  // A program tab (only an outside chat opened in its CLI's own screen starts one): show it. When the
  // conversation comes back to the chat, the pane closes again if it was opened for that tab.
  const terminalOpenRef = useRef(false);
  const paneOpenedForCliRef = useRef(false);
  useEffect(() => {
    return window.agenc.onTerminalNewTab(() => {
      if (!terminalOpenRef.current) paneOpenedForCliRef.current = true;
      setSessionContextMode("closed");
      setTerminalOpen(true);
    });
  }, []);

  // A native browser pane and the context inspector both need the right-hand
  // column. Keep that space single-purpose when the browser opens elsewhere.
  useEffect(() => {
    if (browserState.visible) {
      setSessionContextMode((mode) =>
        mode === "docked" ? "closed" : mode,
      );
    }
  }, [browserState.visible]);

  const sideOpen = sideOrder.length > 0;
  useEffect(() => {
    if (sideOpen) setSideMounted(true);
  }, [sideOpen]);
  useEffect(() => {
    // Two frames, not one: the collapsed width has to be painted before the
    // class lands, or the column has nothing to transition from.
    let second = 0;
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => setSideShown(sideOpen));
    });
    return () => {
      window.cancelAnimationFrame(first);
      window.cancelAnimationFrame(second);
    };
  }, [sideOpen]);
  // A second pane arriving (or leaving) resets the split to even.
  useEffect(() => {
    if (sideOrder.length === 2) setSplitPct(50);
  }, [sideOrder.length]);
  useEffect(() => {
    setSidePulse((value) => value + 1);
  }, [sideShown, sideWide, splitPct, sideOrder]);

  /** Drag the divider; the browser's native view follows the layout. */
  const startSplitDrag = useCallback((event: ReactPointerEvent): void => {
    const stack = stackRef.current;
    if (stack === null) return;
    event.preventDefault();
    const rect = stack.getBoundingClientRect();
    const onMove = (move: PointerEvent): void => {
      const pct = ((move.clientY - rect.top) / rect.height) * 100;
      setSplitPct(Math.min(85, Math.max(15, pct)));
    };
    const onUp = (): void => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      document.body.classList.remove("row-resizing");
    };
    document.body.classList.add("row-resizing");
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }, []);
  const pendingTranscriptsRef = useRef(new Set<string>());
  const [transcriptReadRevision, setTranscriptReadRevision] = useState(0);
  const queuedHydrationsRef = useRef(new Set<string>());
  const requeueAdmissionRef = useRef<((id: string, text: string, images: readonly string[], item: Extract<TranscriptItem, { kind: "user" }>, textAttachments?: readonly string[]) => void) | null>(null);
  /** A failed effort check requeues the prompt itself; its hand-off record goes. */
  const settleQueuedPromptRef = useRef<((sessionId: string, clientMessageId: string) => void) | null>(null);
  const admissionRetriesRef = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; cancel: () => void }>());
  const authorityReadsRef = useRef(new Map<string, { cancel: () => void }>());
  const authorityReadGenerationsRef = useRef(new Map<string, number>());
  const deletedSessionIdsRef = useRef(new Set<string>());
  const authorityBudgetsRef = useRef(new Map<string, { generation: number; attempts: number; deadline: number }>());
  const [authorityFailures, setAuthorityFailures] = useState<Record<string, boolean>>({});
  const cancelAuthorityRead = useCallback((id: string) => {
    authorityReadGenerationsRef.current.set(id, (authorityReadGenerationsRef.current.get(id) ?? 0) + 1);
    authorityReadsRef.current.get(id)?.cancel();
    authorityReadsRef.current.delete(id);
    pendingTranscriptsRef.current.delete(id);
    queuedHydrationsRef.current.delete(id);
    authorityBudgetsRef.current.delete(id);
    const retryTimer = resyncRetryTimersRef.current.get(id);
    if (retryTimer !== undefined) clearTimeout(retryTimer);
    resyncRetryTimersRef.current.delete(id);
    resyncAttemptedRef.current.delete(id);
    resyncFailureCountsRef.current.delete(id);
    setAuthorityFailures(current => ({ ...current, [id]: false }));
  }, []);
  useEffect(() => () => {
    for (const retry of admissionRetriesRef.current.values()) clearTimeout(retry.timer);
    admissionRetriesRef.current.clear();
    for (const read of authorityReadsRef.current.values()) read.cancel();
    authorityReadsRef.current.clear();
  }, []);
  const hydrateSessionRef = useRef<
    ((sessionId: string, force?: boolean) => Promise<HydrationAttempt>) | null
  >(null);
  const handledConnectionGenerationRef = useRef(state.connectionGeneration);
  const submissionLatchesRef = useRef(new Set<string>());
  const resyncAttemptedRef = useRef(new Map<string, string>());
  const resyncFailureCountsRef = useRef(new Map<string, number>());
  const resyncRetryTimersRef = useRef(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  const resyncRunnerRef = useRef<
    ((sessionId: string, signature: string, retry: boolean) => void) | null
  >(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  // Dead-agent recovery: last prompt per session, loop guard, and the
  // continue handler (assigned each render once createSession exists).
  const lastPromptRef = useRef<Record<string, string>>({});
  const continuedRef = useRef(new Set<string>());
  const continuationSessionsRef = useRef(new Set<string>());
  const lastContinueAtRef = useRef(0);
  /** Continues a dead session in a fresh one; the id is the prompt its dead turn was sending. */
  const continueDeadRef = useRef<((sessionId: string, clientMessageId?: string) => void) | null>(null);
  /** Queued prompts a recovery in this window is carrying right now. */
  const recoveriesRef = useRef(new Set<string>());
  const recoverySessionRequestsRef = useRef<
    Record<string, RecoverySessionRequest>
  >({});
  const whisper = useWhisperMode();
  // Model selection starts without the rail, even with Whisper ready.
  // Revealing it is an explicit action; the stored preference still governs
  // the regular app after the user leaves the initial choice screen.
  const [welcomeRailCollapsed, setWelcomeRailCollapsed] = useState(true);
  /** What the rail is doing right now, for a toggle defined before it. */
  const railCollapsedRef = useRef(false);
  const [sidebarHidden, setSidebarHidden] = useState(
    () => window.localStorage.getItem("agenc-desktop:sidebar-hidden") === "1",
  );
  const compactSidebar = timelineEnabled();
  const [compactRail, setCompactRail] = useState(() =>
    compactSidebar && window.matchMedia("(max-width: 1179px)").matches);
  const [compactRailOpen, setCompactRailOpen] = useState(false);
  useEffect(() => {
    if (!compactSidebar) return;
    const query = window.matchMedia("(max-width: 1179px)");
    const resize = () => {
      setCompactRail(query.matches);
      setCompactRailOpen(false);
    };
    resize();
    query.addEventListener("change", resize);
    return () => query.removeEventListener("change", resize);
  }, [compactSidebar]);
  const [view, setViewValue] = useState<"main" | "plugins" | "routines" | "market" | "settings">("main");
  const setView = useCallback((next: typeof view): void => {
    if (next !== "main") cancelWhisperPreparation();
    setViewValue(next);
  }, [cancelWhisperPreparation]);
  const routineEditorRef = useRef<RoutineEditorState | null>(null);
  const preserveRoutineEditor = useCallback((editor: RoutineEditorState | null): void => { routineEditorRef.current = editor; }, []);
  const [managePlugins, setManagePlugins] = useState(false);
  /** Each press of the sidebar's Routines; an open routine form or history goes back to the list. */
  const [routinesListRequest, setRoutinesListRequest] = useState(0);
  const [sessionNavigation, setSessionNavigation] =
    useState<SessionNavigationHistory>(() =>
      createSessionNavigationHistory(),
    );
  const sessionNavigationRef = useRef(sessionNavigation);
  sessionNavigationRef.current = sessionNavigation;
  const resumeLastChat = useRef(true);
  const commitSessionNavigation = useCallback(
    (next: SessionNavigationHistory): void => {
      // Count even repeated New session selections while voice setup awaits Core.
      whisperNavigationEpochRef.current += 1;
      resumeLastChat.current = false;
      if (timelineEnabled()) {
        if (next.current) window.localStorage.setItem("agenc-desktop:last-chat", next.current);
        else window.localStorage.removeItem("agenc-desktop:last-chat");
      }
      if (next === sessionNavigationRef.current) return;
      sessionNavigationRef.current = next;
      setSessionNavigation(next);
    },
    [],
  );
  // Settings replaces the whole window, but the browser is a native view
  // layered on top: without this it keeps floating over the settings pages.
  useBrowserSuspension(view !== "main");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("general");
  // The row Settings opens on, as if the search had picked it: Market's line about paid jobs asks for its switch.
  const [settingsRow, setSettingsRow] = useState<string | undefined>(undefined);
  useEffect(() => {
    const openTakeJobs = (): void => {
      setSettingsSection("market");
      setSettingsRow("market.takeJobs");
      setView("settings");
    };
    window.addEventListener(MARKET_EARNING_SETTINGS_EVENT, openTakeJobs);
    return () => window.removeEventListener(MARKET_EARNING_SETTINGS_EVENT, openTakeJobs);
  }, []);
  useEffect(() => {
    if (view !== "settings") setSettingsRow(undefined);
  }, [view]);
  useEffect(() => {
    if (!isWhisperAvailable()) return;
    const openWhisperSettings = (): void => {
      setSettingsSection("whisper");
      setView("settings");
    };
    window.addEventListener("agenc:whisper-settings", openWhisperSettings);
    return () => window.removeEventListener("agenc:whisper-settings", openWhisperSettings);
  }, []);
  const openSessionContext = useCallback(() => {
    setSessionContextMode("floating");
  }, []);
  const closeSessionContext = useCallback(() => {
    setSessionContextMode("closed");
  }, []);
  const toggleSessionContextPinned = useCallback(() => {
    if (sessionContextMode === "docked") {
      setSessionContextMode("floating");
      return;
    }

    // The browser, terminal and agents own the same right-hand real estate.
    // Closing them synchronously keeps pinning from briefly crushing the chat
    // into a three-column layout while their exit state catches up.
    setTerminalOpen(false);
    setAgentsOpen(false);
    setSideMounted(false);
    setSideShown(false);
    setSideWide(false);
    void window.agenc.browserShow(false);
    setSessionContextMode("docked");
  }, [sessionContextMode]);
  const openSessionContextActivity = useCallback(() => {
    setSessionContextMode("closed");
    setSettingsSection("profile");
    setView("settings");
  }, []);
  const [avatarChoice, setAvatarChoice] = useState<AvatarChoice>(loadAvatarChoice);
  const [settings, setSettings] = useState<AppSettings>(loadSettings);
  const [modelChoiceRequest, setModelChoiceRequest] = useState<"chat" | "send" | "routine" | { sessionId: string } | null>(null);
  const openModelChoice = useCallback(() => setModelChoiceRequest("chat"), []);
  const [localModelsRevision, setLocalModelsRevision] = useState(0);
  const [linkPreviewsReady, setLinkPreviewsReady] = useState(false);
  useEffect(() => {
    let live = true;
    if (!settings.linkPreviews) setLinkPreviewsReady(false);
    // A bridge without the switch (an older preload, a test fixture) means
    // previews stay off rather than the app failing to start.
    const setEnabled = window.agenc.linkPreviewsEnabled as
      ((enabled: boolean) => Promise<void>) | undefined;
    if (typeof setEnabled !== "function") {
      setLinkPreviewsReady(false);
      return () => { live = false; };
    }
    void setEnabled(settings.linkPreviews)
      .then(() => { if (live) setLinkPreviewsReady(settings.linkPreviews); })
      .catch(() => { if (live) setLinkPreviewsReady(false); });
    return () => { live = false; };
  }, [settings.linkPreviews]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  // A local default model needs its runtime running, and after a reboot
  // nothing had started it. Once per launch; see localRuntimeAutostart.ts.
  useEffect(() => {
    void startLocalRuntimeForDefault(settingsRef.current.defaultProvider, window.agenc).then(result => {
      if (result === "started") setLocalModelsRevision(value => value + 1);
    });
  }, []);
  /** Cancels an async no-project selection if a newer project wins first. */
  const workspaceChoiceEpochRef = useRef(0);
  const [pendingPrompt, setPendingPrompt] = useState<string | null>(null);
  /** provider/model per session created here, for the local usage ledger. */
  const sessionMetaRef = useRef<Record<string, { provider: string; model: string }>>({});
  // Goal identity is independent of the model cache. Keep accepted/recovered
  // associations available before React commits their persistent metadata.
  const goalChatRunIdsRef = useRef(new Map<string, string>());
  const snapshotProviderRef = useRef("daemon");
  const [sessionMeta, setSessionMeta] = useState<SessionMetaMap>(() => loadSessionMeta());
  const sessionEffort = useSessionEffort(sessionMeta);
  // An outside agent's chat has no Core effort to verify (its CLI keeps its own), so a message never waits on it.
  const effortReady = (sessionId: string, generation: number): boolean =>
    isOutsideChatId(sessionId) || sessionEffort.ready(sessionId, generation);
  useEffect(() => {
    for (const session of state.snapshot?.sessions ?? []) {
      sessionEffort.restore(session.sessionId, session.reasoningEffort);
    }
  }, [state.snapshot?.sessions, sessionEffort.restore]);
  // Response detail per conversation: Core's report replaces local metadata
  // unless the user picked a level Core has not confirmed yet.
  const sessionVerbosity = useSessionVerbosity(sessionMeta);
  useEffect(() => {
    for (const session of state.snapshot?.sessions ?? []) {
      sessionVerbosity.restore(session.sessionId, session.modelVerbosity);
    }
  }, [state.snapshot?.sessions, sessionVerbosity.restore]);
  useEffect(() => {
    setSessionMeta(current => {
      let next = current;
      for (const [id, value] of sessionVerbosity.values) {
        const stored = current[id]?.modelVerbosity;
        const pending = sessionVerbosity.pending.has(id);
        const storedPending = current[id]?.modelVerbosityPending === true;
        // Absent already reads as Balanced; never add a row just to say so.
        if ((stored !== value && (value !== null || stored !== undefined)) || pending !== storedPending) {
          next = updateSessionMeta(next, id, { modelVerbosity: value, modelVerbosityPending: pending });
        }
      }
      return next;
    });
  }, [sessionVerbosity.values, sessionVerbosity.pending]);
  useEffect(() => {
    setSessionMeta(current => {
      let next = current;
      for (const [id, value] of Object.entries(sessionEffort.values)) {
        if (value !== null && current[id]?.reasoningEffort !== value) {
          next = updateSessionMeta(next, id, { reasoningEffort: value });
        }
      }
      return next;
    });
  }, [sessionEffort.values]);
  // A chat's agent named it (the session list carries the agent's own title): that replaces the title cut from the
  // first message, never a name the user gave.
  const listedSessions = state.snapshot?.sessions;
  useEffect(() => {
    if (listedSessions === undefined) return;
    setSessionMeta(current => withAgentTitles(current, listedSessions));
  }, [listedSessions]);
  const routineSessionMetaRef = useRef(sessionMeta);
  routineSessionMetaRef.current = sessionMeta;
  const expectedSessionLightMode = useCallback((sessionId: string): boolean => existingSessionLightMode(
    stateRef.current.snapshot?.sessions.find(session => session.sessionId === sessionId),
    routineSessionMetaRef.current[sessionId],
    recoverySessionRequestsRef.current[sessionId],
  ), []);
  const persistedSessionMetaRef = useRef<SessionMetaMap>(sessionMeta);
  persistedSessionMetaRef.current = sessionMeta;
  // A chat an older build titled with the whole first line of its first message gets its short title once. As the
  // list loads: outside chats (Desktop keeps their messages) and chats moved from another agent's chat (Desktop keeps
  // the earlier chats, whose messages they show first and whose title they were given). A Core chat's own first
  // message when Core's transcript is first read, since Core's list carries none and reading every old chat from Core
  // at once would hold up its normal lane.
  const oldTitlesListedRef = useRef(new Set<string>());
  useEffect(() => {
    if (listedSessions === undefined) return;
    const meta = persistedSessionMetaRef.current;
    const ids = listedSessions.map(session => session.sessionId).filter(id => (isOutsideChatId(id) || meta[id]?.continuedChat === true)
      && !oldTitlesListedRef.current.has(id) && hasOldTitle(meta[id]));
    if (ids.length === 0) return;
    for (const id of ids) oldTitlesListedRef.current.add(id);
    void oldTitleMessages(window.agenc, ids, meta)
      .then(found => setSessionMeta(current => withRetitledOldChats(current, found, stateRef.current.snapshot?.sessions ?? [], stripModePrefixes)))
      .catch(() => { /* The titles stay as they are. */ });
  }, [listedSessions]);
  const oldTitlesReadRef = useRef(new Set<string>());
  useEffect(() => {
    const found: Record<string, string> = {};
    for (const [sessionId, projection] of Object.entries(stateRef.current.sessions)) {
      if (isOutsideChatId(sessionId) || oldTitlesReadRef.current.has(sessionId) || projection.hydration.status !== "ready"
        || projection.snapshotTruncated === true || !hasOldTitle(persistedSessionMetaRef.current[sessionId])) continue;
      oldTitlesReadRef.current.add(sessionId);
      const first = projection.canonical.find(entry => entry.item.kind === "user")?.item;
      if (first?.kind === "user") found[sessionId] = first.text;
    }
    if (Object.keys(found).length > 0) {
      setSessionMeta(current => withRetitledOldChats(current, found, stateRef.current.snapshot?.sessions ?? [], stripModePrefixes));
    }
  }, [transcriptReadRevision]);

  // Each session keeps ITS model. The daemon reports model/provider per
  // session (recovered threads carry them in list metadata); seed any
  // session whose local meta lacks them, so reopening an old session
  // shows the model it actually runs instead of the global default. A
  // user's mid-session switch (already stored) is never overwritten.
  useEffect(() => {
    const seeds: Array<[string, { model?: string; provider?: string; lightMode?: boolean }]> = [];
    for (const session of state.snapshot?.sessions ?? []) {
      if (!state.mySessionIds.has(session.sessionId)
        && !hasSessionPresentation(sessionMeta[session.sessionId])) continue;
      const summary = session as {
        readonly sessionId: string;
        readonly model?: string;
        readonly provider?: string;
        readonly lightMode?: boolean;
      };
      if (summary.model === undefined && summary.provider === undefined && summary.lightMode === undefined) {
        continue;
      }
      const existing = sessionMeta[summary.sessionId];
      const patch: { model?: string; provider?: string; lightMode?: boolean } = {};
      if (typeof summary.lightMode === "boolean" && existing?.lightMode !== summary.lightMode) {
        patch.lightMode = summary.lightMode;
      }
      if (existing?.model === undefined && summary.model !== undefined) {
        patch.model = summary.model;
      }
      if (existing?.provider === undefined && summary.provider !== undefined) {
        patch.provider = summary.provider;
      }
      if (Object.keys(patch).length > 0) seeds.push([summary.sessionId, patch]);
    }
    if (seeds.length === 0) return;
    setSessionMeta((current) => {
      let next = current;
      for (const [sessionId, patch] of seeds) {
        next = updateSessionMeta(next, sessionId, patch);
      }
      return next;
    });
  }, [state.mySessionIds, state.snapshot?.sessions, sessionMeta]);

  /** Mode picked for the next session from the composer's "+" menu. */
  const nextPermissionRef = useRef<AppSettings["defaultPermissionMode"] | null>(
    null,
  );
  const [pendingPermission, setPendingPermission] = useState<
    AppSettings["defaultPermissionMode"] | null
  >(null);

  const [draftModel, setDraftModel] = useState<ResolvedDefaultSessionModel | null>(null);
  const draftSettings = draftModel && timelineEnabled() ? withDefaultSessionModel(settings, draftModel) : settings;
  const draftSettingsRef = useRef(draftSettings);
  draftSettingsRef.current = draftSettings;
  const pickDraftModel = (choice: ResolvedDefaultSessionModel): void => {
    if (timelineEnabled()) setDraftModel(choice);
    else changeSettings(withDefaultSessionModel(settingsRef.current, choice));
  };

  /** Composer modes (plan) live above the input: quick start swaps the
   *  welcome composer for the session one, and local state dies with it. */
  /*
   * Armed modes are PER SESSION: a goal tag lit in one chat must not
   * follow the user into every other. The home composer keeps its own
   * set, handed to the session it creates.
   */
  /*
   * The first message of a session must appear the instant it is sent:
   * daemon session creation takes seconds, so a pending shell shows the
   * bubble and the thinking line immediately and hands over to the real
   * session when it arrives.
   */
  const [pendingStart, setPendingStart] = useState<{
    readonly id: string;
    readonly cwd: string;
  } | null>(null);
  // The real session took over: drop the shell.
  useEffect(() => {
    if (pendingStart !== null && state.activeSessionId !== null) {
      setPendingStart(null);
    }
  }, [pendingStart, state.activeSessionId]);
  const [modesBySession, setModesBySession] = useState<
    Readonly<Record<string, readonly string[]>>
  >({});
  const [homeModes, setHomeModes] = useState<readonly string[]>([]);
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = state.activeSessionId;
  const homeModesRef = useRef<readonly string[]>([]);
  homeModesRef.current = homeModes;
  const composerModeKeys =
    state.activeSessionId !== null
      ? modesBySession[state.activeSessionId] ?? []
      : homeModes;
  const composerRuntimeModeKeys: readonly string[] =
    state.activeSessionId !== null &&
    state.sessions[state.activeSessionId]?.planModeActive === true
      ? ["plan"]
      : [];
  const setComposerModeKeys = useCallback(
    (next: readonly string[]): void => {
      setModesBySession((current) => {
        const sessionId = activeSessionIdRef.current;
        if (sessionId === null) return current;
        return { ...current, [sessionId]: next };
      });
      if (activeSessionIdRef.current === null) setHomeModes(next);
    },
    [],
  );

  const [sessionNotice, setSessionNotice] = useState<SessionNotice | null>(null);
  /** Switches picked while a turn was streaming, applied once it settles. */
  const queuedModelSwitchRef = useRef<
    Map<string, { readonly provider: string; readonly model: string }>
  >(new Map());
  /** RPCs that must settle before this session can accept another prompt. */
  const modelSwitchesInFlightRef = useRef(new Map<string, number>());
  const [modelSwitchRevision, setModelSwitchRevision] = useState(0);

  const beginModelSwitch = useCallback((sessionId: string): void => {
    const switches = modelSwitchesInFlightRef.current;
    switches.set(sessionId, (switches.get(sessionId) ?? 0) + 1);
    setModelSwitchRevision((revision) => revision + 1);
  }, []);

  const finishModelSwitch = useCallback((sessionId: string): void => {
    const switches = modelSwitchesInFlightRef.current;
    const remaining = (switches.get(sessionId) ?? 1) - 1;
    if (remaining > 0) switches.set(sessionId, remaining);
    else switches.delete(sessionId);
    // Re-run the queue drain even when the RPC failure notice was unchanged.
    setModelSwitchRevision((revision) => revision + 1);
  }, []);

  const changeSessionMeta = useCallback(
    (sessionId: string, patch: SessionMeta) => {
      if (patch.goalRunId !== undefined) goalChatRunIdsRef.current.set(sessionId, patch.goalRunId);
      setSessionMeta((current) => updateSessionMeta(current, sessionId, patch));
    },
    [],
  );

  const { changeFromMenu, notice: archiveNotice } = useArchiveUndo(sessionMeta, changeSessionMeta);

  /**
   * Switch the model of a LIVE session: the daemon stages it and the session
   * picks it up on its next turn. A history the target model cannot read is
   * refused by the daemon, so surface its reason rather than leaving the chip
   * lying about which model is answering.
   */
  const applyModelSwitch = useCallback(
    (sessionId: string, provider: string, model: string): void => {
      if (routineSessionMetaRef.current[sessionId]?.routineId) return;
      beginModelSwitch(sessionId);
      void window.agenc
        .setSessionModel({ sessionId, model, provider, expectedLightMode: expectedSessionLightMode(sessionId) })
        .then(async (result) => {
          const confirmed = confirmedSessionModelIdentity(result, { provider, model });
          if (confirmed === null) {
            setSessionNotice({ tone: "error", text: unknownModelRefusal(result.summary, provider, model, catalogLabel(model, provider) ?? modelDisplay(model)) ?? result.summary });
            return;
          }
          const previousContext = stateRef.current.liveContext[sessionId];
          const carried = previousContext === undefined ? 0 : measuredContextTokens(previousContext);
          if (result.applied) dispatch({ type: "invalidateContext", sessionId });
          sessionMetaRef.current[sessionId] = confirmed;
          changeSessionMeta(sessionId, confirmed);
          // Keep the switch barrier up until the provider-specific effort is
          // valid. Otherwise a queued turn can drain between these writes.
          sessionEffort.clamp(sessionId, confirmed.model, confirmed.provider);
          await syncSpeedForModel(confirmed.model, confirmed.provider).catch(() => {});
          /*
           * A prompt cache belongs to one model: its weights are what the
           * cached attention state was computed against. Switching throws
           * that away, so the next turn re-reads the whole conversation
           * from scratch — slower and dearer than the one before it, for
           * the same short question. Worth saying once the conversation is
           * big enough for the reprocessing to be felt.
           */
          setSessionNotice({
            tone: "info",
            text:
              !result.applied
                ? `Already using ${catalogLabel(confirmed.model, confirmed.provider) ?? modelDisplay(confirmed.model)}.`
                : carried >= CONTEXT_REPROCESS_NOTICE_TOKENS
                ? `Now answering with ${catalogLabel(confirmed.model, confirmed.provider) ?? modelDisplay(confirmed.model)}. It starts by re-reading the conversation because cached context does not carry across models. The next reply may take longer.`
                : `Now answering with ${catalogLabel(confirmed.model, confirmed.provider) ?? modelDisplay(confirmed.model)}.`,
          });
        })
        .catch((error: unknown) => {
          setSessionNotice({
            tone: "error",
            text: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => finishModelSwitch(sessionId));
    },
    [beginModelSwitch, changeSessionMeta, dispatch, expectedSessionLightMode, finishModelSwitch, syncSpeedForModel],
  );

  /**
   * One truth for the default provider/model used by NEW sessions. Picking a
   * default in Settings, Providers, or the welcome composer persists it in
   * both app settings and the daemon's config.toml. A live session keeps its
   * own provider/model; only its composer picker may call applyModelSwitch.
   */
  const defaultsAppliedRef = useRef<{ provider: string; model: string } | null>(null);
  const defaultsSaveQueue = useRef(Promise.resolve());
  const defaultsSaveEpoch = useRef(0);
  const [defaultsSaving, setDefaultsSaving] = useState(false);
  const [defaultsError, setDefaultsError] = useState<string | null>(null);
  const [defaultsRetry, setDefaultsRetry] = useState(0);
  useEffect(() => {
    const provider = settings.defaultProvider;
    const model = settings.defaultModel;
    const previous = defaultsAppliedRef.current;
    defaultsAppliedRef.current = { provider, model };
    if (provider.length === 0) return;
    /*
     * Both keys or neither. Writing the provider on its own left the old
     * provider's model underneath it, and an empty default model is the
     * ordinary case, not the rare one — so the catalog's first entry stands
     * in for "whatever this provider serves".
     */
    const pairedModel =
      model.length > 0 ? model : (modelsForProvider(provider)[0]?.model ?? "");
    if (previous?.provider === provider && previous.model === model) return;
    const epoch = ++defaultsSaveEpoch.current;
    setDefaultsSaving(true);
    setDefaultsError(null);
    // Serialize writes so a slower selection cannot overwrite the latest one.
    defaultsSaveQueue.current = defaultsSaveQueue.current.catch(() => {}).then(async () => {
      if (epoch !== defaultsSaveEpoch.current) return;
      /*
       * Trying a provider is not the same as having one. Settings wrote the
       * choice into config.toml before anything checked it, so an attempt at a
       * provider with no credential left the daemon pointed there and EVERY
       * session — including turns already running — went out on it (#184).
       * The daemon's own status is the authority, and it is read here rather
       * than from panel state so the check cannot be stale. If the status
       * cannot be read at all, the write proceeds as before: the app must not
       * become unusable because one IPC call failed.
       */
      const status = await window.agenc
        .providerStatus()
        .catch(() => undefined);
      if (!providerCanBeDefault(status, provider)) {
        defaultsAppliedRef.current = previous;
        if (epoch === defaultsSaveEpoch.current) {
          setDefaultsError(
            `${provider} has no credential on this computer, so Core still uses ${previous?.provider ?? "its previous default"}. Add a key for ${provider} in Providers, then pick it again.`,
          );
        }
        return;
      }
      if (previous === null) {
        await window.agenc.setDefaultModel(provider, pairedModel);
        return;
      }
      await window.agenc.setDefaultModel(provider, pairedModel);
      await syncSpeedForModel(pairedModel, provider);
      await window.agenc.reloadDaemon();
    }).catch(error => {
      if (epoch === defaultsSaveEpoch.current) setDefaultsError(`Defaults saved locally; Core update failed: ${cleanIpcError(error)}`);
    }).finally(() => {
      if (epoch === defaultsSaveEpoch.current) setDefaultsSaving(false);
    });
  }, [
    settings.defaultProvider,
    settings.defaultModel,
    syncSpeedForModel,
    defaultsRetry,
  ]);

  /**
   * Permission mode of a LIVE session. Plan mode is a real PermissionMode
   * in core, so entering it means switching the session, not rewriting the
   * app's saved default for every session to come.
   */
  const switchSessionPermission = useCallback(
    (sessionId: string, mode: AppSettings["defaultPermissionMode"]): void => {
      if (routineSessionMetaRef.current[sessionId]?.routineId) {
        setSessionNotice({ tone: "info", text: "Change permissions in Routines for the next run." });
        return;
      }
      // Same promise as at creation: switching to bypass mid-session trusts
      // the folder too, or the untrusted policy keeps asking regardless.
      const cwd = state.snapshot?.sessions.find(
        (session) => session.sessionId === sessionId,
      )?.cwd;
      if (!isOutsideChatId(sessionId)) void trustForBypass(cwd ?? "", mode);
      void window.agenc
        .setSessionPermissionMode({ sessionId, mode })
        .then((result) => {
          if (!result.applied) {
            setSessionNotice({ tone: "error", text: result.summary });
            return;
          }
          changeSessionMeta(sessionId, { permissionMode: mode });
          setSessionNotice({
            tone: "info",
            text:
              mode === "plan"
                ? "Plan mode: the agent can read and plan, not edit."
                : `Permission mode: ${permissionLabels[mode] ?? mode}.`,
          });
        })
        .catch((error: unknown) => {
          setSessionNotice({
            tone: "error",
            text: error instanceof Error ? error.message : String(error),
          });
        });
    },
    [changeSessionMeta, state.snapshot],
  );

  /**
   * Switching mid-stream aborts the running turn with reason
   * `provider_switched`, and the daemon then answers that turn — and every
   * later one — with the abort reason instead of text, which no restart of
   * the app can undo. So a pick made while a turn streams is queued here and
   * applied the moment the session goes idle.
   */
  const switchSessionModel = useCallback(
    (sessionId: string, provider: string, model: string): void => {
      if (routineSessionMetaRef.current[sessionId]?.routineId) {
        setSessionNotice({ tone: "info", text: "Choose the model in Routines for the next run." });
        return;
      }
      const label = catalogLabel(model, provider) ?? modelDisplay(model);
      if (
        sessionIsBusy(state, sessionId) ||
        modelSwitchesInFlightRef.current.has(sessionId)
      ) {
        queuedModelSwitchRef.current.set(sessionId, { provider, model });
        setSessionNotice({
          tone: "pending",
          text: `${label} takes over when this turn finishes.`,
        });
        return;
      }
      setSessionNotice(null);
      applyModelSwitch(sessionId, provider, model);
    },
    [applyModelSwitch, state],
  );

  useEffect(() => {
    if (queuedModelSwitchRef.current.size === 0) return;
    for (const [sessionId, target] of [...queuedModelSwitchRef.current]) {
      if (
        sessionIsBusy(state, sessionId) ||
        modelSwitchesInFlightRef.current.has(sessionId)
      ) {
        continue;
      }
      queuedModelSwitchRef.current.delete(sessionId);
      applyModelSwitch(sessionId, target.provider, target.model);
    }
  }, [applyModelSwitch, modelSwitchRevision, state]);

  useEffect(() => {
    if (sessionNotice === null || sessionNotice.tone !== "info") return;
    const timer = window.setTimeout(() => setSessionNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [sessionNotice]);

  useEffect(() => {
    if (sessionNotice?.kind !== "generic-cancellation" || sessionNotice.sessionId === undefined) return;
    const sessionId = sessionNotice.sessionId;
    const items = transcriptForSession(state, sessionId);
    setSessionNotice((current) => sessionNoticeAfterTranscript(
      current, sessionId, items, state.sessions[sessionId]?.turn));
  }, [sessionNotice, state.sessions]);

  /**
   * A switch lives in the daemon's in-memory session, so a session restored
   * after a daemon or app restart is back on the configured model while our
   * metadata still names the switched one. Re-apply it once on open, and
   * drop the claim if the daemon refuses, so the chip never lies.
   */
  const modelReappliedRef = useRef(new Set<string>());
  useEffect(() => {
    goalNoticeGenerationRef.current += 1;
    // A chat opened by picking another agent says so once it is on screen.
    const agentNotice = agentSwitchNoticeRef.current;
    agentSwitchNoticeRef.current = null;
    setSessionNotice(agentNotice !== null && agentNotice.chat === state.activeSessionId ? agentNotice.notice : null);
    const sessionId = state.activeSessionId;
    if (sessionId === null || modelReappliedRef.current.has(sessionId)) return;
    if (routineSessionMetaRef.current[sessionId]?.routineId) return;
    const listedSession = state.snapshot?.sessions.find(
      (session) => session.sessionId === sessionId,
    );
    const storedIdentity = restoredSessionModelIdentity(
      sessionMeta[sessionId],
      sessionMetaRef.current[sessionId]?.provider ??
        listedSession?.provider ??
        state.snapshot?.defaultProvider ??
        settings.defaultProvider,
    );
    if (
      storedIdentity === null ||
      isModelUnavailable(storedIdentity.model, storedIdentity.provider)
    ) {
      return;
    }
    const appliedIdentity = sessionMetaRef.current[sessionId];
    if (
      appliedIdentity?.model === storedIdentity.model &&
      appliedIdentity.provider === storedIdentity.provider
    ) {
      return;
    }
    modelReappliedRef.current.add(sessionId);
    beginModelSwitch(sessionId);
    void window.agenc
      .setSessionModel({ sessionId, ...storedIdentity, expectedLightMode: expectedSessionLightMode(sessionId) })
      .then(async (result) => {
        const confirmed = confirmedSessionModelIdentity(result, storedIdentity);
        if (confirmed !== null) {
          if (result.applied) dispatch({ type: "invalidateContext", sessionId });
          sessionMetaRef.current[sessionId] = confirmed;
          changeSessionMeta(sessionId, confirmed);
          // Restoration reads effort from Core during hydration. Speed retains
          // its existing activation behavior.
          await syncSpeedForModel(confirmed.model, confirmed.provider).catch(() => {});
        } else {
          changeSessionMeta(sessionId, {
            model: undefined,
            provider: undefined,
          });
        }
      })
      .catch(() => {
        // Offline or mid-reconnect: leave the claim, retry on next open.
        modelReappliedRef.current.delete(sessionId);
      })
      .finally(() => finishModelSwitch(sessionId));
    // Reconciles per session on open; meta changes must not re-trigger it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.activeSessionId]);

  useEffect(() => {
    applyTheme(settings);
  }, [settings]);

  // A portaled menu must never survive navigation to a different task or
  // workspace surface: its trigger belongs to the session that just left.
  useEffect(() => {
    setSessionMenuAt(null);
  }, [state.activeSessionId, view]);

  useEffect(() => {
    if (settings.appTheme !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (): void => applyTheme(settings);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [settings]);

  useEffect(() => {
    if (!timelineEnabled()) return;
    for (const permission of state.permissions) observeAskEvent({ kind: "permission-request", permission });
    for (const elicitation of state.elicitations) observeAskEvent({ kind: "elicitation-request", elicitation });
  }, [state.permissions, state.elicitations]);

  useEffect(() => {
    return window.agenc.onEvent((event) => {
      if (timelineEnabled()) {
        const request = event.kind === "permission-request" ? event.permission : event.kind === "elicitation-request" ? event.elicitation : undefined;
        const anchor = request ? [...transcriptForSession(stateRef.current, request.sessionId)].reverse().find(item => item.kind === "user")?.id : undefined;
        observeAskEvent(event, anchor);
      }
      if (event.kind === "session-effort-applied") {
        sessionEffort.acknowledge(event.sessionId, event.operationId, stateRef.current.connectionGeneration);
      } else if (event.kind === "session-observer-invalidated") {
        admissionRetriesRef.current.get(event.sessionId)?.cancel();
        cancelAuthorityRead(event.sessionId);
        sessionEffort.invalidate(event.sessionId);
      } else if ((event.kind === "turn-result" || event.kind === "turn-error") && event.operationId) {
        sessionEffort.forget(event.operationId);
      }
      // A daemon-side agent that errored cannot take input again; carry
      // the conversation into a fresh session automatically.
      if (
        event.kind === "turn-error" &&
        /no longer running|cannot accept new input/i.test(event.message)
      ) {
        continueDeadRef.current?.(event.sessionId, event.clientMessageId);
      } else if (event.kind === "turn-error" || event.kind === "turn-state" || event.kind === "turn-result") {
        // Surface unexplained errors and retire a matching cancellation once
        // recovery reports the interruption or resumes the same turn.
        setSessionNotice((current) => sessionNoticeAfterTurnEvent(current, event, { turnLines: timelineEnabled() }));
      }
      if (event.kind === "project-trusted") {
        setSessionNotice({
          tone: "info",
          text: projectTrustNotice(event.projectRoot, stateRef.current.snapshot?.homeDir),
        });
      }
      if (timelineEnabled() && event.kind === "turn-result" && event.result.stopReason === "completed") {
        const meta = persistedSessionMetaRef.current[event.sessionId];
        if (meta?.continuedChat && !meta.continuedChatStarted) changeSessionMeta(event.sessionId, { continuedChatStarted: true });
      }
      if (!settings.notifications || document.hasFocus()) return;
      if (event.kind === "turn-result") {
        new Notification("AgenC", {
          body:
            event.result.stopReason === "completed"
              ? "Turn finished"
              : `Turn ${event.result.stopReason}`,
        });
      } else if (event.kind === "permission-request") {
        new Notification("AgenC", {
          body: `Approval needed: ${event.permission.toolName === undefined ? "a tool" : toolDisplayName(event.permission.toolName)}`,
        });
      }
    });
  }, [settings.notifications, changeSessionMeta]);

  useEffect(() => {
    void window.agenc
      .setMenuShortcuts({
        newSession: settings.shortcutNewSession,
        reconnect: settings.shortcutReconnect,
        modelPicker: settings.shortcutModelPicker,
      })
      .catch(() => {});
  }, [
    settings.shortcutNewSession,
    settings.shortcutReconnect,
    settings.shortcutModelPicker,
  ]);

  // ── Global model picker: the Shortcuts accelerator opens the same
  // searchable dialog from anywhere. In a session it drives the session
  // switch handlers; on the welcome view it drives the defaults. State
  // MUST live above App's early returns (settings view) or the hook
  // order breaks the moment the view changes.
  const [globalPicker, setGlobalPicker] = useState(false);
  // A ChatGPT subscription reaches a smaller model set than a platform
  // key; offering the rest guarantees an instantly-dead turn.
  const [openaiAuthMode, setOpenaiAuthMode] = useState<
    "chatgpt" | "apiKey" | null
  >(null);
  const [openaiAuthModeKnown, setOpenaiAuthModeKnown] = useState(false);
  const [providerCredentialGeneration, setProviderCredentialGeneration] =
    useState(0);
  const [openaiCredentialGeneration, setOpenaiCredentialGeneration] =
    useState(0);
  const openAiAuthEpochRef = useRef(0);
  const gpProbeEpochRef = useRef(0);
  const refreshOpenAiAuthMode = useCallback(async (
    credentialChanged = false,
  ): Promise<void> => {
    const authEpoch = ++openAiAuthEpochRef.current;
    if (credentialChanged) {
      gpProbeEpochRef.current += 1;
      setGpLive([]);
      setGpLiveFor(null);
      setGpProbing(false);
      setOpenaiAuthModeKnown(false);
      setOpenaiCredentialGeneration((generation) => generation + 1);
    }
    try {
      const mode = await window.agenc.openaiAuthMode();
      if (authEpoch !== openAiAuthEpochRef.current) return;
      setOpenaiAuthMode(mode);
      setOpenaiAuthModeKnown(true);
    } catch {
      if (authEpoch !== openAiAuthEpochRef.current) return;
      setOpenaiAuthMode(null);
      setOpenaiAuthModeKnown(false);
    }
  }, []);
  useEffect(() => {
    void refreshOpenAiAuthMode();
  }, [refreshOpenAiAuthMode]);
  useEffect(() => {
    if (globalPicker) void refreshOpenAiAuthMode();
  }, [globalPicker, refreshOpenAiAuthMode]);
  const catalogFor = (provider: string | null): readonly CatalogModel[] =>
    provider === "openai" && !openaiAuthModeKnown
      ? []
      : modelsForProvider(provider, { chatgptOnly: openaiAuthMode === "chatgpt" });
  const modelLabelFor = (provider: string | null, model: string): string =>
    compactComposerModelLabel(provider, model);
  const [gpLive, setGpLive] = useState<readonly string[]>([]);
  const [gpLiveDetails, setGpLiveDetails] = useState<Readonly<Record<string, LocalModelDetail>>>({});
  const [gpLiveFor, setGpLiveFor] = useState<string | null>(null);
  const [gpProbing, setGpProbing] = useState(false);
  // A setting the listing depends on changed (OpenRouter's zero data
  // retention): read it again, now if the picker is open.
  useEffect(() => onLiveModelsStale((providerId) => {
    setGpLiveFor((current) => (current === providerId ? null : current));
  }), []);
  const providerCredentialChanged = useCallback((): void => {
    gpProbeEpochRef.current += 1;
    setGpLive([]);
    setGpLiveFor(null);
    setGpProbing(false);
    setProviderCredentialGeneration((generation) => generation + 1);
  }, []);
  const gpProbeFor = useCallback(async (providerId: string): Promise<void> => {
    const meta = PROVIDER_CATALOG.find((entry) => entry.id === providerId);
    const url = meta?.listModelsUrl ?? meta?.localUrl ?? null;
    if (url === null) return;
    const epoch = ++gpProbeEpochRef.current;
    setGpProbing(true);
    try {
      if (providerId === "openai") await refreshOpenAiAuthMode();
      const result = await readLiveModels(
        providerId,
        url,
        meta?.envVar,
      );
      if (result.ok && epoch === gpProbeEpochRef.current) {
        setGpLive(result.models);
        setGpLiveDetails(result.details ?? {});
        setGpLiveFor(providerId);
      }
    } catch {
      // No listing just leaves the curated rows.
    } finally {
      if (epoch === gpProbeEpochRef.current) setGpProbing(false);
    }
  }, [refreshOpenAiAuthMode]);
  // Resolve the plan-scoped OpenAI list as soon as Core reports a stored
  // credential. This prevents a stale platform-only default from reaching a
  // newly created session even when the user never opens a model picker.
  useEffect(() => {
    if (!openaiAuthModeKnown || openaiAuthMode === null) return;
    void gpProbeFor("openai");
  }, [
    gpProbeFor,
    openaiAuthMode,
    openaiAuthModeKnown,
    openaiCredentialGeneration,
  ]);
  useEffect(() => {
    if (gpLiveFor !== "openai" || gpLive.length === 0) return;
    const provider =
      settings.defaultProvider.length > 0
        ? settings.defaultProvider
        : state.snapshot?.defaultProvider;
    if (provider !== "openai") return;
    const configured =
      settings.defaultModel.length > 0
        ? settings.defaultModel
        : state.snapshot?.defaultModel;
    if (configured != null && gpLive.includes(configured)) return;
    const defaultModel = preferredAvailableModel({
      current: configured,
      preferred: modelsForProvider("openai", {
        chatgptOnly: openaiAuthMode === "chatgpt",
      }).map((model) => model.model),
      available: gpLive,
    });
    const next = { ...settings, defaultModel };
    setSettings(next);
    saveSettings(next);
  }, [
    gpLive,
    gpLiveFor,
    settings,
    state.snapshot?.defaultModel,
    state.snapshot?.defaultProvider,
  ]);
  const openGlobalModelPicker = useCallback((): void => {
    const sessionId = stateRef.current.activeSessionId;
    if (sessionId && routineSessionMetaRef.current[sessionId]?.routineId) {
      setSessionNotice({ tone: "info", text: "Choose the model in Routines for the next run." });
      return;
    }
    setView("main");
    if (timelineEnabled()) requestAnimationFrame(() => window.dispatchEvent(new Event("agenc:open-chat-picker")));
    else setGlobalPicker(true);
  }, []);
  useEffect(() => window.agenc.onMenuModelPicker(openGlobalModelPicker), [openGlobalModelPicker]);
  // Help > Open Source Notices.
  const [noticesOpen, setNoticesOpen] = useState(false);
  const closeNotices = useCallback(() => setNoticesOpen(false), []);
  useEffect(() => {
    if (typeof window.agenc.onMenuOpenNotices !== "function") return undefined;
    return window.agenc.onMenuOpenNotices(() => setNoticesOpen(true));
  }, []);
  // Update notifications land in Settings > General; nothing downloads or restarts from here.
  useEffect(() => {
    if (typeof window.agenc.onOpenSettings !== "function") return undefined;
    return window.agenc.onOpenSettings(section => { setSettingsSection(section === "market" ? "market" : "general"); setView("settings"); });
  }, []);
  // Belt and braces: the same accelerator handled in the renderer, for
  // platforms where the hidden application menu swallows nothing. When
  // the native menu fires first it consumes the keystroke, so the two
  // never double-open.
  useEffect(() => {
    const accel =
      settings.shortcutModelPicker.length > 0
        ? settings.shortcutModelPicker
        : DEFAULT_SHORTCUT_MODEL_PICKER;
    const onKey = (event: KeyboardEvent): void => {
      if (!matchesShortcut(accel, event, window.agenc.platform)) return;
      if (event.defaultPrevented) return;
      event.preventDefault();
      openGlobalModelPicker();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [settings.shortcutModelPicker, openGlobalModelPicker]);


  useEffect(() => {
    prefetchSettingsData();
  }, []);

  // The provider panel needs the CLI's usable flags and the keystore's
  // stored keys as REACT state — settingsCache fills in silently and a
  // computation done during render would keep seeing its empty snapshot.
  const [providerTruth, setProviderTruth] = useState<{
    readonly status: readonly ProviderStatusEntry[];
    readonly storedKeys: readonly string[];
  } | null>(null);
  /** Providers whose zero-data-retention default was already applied this run. */
  const zdrDefaultedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    let alive = true;
    const refresh = async (): Promise<void> => {
      try {
        const [status, storedKeys] = await Promise.all([
          window.agenc.providerStatus(),
          window.agenc.providerKeys(),
        ]);
        if (alive) setProviderTruth({ status, storedKeys });
        // A provider that is already connected (an environment key, a key
        // saved before this build) gets zero data retention on by default
        // where its API takes it per request; an explicit choice stays.
        for (const entry of status) {
          if (!entry.usable || zeroDataRetentionConfigKey(entry.provider) === null) continue;
          if (zdrDefaultedRef.current.has(entry.provider)) continue;
          zdrDefaultedRef.current.add(entry.provider);
          void ensureZeroDataRetentionDefault(entry.provider, window.agenc).catch(() => null);
        }
      } catch {
        // Browser preview has no CLI; the panel just shows fewer rows lit.
      }
    };
    // A one-shot snapshot went stale the moment a key was saved in
    // Settings: the model browser kept greying providers as "no key"
    // until the next app launch. Screen transitions — leaving Settings
    // above all — are when keys change, so each one re-reads the truth.
    void refresh();
    return () => {
      alive = false;
    };
  }, [view, providerCredentialGeneration]);

  // Page downloads belong next to the work: keep the pane pointed at the
  // active session's folder.
  useEffect(() => {
    const cwd = state.snapshot?.sessions.find(
      (session) => session.sessionId === state.activeSessionId,
    )?.cwd;
    if (cwd !== undefined) void window.agenc.browserWorkspace(cwd).catch(() => {});
  }, [state.activeSessionId, state.snapshot]);

  // The browser pane pushes its state (agent navigations included).
  useEffect(() => {
    void window.agenc.browserState().then(setBrowserState).catch(() => {});
    return window.agenc.onBrowserState(setBrowserState);
  }, []);

  /**
   * The model choices are a one-time greeting. `justOnboarded` says setup
   * finished in this launch; the stored key makes sure a relaunch, a crash or
   * a second window does not offer them again once the user has acted.
   */
  const [modelChoiceTaken, setModelChoiceTaken] = useState(
    () => {
      try {
        return window.localStorage.getItem(MODEL_CHOICE_KEY) === "1";
      } catch {
        return false;
      }
    },
  );
  const [modelChoiceBusy, setModelChoiceBusy] = useState<WelcomeCardId | null>(null);
  const [offerModelChoice] = useState(() => {
    try {
      return justOnboarded || window.localStorage.getItem(MODEL_CHOICE_KEY) === "pending";
    } catch {
      return justOnboarded;
    }
  });
  useEffect(() => {
    if (!offerModelChoice || modelChoiceTaken) return;
    try {
      // A scan failure or a relaunch is not a completed model choice.
      window.localStorage.setItem(MODEL_CHOICE_KEY, "pending");
    } catch { /* The current window can still retry without storage. */ }
  }, [offerModelChoice, modelChoiceTaken]);
  const settleModelChoice = useCallback((): void => {
    setModelChoiceTaken(true);
    try {
      window.localStorage.setItem(MODEL_CHOICE_KEY, "1");
    } catch {
      // A blocked store only costs the user a second showing.
    }
  }, []);

  const changeSettings = useCallback((next: AppSettings) => {
    if (next.linkPreviews !== settingsRef.current.linkPreviews) setLinkPreviewsReady(false);
    settingsRef.current = next;
    setSettings(next);
    return saveSettings(next);
  }, []);

  const changeAvatar = useCallback((choice: AvatarChoice) => {
    setAvatarChoice(choice);
    saveAvatarChoice(choice);
  }, []);

  const snapshot = state.snapshot;
  snapshotProviderRef.current = snapshot?.defaultProvider ?? "";
  const activeSession =
    snapshot?.sessions.find(
      (session) => session.sessionId === state.activeSessionId,
    ) ?? null;
  const title = windowTitle(view, activeSession, sessionMeta, compactSidebar);
  useLayoutEffect(() => {
    document.title = title;
  }, [title]);

  const outsideImages = useOutsideImages(activeSession);
  const autoModelChoice = timelineEnabled() && offerModelChoice && !modelChoiceTaken &&
    view === "main" && activeSession === null;
  const choiceOpen = autoModelChoice || modelChoiceRequest !== null;
  const choosingSessionModel = modelChoiceRequest !== null && typeof modelChoiceRequest === "object";
  const nativeDraft = snapshot === null ? null : resolveDefaultSessionModel(draftSettings, snapshot);
  const localModelScope = choiceOpen ? "choice" : view === "routines" ? "routines"
    : LOCAL_MODEL_PROVIDERS.find(provider => provider.id === nativeDraft?.provider)?.id ?? "";
  const localModelInventory = useLocalModelInventory(localModelScope, localModelsRevision);
  const outsideAgents = useOutsideAgents((choiceOpen && modelChoiceRequest !== "routine" && !choosingSessionModel) || settings.defaultAgent !== "agenc");
  const welcomeAgent = draftModel === null ? settings.defaultAgent : "agenc";
  const coreDraftUsable = nativeDraft !== null && usableCoreModel(
    nativeDraft, providerTruth?.status ?? settingsCache.providers ?? undefined, localModelInventory,
    draftSettings.defaultProvider.length > 0,
  );
  const welcomeModelUsable = welcomeAgent === "agenc" ? coreDraftUsable : codingAgentUsable(welcomeAgent, outsideAgents);
  const closeModelChoice = useCallback(() => {
    settleModelChoice();
    setModelChoiceRequest(null);
  }, [settleModelChoice]);
  const pickChosenModel = (agent: ChatAgent, provider?: string, model?: string): void => {
    if (modelChoiceRequest !== null && typeof modelChoiceRequest === "object") {
      if (provider !== undefined && model !== undefined) switchSessionModel(modelChoiceRequest.sessionId, provider, model);
      closeModelChoice();
      return;
    }
    const current = settingsRef.current;
    changeSettings({
      ...current, defaultAgent: modelChoiceRequest === "routine" ? current.defaultAgent : agent,
      ...(provider !== undefined && model !== undefined ? { defaultProvider: provider, defaultModel: model } : {}),
    });
    setDraftModel(null);
    setCreateError(null);
    closeModelChoice();
  };
  const daemonOffline = snapshot?.status === "disconnected";
  terminalOpenRef.current = terminalOpen;
  // An agent's login opened from the Agent list (both switches on): a line over the composer offers Back to chat.
  // Only a listener: the main process sends this only with both switches on, and nothing is asked here.
  const agentSignIn = useAgentSignIn(timelineEnabled());
  const signInHarness = agentSignIn.signingIn[0];
  const agentSignInLine = signInHarness !== undefined ? <AgentSignInLine harness={signInHarness} /> : null;
  // An outside chat came back from its CLI's own screen, or that login ended: close the pane opened for it.
  const outsideCliOpen = snapshot?.sessions.some(session => session.outsideChat?.openInCli === true) === true || signInHarness !== undefined;
  useEffect(() => {
    if (outsideCliOpen || !paneOpenedForCliRef.current) return;
    paneOpenedForCliRef.current = false;
    setTerminalOpen(false);
  }, [outsideCliOpen]);
  // Installing an update stops Core on purpose: the window says what the
  // install is doing, never "offline" with a Reconnect that the app refuses.
  const updateInstalling = updateInstallingNotice(appUpdate.state);
  const offlineComposerMessage = daemonOffline && updateInstalling !== null ? { disabledMessage: updateInstalling } : {};

  // Keep the last usable creation contract even if a dead legacy agent is
  // removed from the daemon's next session list before recovery runs.
  useEffect(() => {
    for (const session of snapshot?.sessions ?? []) {
      recoverySessionRequestsRef.current[session.sessionId] =
        recoverySessionRequest(
          session,
          sessionMeta[session.sessionId],
          sessionMetaRef.current[session.sessionId],
          {
            cwd: settings.defaultCwd,
            model: settings.defaultModel,
            provider: settings.defaultProvider,
            permissionMode: settings.defaultPermissionMode,
          },
          recoverySessionRequestsRef.current[session.sessionId],
          sessionVerbosity.toSend(session.sessionId),
        );
    }
  }, [snapshot?.sessions, sessionMeta, settings]);

  useEffect(() => {
    if (activeSession === null || view !== "main") {
      setSessionContextMode("closed");
    }
  }, [activeSession, view]);

  // The sidebar search and global picker share provider discovery.
  const searchModels = timelineEnabled() && !activeSession?.outsideAgent
    && !sessionMeta[activeSession?.sessionId ?? ""]?.routineId;
  const modelSearchOpen = searchOpen && searchModels;
  const gpActiveProviderId = modelSearchOpen && snapshot
    ? resolveActiveSessionModel({
        stored: activeSession ? sessionMeta[activeSession.sessionId] : undefined,
        created: activeSession ? sessionMetaRef.current[activeSession.sessionId] : undefined,
        session: activeSession, defaults: resolveDefaultSessionModel(draftSettings, snapshot),
      }).provider
    : (activeSession ? sessionMeta[activeSession.sessionId]?.provider : undefined)
      ?? (settings.defaultProvider || snapshot?.defaultProvider || undefined);
  useEffect(() => {
    if (!globalPicker && !modelSearchOpen) return;
    if (gpActiveProviderId === undefined) return;
    if (gpLiveFor === gpActiveProviderId) return;
    setGpLive([]);
    void gpProbeFor(gpActiveProviderId);
  }, [globalPicker, modelSearchOpen, gpActiveProviderId, gpLiveFor, gpProbeFor]);

  /**
   * Open a session instantly. The bridge establishes a dedicated observer
   * before taking its transcript snapshot, but this renderer never waits for
   * that setup before showing the conversation. Live events are buffered and
   * rebased over the snapshot. A failed open offers a manual retry.
   */
  const hydrateSession = useCallback(
    async (
      sessionId: string,
      force = false,
    ): Promise<HydrationAttempt> => {
      if (deletedSessionIdsRef.current.has(sessionId)
        || routineSessionMetaRef.current[sessionId]?.deleted) return "skipped";
      const generation = stateRef.current.connectionGeneration;
      let budget = authorityBudgetsRef.current.get(sessionId);
      if (budget && budget.generation !== generation) {
        cancelAuthorityRead(sessionId);
        budget = undefined;
      }
      const projection = stateRef.current.sessions[sessionId];
      if (
        !force &&
        (projection?.hydration.status === "ready" ||
          projection?.hydration.status === "loading")
      ) {
        return "skipped";
      }
      if (pendingTranscriptsRef.current.has(sessionId)) {
        if (force || projection?.hydration.status === "unloaded") {
          queuedHydrationsRef.current.add(sessionId);
        }
        return "deferred";
      }
      if (budget && (budget.attempts >= 3 || Date.now() >= budget.deadline)) {
        setAuthorityFailures(current => current[sessionId] ? current : { ...current, [sessionId]: true });
        return "skipped";
      }
      if (!budget) {
        budget = { generation, attempts: 0, deadline: Date.now() + 30_000 };
        authorityBudgetsRef.current.set(sessionId, budget);
      }
      const readGeneration = (authorityReadGenerationsRef.current.get(sessionId) ?? 0) + 1;
      authorityReadGenerationsRef.current.set(sessionId, readGeneration);
      budget.attempts += 1;
      pendingTranscriptsRef.current.add(sessionId);
      let cancel!: () => void;
      let timer!: ReturnType<typeof setTimeout>;
      const interrupted = new Promise<never>((_, reject) => {
        cancel = () => { clearTimeout(timer); reject(new Error("Authority read superseded")); };
        timer = setTimeout(() => reject(new Error("Effort verification timed out")), Math.max(0, budget.deadline - Date.now()));
      });
      const read = { cancel };
      authorityReadsRef.current.set(sessionId, read);
      const isCurrent = (): boolean => authorityReadsRef.current.get(sessionId) === read
        && readGeneration === authorityReadGenerationsRef.current.get(sessionId)
        && !deletedSessionIdsRef.current.has(sessionId)
        && !routineSessionMetaRef.current[sessionId]?.deleted
        && generation === stateRef.current.connectionGeneration;
      const requestId = uid();
      const connectionGeneration = stateRef.current.connectionGeneration;
      const effortRevision = sessionEffort.revision(sessionId);
      const effortHydrationToken = sessionEffort.beginHydration(sessionId);
      dispatch({ type: "hydrateStarted", sessionId, requestId });
      let transcriptShown = false;
      try {
        const routineMeta = routineSessionMetaRef.current[sessionId];
        if (routineMeta?.routineId && routineMeta.routineRunId) {
          await Promise.race([window.agenc.routineOpenSession({ id: routineMeta.routineId, runId: routineMeta.routineRunId, sessionId }), interrupted]);
        }
        if (!isCurrent()) return "skipped";
        // Transcript setup attaches the canonical runtime settings first. A
        // compatibility usage snapshot must not race that attachment.
        const transcript = await Promise.race([window.agenc.transcript(sessionId, expectedSessionLightMode(sessionId)), interrupted]);
        if (!isCurrent()) return "skipped";
        // The observer and runtime authority are attached. Show this snapshot
        // now; context accounting can be expensive for a long conversation.
        // sessionEffort remains unready until usage settles, so queued prompts
        // still wait for the same authority read as before.
        dispatch({ type: "hydrateSucceeded", sessionId, requestId, snapshot: transcript });
        // Timeline: a reopened turn's steps and to-dos (does nothing with the switch off).
        noteTranscriptSnapshot(transcript);
        // Timeline: the answered asks kept with the chat's turns (none are kept with the switch off).
        if (timelineEnabled()) restoreAnsweredAsks((transcript.keptTurnWork ?? []).flatMap(work => work.asks ?? []));
        transcriptShown = true;
        // A chat Core could not reopen has no session to read usage from.
        const usage = transcript.notContinuable === true ? null : await Promise.race([window.agenc.usage(sessionId), interrupted]);
        if (!isCurrent()) return "skipped";
        authorityBudgetsRef.current.delete(sessionId);
        setAuthorityFailures(current => ({ ...current, [sessionId]: false }));
        if (connectionGeneration === stateRef.current.connectionGeneration
          && sessionEffort.isCurrentHydration(sessionId, effortHydrationToken)) {
          sessionEffort.restore(sessionId, usage?.reasoningEffort, effortRevision);
          // A completed older-Core response without effort is still a read.
          sessionEffort.complete(sessionId, connectionGeneration);
        }
        if (usage !== null) {
          dispatch({ type: "usage", sessionId, usage, connectionGeneration });
        }
        // Reviews read while the daemon was away, or before the chat opened,
        // said nothing; read them again now that the chat is open.
        window.dispatchEvent(new CustomEvent(EFFECT_REVIEWS_CHANGED, { detail: { sessionId } }));
        return "succeeded";
      } catch (error) {
        if (!isCurrent()) return "skipped";
        if (budget.attempts >= 3 || Date.now() >= budget.deadline) {
          setAuthorityFailures(current => ({ ...current, [sessionId]: true }));
        }
        // Preserve the visible snapshot and the existing retry notice if
        // the follow-up authority read fails. No second projection is needed.
        if (transcriptShown) dispatch({ type: "hydrateStarted", sessionId, requestId });
        // The chat look: Core closed this chat for good and said why. Its own
        // sentence shows, with no Try again, and the chat takes no message.
        const closed = timelineEnabled() && !transcriptShown ? chatClosedSentence(error) : undefined;
        dispatch({
          type: "hydrateFailed",
          sessionId,
          requestId,
          message: closed ?? describeChatOpenFailure(error),
          ...(closed !== undefined ? { closed: true as const } : {}),
        });
        return "failed";
      } finally {
        clearTimeout(timer);
        if (authorityReadsRef.current.get(sessionId) === read) {
          authorityReadsRef.current.delete(sessionId);
          pendingTranscriptsRef.current.delete(sessionId);
          // Usage can settle without changing the already hydrated projection.
          setTranscriptReadRevision(revision => revision + 1);
          if (
            queuedHydrationsRef.current.delete(sessionId) &&
            stateRef.current.snapshot?.status === "connected"
          ) {
            queueMicrotask(() => {
              if (readGeneration !== authorityReadGenerationsRef.current.get(sessionId)
                || generation !== stateRef.current.connectionGeneration
                || deletedSessionIdsRef.current.has(sessionId)) return;
              void hydrateSessionRef.current?.(sessionId, true);
            });
          }
        }
      }
    },
    [dispatch, expectedSessionLightMode, cancelAuthorityRead],
  );
  hydrateSessionRef.current = hydrateSession;

  /** Core's session.compact for a Core chat (the chat look). */
  const compactChat = useCallback(
    (sessionId: string): Promise<CompactSessionResult> =>
      window.agenc.compactSession(sessionId).catch((): CompactSessionResult =>
        ({ ok: false, code: "FAILED", message: "Could not compact the chat." })),
    [],
  );

  /** The composer's "/" compact: the chat's notice says it runs, then how it went. */
  const compactChatFromCommand = useCallback(
    async (sessionId: string): Promise<void> => {
      setSessionNotice(compactingNotice(sessionId));
      setSessionNotice(compactNotice(sessionId, await compactChat(sessionId)));
    },
    [compactChat],
  );

  const resolveToolCall = useCallback(
    async (
      sessionId: string,
      command: ResolveToolCallCommand,
    ): Promise<boolean> => {
      // The answer can arrive after the user moved to another session; the
      // notice belongs to this one and shows only there.
      setSessionNotice({
        tone: "pending",
        text: `Reviewing evidence for ${command.toolCallId}…`,
        sessionId,
      });
      try {
        const response = await window.agenc.resolveToolCall({
          sessionId,
          ...command,
        });
        if (!response.ok) {
          setSessionNotice({ tone: "error", text: response.message, sessionId });
          return false;
        }
        if (response.resolved.length === 0) {
          setSessionNotice({
            tone: "error",
            text: `Core found no unresolved tool call named ${command.toolCallId}.`,
            sessionId,
          });
          return false;
        }
        const remaining =
          response.remaining === 0
            ? "The session can continue."
            : `${response.remaining} uncertain tool effect${response.remaining === 1 ? " remains" : "s remain"}.`;
        setSessionNotice({
          tone: "info",
          text: `Resolved ${command.toolCallId} as ${command.disposition}. ${remaining}`,
          sessionId,
        });
        // Refresh the durable transcript after Core clears the effect gate;
        // this never blocks the command's successful acknowledgement.
        void hydrateSession(sessionId, true);
        return true;
      } catch {
        setSessionNotice({
          tone: "error",
          text: "Core could not resolve that tool call.",
          sessionId,
        });
        return false;
      } finally {
        // A typed /resolve settles reviews too; the review card reads Core again.
        window.dispatchEvent(new CustomEvent(EFFECT_REVIEWS_CHANGED, { detail: { sessionId } }));
      }
    },
    [hydrateSession],
  );

  const clearResyncRetry = useCallback(
    (sessionId: string, clearFailures: boolean): void => {
      const timer = resyncRetryTimersRef.current.get(sessionId);
      if (timer !== undefined) clearTimeout(timer);
      resyncRetryTimersRef.current.delete(sessionId);
      if (clearFailures) resyncFailureCountsRef.current.delete(sessionId);
    },
    [],
  );

  const scheduleResyncRetry = useCallback(
    (sessionId: string): void => {
      if (
        stateRef.current.snapshot?.status !== "connected" ||
        resyncRetryTimersRef.current.has(sessionId)
      ) return;
      const failureCount =
        (resyncFailureCountsRef.current.get(sessionId) ?? 0) + 1;
      resyncFailureCountsRef.current.set(sessionId, failureCount);
      const timer = setTimeout(() => {
        resyncRetryTimersRef.current.delete(sessionId);
        if (stateRef.current.snapshot?.status !== "connected") return;
        const projection = stateRef.current.sessions[sessionId];
        if (projection === undefined) return;
        const signature = projectionResyncSignature(projection);
        if (signature === null) return;
        resyncRunnerRef.current?.(sessionId, signature, true);
      }, resyncRetryDelay(failureCount));
      resyncRetryTimersRef.current.set(sessionId, timer);
    },
    [],
  );

  const runResync = useCallback(
    (sessionId: string, signature: string, retry: boolean): void => {
      if (pendingTranscriptsRef.current.has(sessionId)) return;
      const previous = resyncAttemptedRef.current.get(sessionId);
      if (!retry && previous === signature) return;
      if (!retry && previous !== signature) {
        clearResyncRetry(sessionId, true);
      } else {
        clearResyncRetry(sessionId, false);
      }
      resyncAttemptedRef.current.set(sessionId, signature);
      void hydrateSession(sessionId, true).then((outcome) => {
        if (outcome === "succeeded") {
          clearResyncRetry(sessionId, true);
        } else if (outcome === "failed") {
          scheduleResyncRetry(sessionId);
        }
      });
    },
    [clearResyncRetry, hydrateSession, scheduleResyncRetry],
  );
  resyncRunnerRef.current = runResync;

  useEffect(() => {
    return () => {
      for (const timer of resyncRetryTimersRef.current.values()) {
        clearTimeout(timer);
      }
      resyncRetryTimersRef.current.clear();
      resyncAttemptedRef.current.clear();
      resyncFailureCountsRef.current.clear();
    };
  }, []);

  const activateSession = useCallback(
    (session: SessionInfo) => {
      changeSessionMeta(session.sessionId, {
        lastOpenedAt: new Date().toISOString(),
      });
      dispatch({ type: "activate", sessionId: session.sessionId });
      // A deliberate reopen gets a fresh budget, without interrupting an
      // in-flight read or reloading a chat that already opened successfully.
      if (!pendingTranscriptsRef.current.has(session.sessionId)
        && stateRef.current.sessions[session.sessionId]?.hydration.status !== "ready") {
        cancelAuthorityRead(session.sessionId);
      }
      void hydrateSession(session.sessionId);
    },
    [changeSessionMeta, dispatch, hydrateSession, cancelAuthorityRead],
  );

  const retryChatOpen = useCallback((sessionId: string): void => {
    if (stateRef.current.activeSessionId !== sessionId
      || deletedSessionIdsRef.current.has(sessionId)
      || routineSessionMetaRef.current[sessionId]?.deleted) return;
    const session = stateRef.current.snapshot?.sessions.find(value => value.sessionId === sessionId);
    if (session !== undefined) activateSession(session);
  }, [activateSession]);

  const visitSession = useCallback(
    (session: SessionInfo): void => {
      commitSessionNavigation(
        visitSessionNavigation(
          sessionNavigationRef.current,
          session.sessionId,
        ),
      );
      activateSession(session);
    },
    [activateSession, commitSessionNavigation],
  );

  const replaceNavigationDestination = useCallback(
    (sessionId: string | null): void => {
      commitSessionNavigation(
        replaceSessionNavigation(sessionNavigationRef.current, sessionId),
      );
    },
    [commitSessionNavigation],
  );

  const openRoutineSession = useCallback(async (routine: Pick<Routine, "id" | "name">, run: Pick<RoutineRun, "id" | "sessionId">): Promise<void> => {
    if (!run.sessionId) throw Error("This run has not started a session yet.");
    const session = await window.agenc.routineOpenSession({ id: routine.id, runId: run.id, sessionId: run.sessionId });
    const fresh = await window.agenc.getState();
    dispatch({ type: "state", snapshot: fresh });
    // Core already chose this run's model. Opening history must not mutate it.
    modelReappliedRef.current.add(session.sessionId);
    const routineMeta: SessionMeta = {
      ...(!sessionMeta[session.sessionId] ? { title: routine.name, projectless: false } : {}),
      routineId: routine.id, routineRunId: run.id,
      ...(session.permissionMode ? { permissionMode: session.permissionMode } : {}),
      ...(session.provider ? { provider: session.provider } : {}),
      ...(session.model ? { model: session.model } : {}),
    };
    routineSessionMetaRef.current = { ...routineSessionMetaRef.current, [session.sessionId]: { ...sessionMeta[session.sessionId], ...routineMeta } };
    changeSessionMeta(session.sessionId, routineMeta);
    setView("main");
    visitSession(session);
  }, [dispatch, sessionMeta, changeSessionMeta, visitSession]);
  useRoutineNotifications(settings.notifications, openRoutineSession);

  useEffect(() => {
    if (
      state.connectionGeneration === handledConnectionGenerationRef.current ||
      state.snapshot?.status !== "connected"
    ) return;
    for (const timer of resyncRetryTimersRef.current.values()) {
      clearTimeout(timer);
    }
    resyncRetryTimersRef.current.clear();
    resyncAttemptedRef.current.clear();
    resyncFailureCountsRef.current.clear();
    for (const retry of admissionRetriesRef.current.values()) retry.cancel();
    for (const id of authorityReadsRef.current.keys()) cancelAuthorityRead(id);
    authorityBudgetsRef.current.clear();
    setAuthorityFailures({});
    handledConnectionGenerationRef.current = state.connectionGeneration;
    // A new connection generation is a new daemon lifetime or a new socket to
    // the same one; either way the loaded transcript's turn state is stale.
    // Re-fetch the active session even when it is ready: the snapshot's live
    // turn (one the daemon continued after its restart) reaches the view, and
    // the bridge re-installs the session's event observer on the way.
    if (state.activeSessionId !== null) {
      void hydrateSession(state.activeSessionId, true);
    }
  }, [
    state.activeSessionId,
    state.connectionGeneration,
    state.snapshot?.status,
    hydrateSession,
  ]);

  useEffect(() => {
    if (state.snapshot?.status === "connected") return;
    for (const timer of resyncRetryTimersRef.current.values()) {
      clearTimeout(timer);
    }
    resyncRetryTimersRef.current.clear();
  }, [state.snapshot?.status]);

  // The chat look: what a compaction took out of Core's transcript is kept by
  // the main process too, so the chat shows it again when it is opened later.
  // Rows read back from that store are not written again.
  const keptEarlierRef = useRef(new Map<string, EarlierRows | undefined>());
  useEffect(() => {
    if (!timelineEnabled()) return;
    for (const [sessionId, projection] of Object.entries(state.sessions)) {
      const earlier = projection.earlier;
      if (keptEarlierRef.current.get(sessionId) === earlier) continue;
      const known = keptEarlierRef.current.has(sessionId);
      keptEarlierRef.current.set(sessionId, earlier);
      if (earlier?.stored === true || (earlier === undefined && !known)) continue;
      void window.agenc.keepEarlierTurns(sessionId, earlier === undefined ? null
        : { epoch: earlier.epoch, items: earlier.items, ...(earlier.hideRestated ? {} : { hideRestated: false }) })
        .catch(() => {});
    }
  }, [state.sessions]);

  // A durable gap or identity conflict is never papered over locally.
  // Reload one authoritative snapshot, while keeping the optimistic outbox.
  useEffect(() => {
    for (const [sessionId, projection] of Object.entries(state.sessions)) {
      const reason = projection.needsResync;
      if (reason === undefined) {
        if (
          projection.hydration.status === "ready" &&
          !pendingTranscriptsRef.current.has(sessionId)
        ) {
          resyncAttemptedRef.current.delete(sessionId);
          clearResyncRetry(sessionId, true);
        }
        continue;
      }
      // A reset can arrive while an older snapshot request is already in
      // flight. Let that request settle before recording an attempt; if its
      // snapshot is stale, the reducer retains the boundary and this effect
      // launches the one required follow-up refresh.
      if (pendingTranscriptsRef.current.has(sessionId)) continue;
      const signature = projectionResyncSignature(projection);
      if (signature !== null) runResync(sessionId, signature, false);
    }
  }, [state.sessions, transcriptReadRevision, clearResyncRetry, runResync]);

  const agentTransferSource = useRef<string | null>(null);
  const sendPrompt = useCallback(
    (
      sessionId: string,
      content: string,
      retryItem?: Extract<TranscriptItem, { kind: "user" }>,
      imageAttachments: readonly string[] = [],
      /** A queued prompt fixes its ids before it leaves the queue. */
      queued?: { readonly clientMessageId: string; readonly operationId: string },
      textAttachments: readonly string[] = [],
    ): boolean => {
      if (
        agentTransferSource.current === sessionId ||
        submissionLatchesRef.current.has(sessionId) ||
        sessionIsBusy(stateRef.current, sessionId) ||
        modelSwitchesInFlightRef.current.has(sessionId) ||
        !effortReady(sessionId, stateRef.current.connectionGeneration)
      ) {
        return false;
      }
      const selectedModel =
        sessionMetaRef.current[sessionId]?.model ??
        persistedSessionMetaRef.current[sessionId]?.model ??
        stateRef.current.snapshot?.sessions.find(
          (session) => session.sessionId === sessionId,
        )?.model;
      const selectedProvider =
        sessionMetaRef.current[sessionId]?.provider ??
        persistedSessionMetaRef.current[sessionId]?.provider ??
        stateRef.current.snapshot?.sessions.find(
          (session) => session.sessionId === sessionId,
        )?.provider ??
        null;
      const outsidePictures = sessionId.startsWith("oa-") && timelineEnabled();
      const delivery = outsidePictures ? { content, imageAttachments } : nativeImageDelivery(
        content,
        imageAttachments,
        nativeImageCapability(
          selectedModel === undefined
            ? null
            : catalogVision(selectedModel, selectedProvider),
          modelSwitchesInFlightRef.current.has(sessionId),
        ),
        selectedProvider,
      );
      const safeImageAttachments = delivery.imageAttachments;
      const deliveryContent = delivery.content;
      // Capture this session's association before asynchronous admission or
      // navigation. Main fetches the evidence; renderer narration is not input.
      const associatedGoalRunId = goalChatRunId(
        persistedSessionMetaRef.current[sessionId],
        rememberedGoalItems(sessionId),
        goalChatRunIdsRef.current.get(sessionId),
      );
      submissionLatchesRef.current.add(sessionId);
      const operationId = queued?.operationId ?? uid();
      const clientMessageId = retryItem?.clientMessageId ?? queued?.clientMessageId ?? uid();
      const itemId = retryItem?.id ?? `user-${clientMessageId}`;
      dispatch({
        type: "promptSubmitted",
        sessionId,
        operationId,
        clientMessageId,
        itemId,
        content: deliveryContent,
        ...(outsidePictures && safeImageAttachments.length ? { imageAttachments: safeImageAttachments } : {}),
        ...(textAttachments.length ? { textAttachments } : {}),
        submittedAt: Date.now(),
        ...(retryItem !== undefined ? { retryItemId: retryItem.id } : {}),
      });
      lastPromptRef.current[sessionId] = deliveryContent;
      // The first prompt names the session with a short title, until the agent names it or the user renames it.
      // The mode's instruction is not what the user called this, and a message with no words (a picture alone)
      // names nothing.
      const firstTitle = titleFromPrompt(stripModePrefixes(deliveryContent));
      setSessionMeta((current) =>
        updateSessionMeta(current, sessionId, {
          lastInteraction: "chat",
          ...(current[sessionId]?.title === undefined && firstTitle.length > 0 ? { title: firstTitle, titleSource: "prompt" as const } : {}),
        }),
      );
      // A busy rejection retries quietly: the daemon can be mid-init right
      // after session creation, or hold a turn this instance never saw
      // (started before an app restart). The daemon dedupes by
      // clientMessageId, so re-sending the same submission is safe.
      const busyRetryDelaysMs = [2000, 3000, 5000, 8000, 13000, 21000, 30000];
      let busyRetries = 0;
      const admissionGeneration = stateRef.current.connectionGeneration;
      const failAuthority = (): void => {
        const retry = admissionRetriesRef.current.get(sessionId);
        if (retry) clearTimeout(retry.timer);
        admissionRetriesRef.current.delete(sessionId);
        dispatch({ type: "promptFailed", sessionId, operationId,
          message: "Effort could not be verified. Your message was not sent. Retry when verification succeeds.", failedAt: Date.now() });
        submissionLatchesRef.current.delete(sessionId);
        sessionEffort.forget(operationId);
        settleQueuedPromptRef.current?.(sessionId, clientMessageId);
        requeueAdmissionRef.current?.(sessionId, deliveryContent, safeImageAttachments, {
          kind: "user", id: itemId, text: deliveryContent, clientMessageId, operationId, delivery: "failed",
        }, textAttachments);
      };
      const attempt = (): void => {
        admissionRetriesRef.current.delete(sessionId);
        // A busy admission retry can cross a reconnect or observer reset.
        // Return it to the bounded authority queue with its original identity.
        if (admissionGeneration !== stateRef.current.connectionGeneration
          || !effortReady(sessionId, stateRef.current.connectionGeneration)) {
          failAuthority();
          return;
        }
        const selectedEffort = sessionEffort.resolve(sessionId, selectedModel ?? null, selectedProvider ?? "");
        // Only a pick Core has not confirmed travels, and only to a Core that
        // accepts it. Main applies it just before message.send.
        const selectedVerbosity = outsidePictures ? sessionVerbosity.shown(sessionId) : stateRef.current.snapshot?.responseDetailAvailable === true
          ? sessionVerbosity.toSend(sessionId) : undefined;
        sessionEffort.submitted(sessionId, operationId, stateRef.current.connectionGeneration);
        void window.agenc
          .prompt({
            sessionId,
            expectedLightMode: expectedSessionLightMode(sessionId),
            content: deliveryContent,
            ...(timelineEnabled() && persistedSessionMetaRef.current[sessionId]?.continuedChat
              && !persistedSessionMetaRef.current[sessionId]?.continuedChatStarted ? { includePreviousChat: true } : {}),
            ...(associatedGoalRunId !== undefined ? { goalRunId: associatedGoalRunId } : {}),
            ...(selectedEffort !== null
              ? { reasoningEffort: selectedEffort } : {}),
            ...(selectedVerbosity !== undefined
              ? { modelVerbosity: selectedVerbosity } : {}),
            operationId,
            clientMessageId,
            ...(outsidePictures && textAttachments.length ? { textAttachments } : {}),
            ...(safeImageAttachments.length > 0
              ? { imageAttachments: safeImageAttachments }
              : {}),
          })
          .then((admission) => {
            if (
              !admission.accepted &&
              admission.code === "TURN_IN_PROGRESS" &&
              busyRetries < busyRetryDelaysMs.length &&
              stateRef.current.sessions[sessionId] !== undefined
            ) {
              const delay = busyRetryDelaysMs[busyRetries] ?? 30000;
              busyRetries += 1;
              // Invalidation may have arrived while admission was in flight.
              if (admissionGeneration !== stateRef.current.connectionGeneration
                || !effortReady(sessionId, stateRef.current.connectionGeneration)) {
                failAuthority();
                return;
              }
              admissionRetriesRef.current.set(sessionId, { timer: setTimeout(attempt, delay), cancel: failAuthority });
              return;
            }
            dispatch({
              type: "promptAdmission",
              sessionId,
              admission,
              receivedAt: Date.now(),
            });
            if (!admission.accepted) {
              submissionLatchesRef.current.delete(sessionId);
              sessionEffort.forget(operationId);
            }
          })
          .catch((error: unknown) => {
            dispatch({
              type: "promptFailed",
              sessionId,
              operationId,
              message: error instanceof Error ? error.message : String(error),
              failedAt: Date.now(),
            });
            submissionLatchesRef.current.delete(sessionId);
            sessionEffort.forget(operationId);
          });
      };
      attempt();
      return true;
    },
    [dispatch, expectedSessionLightMode],
  );

  /**
   * Prompts typed while a turn was still running, per session. They go out
   * in order as each turn ends, so a busy session takes the message instead
   * of refusing it. The ref holds the latest queue and every change is saved
   * as it is made, so a reload finds what the last change left.
   */
  const [queueState, setQueueState] = useState<QueuedPromptState>(() => loadQueuedPrompts());
  const queueStateRef = useRef(queueState);
  /** Sessions whose queue a failed write left to live in memory only. */
  const queueMemoryOnlyRef = useRef(new Set<string>());
  /** The same sessions, so their queue can say it will not survive a reload. */
  const [unsavedQueues, setUnsavedQueues] = useState<ReadonlySet<string>>(() => new Set());
  const updateQueueState = useCallback(
    (change: (current: QueuedPromptState) => QueuedPromptState): void => {
      const previous = queueStateRef.current;
      const next = change(previous);
      if (next === previous) return;
      queueStateRef.current = next;
      // Saved now, not after the render: a hand-off saved later could go
      // out before a reload and again after it.
      const unsaved = queueMemoryOnlyRef.current.size;
      saveQueuedPrompts(previous, next, queueMemoryOnlyRef.current);
      if (queueMemoryOnlyRef.current.size !== unsaved) {
        setUnsavedQueues(new Set(queueMemoryOnlyRef.current));
      }
      setQueueState(next);
    },
    [],
  );
  const queued = queueState.queued;
  const setQueued = useCallback(
    (change: (current: QueuedPromptState["queued"]) => QueuedPromptState["queued"]): void =>
      updateQueueState((current) => withQueued(current, change(current.queued))),
    [updateQueueState],
  );
  settleQueuedPromptRef.current = (sessionId, clientMessageId) =>
    updateQueueState((current) => settleQueuedPrompt(current, sessionId, clientMessageId));
  /** Sessions where the row menu turned queueing off; sends are refused. */
  const [queueOff, setQueueOff] = useState<Record<string, boolean>>({});
  // quickStart is declared further down; the side-chat action reaches it
  // through a ref rather than reordering the whole callback chain.
  const quickStartRef = useRef<
    ((content: string, imageAttachments?: readonly string[]) => Promise<unknown>) | null
  >(null);

  const disableQueueing = useCallback((sessionId: string): void => {
    setQueueOff((current) => ({ ...current, [sessionId]: true }));
  }, []);

  const enqueue = useCallback((
    sessionId: string,
    text: string,
    imageAttachments: readonly string[] = [],
    retryItem?: Extract<TranscriptItem, { kind: "user" }>,
    textAttachments: readonly string[] = [],
  ): void => {
    setQueued((current) => {
      const existing = current[sessionId] ?? [];
      if (
        retryItem !== undefined &&
        existing.some((item) => item.retryItem?.id === retryItem.id)
      ) {
        return current;
      }
      return {
        ...current,
        [sessionId]: [
          ...existing,
          {
            id: uid(),
            text,
            ...(imageAttachments.length > 0 ? { imageAttachments } : {}),
            ...(textAttachments.length ? { textAttachments } : {}),
            ...(retryItem !== undefined ? { retryItem } : {}),
          },
        ],
      };
    });
  }, [setQueued]);

  const removeQueued = useCallback((sessionId: string, id: string): void => {
    setQueued((current) => ({
      ...current,
      [sessionId]: (current[sessionId] ?? []).filter((item) => item.id !== id),
    }));
  }, [setQueued]);

  const reorderQueued = useCallback(
    (sessionId: string, id: string, toIndex: number): void => {
      setQueued((current) => {
        const list = current[sessionId] ?? [];
        const from = list.findIndex((item) => item.id === id);
        if (from === -1 || from === toIndex) return current;
        const next = [...list];
        const [moved] = next.splice(from, 1);
        if (moved === undefined) return current;
        next.splice(Math.max(0, Math.min(next.length, toIndex)), 0, moved);
        return { ...current, [sessionId]: next };
      });
    },
    [setQueued],
  );

  const editQueued = useCallback(
    (sessionId: string, id: string, text: string): void => {
      setQueued((current) => ({
        ...current,
        [sessionId]: (current[sessionId] ?? []).map((item) =>
          item.id === id ? editQueuedMessage(item, text) : item,
        ),
      }));
    },
    [setQueued],
  );

  const stopTurn = useCallback(async (sessionId: string): Promise<boolean> => {
    const operationId = stateRef.current.sessions[sessionId]?.turn.operationId;
    if (operationId === undefined) return false;
    dispatch({ type: "stopRequested", sessionId, operationId });
    const result = await window.agenc.cancelTurn({ sessionId, operationId }).catch(() => null);
    if (result?.accepted) return true;
    dispatch({ type: "stopRejected", sessionId, operationId });
    return false;
  }, []);

  /**
   * The Stop button: end the turn and hold what is queued behind it, and a
   * queued prompt still on its way to Core, which then comes back. The user
   * asked for the work to stop, not for the next prompt to start. Steer
   * stops through stopTurn alone, because it wants its prompt sent next.
   */
  const stopAndHoldQueue = useCallback((sessionId: string) => {
    updateQueueState((current) => pauseQueuedPrompts(current, sessionId, "stop"));
    return stopTurn(sessionId);
  }, [stopTurn, updateQueueState]);

  const resumeQueue = useCallback((sessionId: string): void => {
    updateQueueState((current) => resumeQueuedPrompts(current, sessionId));
  }, [updateQueueState]);

  /**
   * The prompt Steer moved to the head of each session's queue. When the
   * turn it stops is a queued prompt Core never took, that prompt comes back
   * behind the steered one, not ahead of it.
   */
  const steeredRef = useRef(new Map<string, string>());

  /** What the composer calls: send it now, or line it up if the turn is busy. */
  const submitOrQueue = useCallback(
    (
      sessionId: string,
      content: string,
      imageAttachments: readonly string[] = [],
      retryItem?: Extract<TranscriptItem, { kind: "user" }>,
      queueAdmission?: QueuedPromptAdmissionObserver,
      textAttachments: readonly string[] = [],
    ): boolean => {
      // A routine owns its session only while its run is in flight. This used
      // to refuse outright, which was invisible while the session had no
      // composer; now that it has one, refusing every message left a box that
      // accepted text, enabled its send button and silently dropped the lot.
      if (
        routineSessionMetaRef.current[sessionId]?.routineId &&
        sessionIsBusy(stateRef.current, sessionId)
      ) {
        return false;
      }
      const waiting =
        submissionLatchesRef.current.has(sessionId) ||
        sessionIsBusy(stateRef.current, sessionId) ||
        modelSwitchesInFlightRef.current.has(sessionId) ||
        (queueStateRef.current.queued[sessionId]?.length ?? 0) > 0 ||
        // A queued prompt on its way to Core goes first, or comes back first.
        queueStateRef.current.sending[sessionId] !== undefined ||
        !effortReady(sessionId, stateRef.current.connectionGeneration);
      if (waiting) {
        if (queueOff[sessionId] === true) return false;
        enqueue(sessionId, content, imageAttachments, retryItem, textAttachments);
        // Sending again is the go-ahead for a queue that Stop held.
        resumeQueue(sessionId);
        queueAdmission?.onQueued();
        return true;
      }
      return sendPrompt(sessionId, content, retryItem, imageAttachments, undefined, textAttachments);
    },
    [enqueue, queueOff, resumeQueue, sendPrompt],
  );

  requeueAdmissionRef.current = enqueue;

  /** Take one out of the queue and start its own session with it. */
  const openQueuedInSideChat = useCallback(
    (sessionId: string, id: string): void => {
      const item = (queued[sessionId] ?? []).find((entry) => entry.id === id);
      if (item === undefined) return;
      removeQueued(sessionId, id);
      void quickStartRef.current?.(item.text, item.imageAttachments);
    },
    [queued, removeQueued],
  );

  /**
   * Move one to the front and stop the turn; the drain below sends it. In a
   * queue that Stop held, this is the go-ahead: the rest follow in order.
   */
  const sendQueuedNow = useCallback(
    (sessionId: string, id: string): void => {
      setQueued((current) => {
        const list = current[sessionId] ?? [];
        const item = list.find((entry) => entry.id === id);
        if (item === undefined) return current;
        return {
          ...current,
          [sessionId]: [item, ...list.filter((entry) => entry.id !== id)],
        };
      });
      steeredRef.current.set(sessionId, id);
      resumeQueue(sessionId);
      stopTurn(sessionId);
    },
    [resumeQueue, setQueued, stopTurn],
  );

  // A queued message may target an inactive session after reconnect, and a
  // prompt handed to Core needs its session's transcript to settle.
  useEffect(() => {
    if (state.snapshot?.status !== "connected") return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const waiting = new Set([
      ...Object.keys(queueState.queued).filter((id) => (queueState.queued[id]?.length ?? 0) > 0),
      ...Object.keys(queueState.sending).filter((id) => queueState.sending[id]?.carried !== true),
    ]);
    for (const id of waiting) {
      if (authorityFailures[id] || effortReady(id, state.connectionGeneration)
        || pendingTranscriptsRef.current.has(id)) continue;
      if (state.sessions[id]?.hydration.status === "failed") {
        timers.push(setTimeout(() => { void hydrateSession(id, true); }, 1000));
      } else {
        void hydrateSession(id, true);
      }
    }
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, [queueState, authorityFailures, state.sessions, state.connectionGeneration, state.snapshot?.status, sessionEffort.hydrationRevision, hydrateSession]);

  // Drain: whenever a session goes idle, its next queued prompt goes out.
  useEffect(() => {
    const busy = (sessionId: string): boolean =>
      sessionIsBusy(state, sessionId) || !effortReady(sessionId, state.connectionGeneration);
    // A prompt handed to Core stays recorded until Core is seen to have it;
    // Desktop accepting it only reserved a turn. If its turn ends first, it
    // comes back to the queue held, so a failure cannot repeat on its own.
    // With no turn of its own in sight, as after a reload, it goes out again
    // under the same id once its session could take it. It comes back held
    // instead when its conversation cannot be read, or when the transcript
    // carries no message ids: a 1.0 or 1.1 daemon cannot say it never got
    // the prompt, and would not deduplicate a resend.
    for (const [sessionId, sent] of Object.entries(queueStateRef.current.sending)) {
      if (sent.carried === true) continue;
      const projection = state.sessions[sessionId];
      const outcome = resolveHandOff(projection, sent);
      if (outcome === "delivered") {
        updateQueueState((current) => settleQueuedPrompt(current, sessionId, sent.clientMessageId));
      } else if (outcome === "stopped" || outcome === "failed") {
        const retryItem = retryItemFor(projection, sent.clientMessageId);
        const steered = outcome === "stopped" &&
          steeredRef.current.get(sessionId) === queueStateRef.current.queued[sessionId]?.[0]?.id;
        updateQueueState((current) => returnQueuedPrompt(current, sessionId, sent.clientMessageId, {
          ...(steered ? { behindHead: true } : { hold: outcome === "failed" ? "failed" : "stop" }),
          ...(retryItem !== undefined ? { retryItem } : {}),
        }));
      } else if (outcome === "unknown" && authorityFailures[sessionId] === true) {
        updateQueueState((current) =>
          returnQueuedPrompt(current, sessionId, sent.clientMessageId, { hold: "unverified" }),
        );
      } else if (outcome === "unknown" && projection?.hydration.status === "ready" && !busy(sessionId)) {
        updateQueueState((current) => returnQueuedPrompt(current, sessionId, sent.clientMessageId,
          transcriptConfirmsMessages(projection) ? {} : { hold: "unverified" }));
      }
    }
    // A prompt that came back is dropped if Core turns out to have had it.
    for (const [sessionId, items] of Object.entries(queueStateRef.current.queued)) {
      const projection = state.sessions[sessionId];
      if (projection === undefined || !items.some((item) => item.clientMessageId !== undefined)) continue;
      updateQueueState((current) => dropDeliveredPrompts(current, sessionId, projection));
    }
    const queue = queueStateRef.current;
    const next = nextQueuedPrompt(
      queue.queued,
      submissionLatchesRef.current,
      busy,
      heldQueuedSessions(queue, modelSwitchesInFlightRef.current),
    );
    if (next === null) return;
    const sentAs = {
      clientMessageId: next.prompt.retryItem?.clientMessageId ?? next.prompt.clientMessageId ?? uid(),
      operationId: uid(),
    };
    steeredRef.current.delete(next.sessionId);
    // Written before the send, under the ids it goes out with. Whenever the
    // window reloads, the prompt is either still queued and unsent, or
    // recorded as sent under an id Core can match.
    updateQueueState((current) =>
      handOffQueuedPrompt(current, next.sessionId, next.prompt.id, sentAs),
    );
    if (!sendPrompt(next.sessionId, next.prompt.text, next.prompt.retryItem, next.prompt.imageAttachments, sentAs, next.prompt.textAttachments)) {
      // Nothing went out: the queue goes back exactly as it was.
      updateQueueState(() => queue);
    }
  }, [authorityFailures, modelSwitchRevision, queueState, state, sendPrompt, sessionEffort.hydrationRevision, updateQueueState]);

  /** The next new chat's lineage edge (a fork, or a move to AgenC from another agent's chat). Timeline switch only. */
  const lineageFromRef = useRef<{ readonly parent: string; readonly relation: "fork" | "transfer" } | null>(null);
  // Opening another chat drops a move to AgenC that never became a chat.
  useEffect(() => {
    if (state.activeSessionId !== null) lineageFromRef.current = null;
  }, [state.activeSessionId]);
  const agentSwitchNoticeRef = useRef<{ readonly chat: string | null; readonly notice: SessionNotice } | null>(null);
  const finishTransfer = useCallback(async (source: string, target: string, label: string) => {
    try {
      await window.agenc.continueChat(source, target);
      if (stateRef.current.activeSessionId !== source) throw new Error("The selected chat changed.");
    } catch (error) {
      changeSessionMeta(target, { archived: true });
      throw error;
    }
    setSessionMeta(current => {
      const { title, titleSource, group, pinned, sourceProjectCwd, modelVerbosity, projectless } = current[source] ?? {};
      return updateSessionMeta(updateSessionMeta(current, source, { archived: true }), target, {
        continuedChat: true, lineage: { parent: source, relation: "transfer" },
        ...(modelVerbosity !== undefined ? { modelVerbosity } : {}), ...(projectless ? { projectless } : {}),
        // A rename stays the person's in the moved chat; an automatic title may still give way to the new agent's.
        ...(title ? { title, ...(titleSource !== undefined ? { titleSource } : {}) } : {}),
        ...(group ? { group } : {}), ...(pinned ? { pinned } : {}),
        ...(sourceProjectCwd ? { sourceProjectCwd } : {}),
      });
    });
    moveChatDraft(source, target);
    agentSwitchNoticeRef.current = { chat: target, notice: { sessionId: target, tone: "info", text: `Continuing with ${label}.` } };
  }, [changeSessionMeta]);
  const createSession = useCallback(
    async (
      request: RecoverySessionRequest & { readonly origin: "settings-default" | "continuation" | "fork" },
      promptAfter?: string,
      promptAfterImageAttachments: readonly string[] = [],
      resolvedDefaultModel?: ResolvedDefaultSessionModel,
      guard?: SessionCreationGuard,
      continueGitSessionId?: string,
      transferFrom?: string,
      /** Why no session was made, for a caller that says it on its own line. */
      onFailure?: (reason: unknown) => void,
    ): Promise<string | null> => {
      // Taken at once: a create that stops early leaves no edge for the next new chat.
      const lineage = request.origin !== "continuation" && timelineEnabled() ? lineageFromRef.current : null;
      if (request.origin !== "continuation") lineageFromRef.current = null;
      if (guard && !guard.current()) return null;
      // Where the person was when they asked. Core answers a second or two
      // later; if they opened another chat (or New session) meanwhile, their
      // own navigation wins and the new chat waits in the sidebar.
      const viewAtStart = { sessionId: stateRef.current.activeSessionId, epoch: whisperNavigationEpochRef.current };
      const initialEffort = effortRef.current;
      const continuedGoalRunId = continueGitSessionId === undefined ? undefined : goalChatRunId(
        persistedSessionMetaRef.current[continueGitSessionId],
        rememberedGoalItems(continueGitSessionId),
        goalChatRunIdsRef.current.get(continueGitSessionId),
      );
      // Capture once before any asynchronous setup. Recovery and forks supply
      // their original profile; only a new conversation reads today's default.
      request = { ...request, lightMode: request.lightMode ?? settingsRef.current.defaultLightMode };
      setCreating(true);
      setCreateError(null);
      try {
        // A folder can vanish between sessions (renamed, deleted, an
        // unmounted drive). The daemon answers that with a raw RPC error
        // and no way forward, so catch it here where the folder can
        // still be changed.
        const directoryExists = await window.agenc.directoryExists(request.cwd);
        if (guard && !guard.current()) return null;
        if (!directoryExists) {
          const missing = `The folder ${request.cwd} no longer exists. Pick another folder to start in.`;
          setCreateError(missing);
          onFailure?.(new PlainWords(missing));
          return null;
        }
        // Native creation resolves its actual Git worktree before applying
        // explicitly selected bypass trust. Never trust the unused source too.
        // Remote keeps its existing host-controlled workspace path.
        if (window.agenc.platform === "browser") await trustForBypass(request.cwd, request.permissionMode);
        if (guard && !guard.current()) return null;
        // The name in Settings > Profile goes with the new chat's first message.
        const personName = cleanPersonName(settingsRef.current.personName);
        const session = await window.agenc.createSession({
          cwd: request.cwd,
          ...(personName.length > 0 ? { personName } : {}),
          ...(continueGitSessionId ? { continueGitSessionId } : {}),
          // A new worktree takes its name from the first message.
          ...(!continueGitSessionId && request.origin === "settings-default" && request.projectless !== true && timelineEnabled()
            ? { worktree: { hint: promptAfter?.slice(0, 4000) ?? "", ...(worktreeNextRef.current ? {} : { ifConfigured: true as const }) } } : {}),
          ...(request.model.length > 0 ? { model: request.model } : {}),
          ...(request.provider.length > 0 ? { provider: request.provider } : {}),
          permissionMode: request.permissionMode,
          lightMode: request.lightMode,
          origin: request.origin,
        });
        if (transferFrom) await finishTransfer(transferFrom, session.sessionId, "AgenC");
        const lightMode = session.lightMode ?? request.lightMode;
        const createdWith = createdSessionModelMetadata(
          {
            defaultProvider: request.provider,
            defaultModel: request.model,
          },
          snapshotProviderRef.current,
          resolvedDefaultModel,
        );
        recoverySessionRequestsRef.current[session.sessionId] = { ...request, lightMode, cwd: session.cwd ?? request.cwd };
        sessionMetaRef.current[session.sessionId] = createdWith;
        if (continuedGoalRunId !== undefined) goalChatRunIdsRef.current.set(session.sessionId, continuedGoalRunId);
        sessionEffort.pick(session.sessionId, resolvedEffort(createdWith.model, await initialEffort, createdWith.provider));
        sessionEffort.complete(session.sessionId, stateRef.current.connectionGeneration);
        // A new session inherits (Balanced); only a chosen level is carried.
        if (request.modelVerbosity !== undefined && request.modelVerbosity !== null) {
          sessionVerbosity.pick(session.sessionId, request.modelVerbosity);
        }
        // Persisted too: the chip must offer THIS session's model family
        // after a reload, not the family of whatever default is current.
        setSessionMeta(current => updateSessionMeta(current, session.sessionId, {
          ...(lineage !== null ? { lineage } : {}),
          permissionMode: request.permissionMode,
          lightMode,
          provider: createdWith.provider,
          ...(continuedGoalRunId !== undefined ? { goalRunId: continuedGoalRunId } : {}),
          projectless: request.projectless === true,
          sourceProjectCwd: (continueGitSessionId ? current[continueGitSessionId]?.sourceProjectCwd : undefined) ?? request.cwd,
          ...(createdWith.model !== "default"
            ? { model: createdWith.model }
            : {}),
        }));
        // An already-dispatched create may finish after cancellation. Keep the
        // returned session discoverable, but never steal selection or start a mic.
        dispatch({ type: "registerMySession", sessionId: session.sessionId });
        if (continueGitSessionId !== undefined) moveChatDraft(continueGitSessionId, session.sessionId);
        if (guard && !guard.current()) return null;
        const activateCreatedSession = (): void => {
          if (!guard) {
            nextPermissionRef.current = null;
            setPendingPermission(null);
            setDraftModel(null);
          }
          const hydrationId = uid();
          dispatch({
            type: "hydrateStarted",
            sessionId: session.sessionId,
            requestId: hydrationId,
          });
          dispatch({
            type: "hydrateSucceeded",
            sessionId: session.sessionId,
            requestId: hydrationId,
            snapshot: {
              schemaVersion: 2,
              sessionId: session.sessionId,
              entries: [],
            },
          });
          const nextNavigation =
            sessionNavigationRef.current.current === null
              ? replaceSessionNavigation(
                  sessionNavigationRef.current,
                  session.sessionId,
                  { clearFuture: true },
                )
              : visitSessionNavigation(
                  sessionNavigationRef.current,
                  session.sessionId,
                );
          if (personStayed(viewAtStart, { sessionId: stateRef.current.activeSessionId, epoch: whisperNavigationEpochRef.current })) {
            commitSessionNavigation(nextNavigation);
            dispatch({ type: "activate", sessionId: session.sessionId });
          }
          // Every new session files under its workspace: a project section
          // named after the folder appears above Other and collects them.
          const projectName = sidebarWorkspaceLabel(request.cwd).name;
          if (request.projectless !== true && projectName.length > 0) {
            setSessionMeta((current) =>
              updateSessionMeta(current, session.sessionId, {
                group: (continueGitSessionId ? current[continueGitSessionId]?.group : undefined)
                  ?? sidebarWorkspaceLabel(current[session.sessionId]?.sourceProjectCwd ?? request.cwd).name,
              }),
            );
          }
          dispatch({ type: "dialog", open: false });
          if (!guard && !continueGitSessionId) setSettings((current) => {
            const next: AppSettings = {
              ...(timelineEnabled() ? current : withDefaultSessionModel(current, request)),
              defaultCwd: request.cwd,
              defaultProjectMode:
                request.projectless === true ? "none" : "project",
            };
            saveSettings(next);
            return next;
          });
          if (promptAfter !== undefined && promptAfter.length > 0) {
            sendPrompt(
              session.sessionId,
              promptAfter,
              undefined,
              promptAfterImageAttachments,
            );
          }
        };
        // Voice startup waits for the authoritative row and a settled welcome
        // draft before changing views. Creation alone cannot start capture.
        if (guard) guard.deferActivation(session.sessionId, activateCreatedSession);
        else activateCreatedSession();
        return session.sessionId;
      } catch (error) {
        // The chat look: Core's refusal in the agent menu's words, with Settings' Add key for a missing key.
        if (!guard || guard.current()) setCreateError((timelineEnabled()
          ? newChatFailure(error, () => { setSettingsSection("providers"); setView("settings"); }) : null)
          ?? (error instanceof Error ? error.message : String(error)));
        onFailure?.(error);
        return null;
      } finally {
        setCreating(false);
      }
    },
    [commitSessionNavigation, dispatch, sendPrompt, finishTransfer, setView],
  );

  const [localModelChat, setLocalModelChat] = useState<{
    readonly id: string;
    readonly items: readonly TranscriptItem[];
  } | null>(null);
  const cancelLocalModelSetupRef = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelLocalModelSetupRef.current?.(), []);

  /**
   * New session = a fresh welcome view. A typed first message or an explicit
   * Whisper activation creates the daemon session; opening welcome alone does not.
   */
  const startNewSession = useCallback(() => {
    cancelLocalModelSetupRef.current?.();
    setLocalModelChat(null);
    if (timelineEnabled()) {
      setDraftModel(null);
      nextPermissionRef.current = null;
      setPendingPermission(null);
    }
    cancelWhisperPreparation();
    commitSessionNavigation(
      visitSessionNavigation(sessionNavigationRef.current, null),
    );
    dispatch({ type: "activate", sessionId: null });
    window.setTimeout(() => {
      document
        .querySelector<HTMLTextAreaElement>(".composer textarea")
        ?.focus();
    }, 60);
  }, [cancelWhisperPreparation, commitSessionNavigation, dispatch]);

  /**
   * A chat with one of the person's own agents. `cwd` null: no project, so the main process makes the chat a private
   * empty folder of its own; `privateFolder`: `cwd` is such a folder already (a chat moving to another agent).
   */
  const createAgentChat = useCallback(async (agent: Exclude<ChatAgent, "agenc">, cwd: string | null, options?: {
    readonly hint?: string; readonly permissionMode?: PermissionMode; readonly lineage?: { readonly parent: string; readonly relation: "transfer" };
    readonly privateFolder?: boolean;
  }) => {
    const current = stateRef.current.snapshot?.sessions.find(row => row.sessionId === stateRef.current.activeSessionId);
    // An agent with permission choices starts on the chosen one; the host starts it on Ask where it has no such setting.
    const mode = timelineEnabled() && outsidePermissionChoices(agent) !== null
      ? options?.permissionMode ?? current?.permissionMode ?? nextPermissionRef.current ?? settingsRef.current.defaultPermissionMode : undefined;
    const created = await window.agenc.createOutsideChat(agent, cwd, cwd === null ? undefined : options?.hint, mode);
    if (!created.ok) throw new Error(created.message);
    const session = created.session;
    if (timelineEnabled() && options?.lineage) await finishTransfer(options.lineage.parent, session.sessionId, agentLabel(agent));
    dispatch({ type: "registerMySession", sessionId: session.sessionId });
    // A private folder is no project: the chat is filed with the chats that have none, never under the folder's name.
    const project = cwd === null || options?.privateFolder === true || session.privateFolder === true ? null : cwd;
    const projectName = project === null ? "" : sidebarWorkspaceLabel(project).name;
    setSessionMeta(current => updateSessionMeta(current, session.sessionId, {
      ...(project === null ? { projectless: true } : { sourceProjectCwd: project }),
      ...(projectName.length > 0 ? { group: projectName } : {}),
      ...(options?.lineage !== undefined && timelineEnabled() ? { lineage: options.lineage } : {}),
    }));
    const hydrationId = uid();
    dispatch({ type: "hydrateStarted", sessionId: session.sessionId, requestId: hydrationId });
    dispatch({ type: "hydrateSucceeded", sessionId: session.sessionId, requestId: hydrationId,
      snapshot: { schemaVersion: 2, sessionId: session.sessionId, entries: [] } });
    return session;
  }, [dispatch, finishTransfer]);
  /**
   * Why a chat could not continue in AgenC, on the agent menu's line: Core's
   * refusal in plain words, with Settings' way to add a missing key.
   */
  const continueRefusal = useCallback((reason: unknown): AgentPickFailure =>
    continueInAgencFailure(reason, () => { setSettingsSection("providers"); setView("settings"); }), []);
  /**
   * Makes `agent` the agent of the chat on screen (or of the next chat, on the welcome view). `cwd` "": no project,
   * so one of the person's own agents gets a private folder of its own (AgenC's own no-project chats are as before).
   */
  const pickChatAgent = useCallback(async (agent: ChatAgent, cwd: string): Promise<string | AgentPickFailure | null> => {
    const currentId = stateRef.current.activeSessionId;
    const current = currentId === null ? undefined
      : stateRef.current.snapshot?.sessions.find(session => session.sessionId === currentId);
    // A chat in a private folder keeps it when it moves to another agent, still filed as a chat with no project.
    const privateFolder = current?.privateFolder === true && current.cwd === cwd;
    const folder = cwd.length > 0 ? cwd : null;
    const currentAgent: ChatAgent = current?.outsideAgent ?? "agenc";
    if (agent === currentAgent && currentId !== null) return null;
    const projection = currentId === null ? undefined : stateRef.current.sessions[currentId];
    const hadMessages = projection !== undefined && (projection.canonical.length > 0 || projection.overlay.length > 0);
    const label = agent === "agenc" ? "AgenC" : agentLabel(agent);
    const previous = currentAgent === "agenc" ? "AgenC" : agentLabel(currentAgent);
    const moving = currentId !== null && timelineEnabled();
    if (moving) {
      if (sessionIsBusy(stateRef.current, currentId) || submissionLatchesRef.current.has(currentId)
        || queueStateRef.current.queued[currentId]?.length || current?.outsideChat?.openInCli) {
        return "Finish this turn before switching agents.";
      }
      if (agentTransferSource.current !== null) return "An agent switch is in progress.";
      agentTransferSource.current = currentId;
      try {
        if (agent === "agenc") {
          const defaults = settingsRef.current;
          let refusal: unknown;
          const id = await createSession({ cwd, model: defaults.defaultModel, provider: defaults.defaultProvider,
            permissionMode: current?.permissionMode ?? defaults.defaultPermissionMode, origin: "fork",
            ...(privateFolder ? { projectless: true } : {}) },
            undefined, [], undefined, undefined, undefined, currentId, reason => { refusal = reason; });
          return id ? null : continueRefusal(refusal);
        }
        const session = await createAgentChat(agent, folder, { lineage: { parent: currentId, relation: "transfer" },
          ...(privateFolder ? { privateFolder } : {}) });
        commitSessionNavigation(visitSessionNavigation(sessionNavigationRef.current, session.sessionId));
        dispatch({ type: "activate", sessionId: session.sessionId });
        return null;
      } catch (error) {
        return agent === "agenc" ? continueRefusal(error) : agentSwitchFailure(error);
      } finally {
        agentTransferSource.current = null;
      }
    }
    if (agent === "agenc") {
      lineageFromRef.current = currentId !== null && hadMessages ? { parent: currentId, relation: "transfer" } : null;
      if (currentId !== null) agentSwitchNoticeRef.current = { chat: null, notice: { tone: "info", text: hadMessages
        ? `Started a new chat with ${label}. The chat with ${previous} stays in the sidebar.`
        : `This new chat is with ${label}.` } };
      startNewSession();
      return null;
    }
    // A worktree is made only from a project.
    const hint = currentId === null && folder !== null && worktreeNextRef.current ? welcomeDraftRef.current.text.trim().slice(0, 4000) || label : undefined;
    let session: SessionInfo;
    try {
      session = await createAgentChat(agent, folder, {
        ...(current?.cwd === cwd ? { permissionMode: current.permissionMode } : {}),
        ...(privateFolder ? { privateFolder } : {}),
        ...(hint !== undefined ? { hint } : {}),
        ...(currentId !== null && hadMessages ? { lineage: { parent: currentId, relation: "transfer" as const } } : {}),
      });
    } catch (error) { return error instanceof Error ? error.message : "Could not open chat."; }
    if (timelineEnabled() && currentId === null) {
      setDraftModel(null);
      nextPermissionRef.current = null;
      setPendingPermission(null);
    }
    agentSwitchNoticeRef.current = hadMessages ? { chat: session.sessionId, notice: { tone: "info", sessionId: session.sessionId,
      text: `Started a new chat with ${label}. The chat with ${previous} stays in the sidebar.` } } : null;
    commitSessionNavigation(visitSessionNavigation(sessionNavigationRef.current, session.sessionId));
    dispatch({ type: "activate", sessionId: session.sessionId });
    window.setTimeout(() => document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus(), 60);
    return null;
  }, [commitSessionNavigation, continueRefusal, createAgentChat, createSession, dispatch, startNewSession]);

  /**
   * Quick start: create a session with the configured defaults and send
   * the typed prompt straight away. Falls back to the dialog when quick
   * start is off, no default folder is set, or creation fails.
   */
  /**
   * What the local-model flow is doing right now, shown as the working verb
   * and gone when it stops. Progress is a passing state, so it does not
   * become chat history.
   */
  const [localModelStep, setLocalModelStep] = useState<string | null>(null);
  const [localModelStartedAt, setLocalModelStartedAt] = useState<number | null>(null);
  const localModelSetupBusy = useRef(false);
  /** The session the local-model flow narrates into, so its verb rides that
   *  session's ticker and not whichever one the user switches to. */
  const localModelSessionRef = useRef<string | null>(null);

  /** Candidates waiting on the user, while the local flow is parked. */
  const [localModelChoice, setLocalModelChoice] = useState<{
    readonly candidates: readonly LocalModelCandidate[];
    readonly resolve: (candidate: LocalModelCandidate | null) => void;
  } | null>(null);

  /** The same, for the runtime the machine turned out not to have. */
  const [runtimeChoice, setRuntimeChoice] = useState<{
    readonly options: readonly RuntimeInstallOption[];
    readonly modelLabel: string;
    readonly resolve: (option: RuntimeInstallOption | null) => void;
  } | null>(null);

  /**
   * Hardware setup must work before any chat provider is configured. Buffer
   * its narration locally and create a real session only after a local model
   * is installed. No prompt is sent and no cloud model is needed.
   */
  const startLocalModelSetup = useCallback(async (): Promise<boolean> => {
    if (localModelSetupBusy.current) return false;
    localModelSetupBusy.current = true;
    setModelChoiceBusy("local");
    setCreateError(null);
    const chatId = uid();
    setLocalModelChat({ id: chatId, items: [] });
    setLocalModelStep("preparing local model setup");
    setLocalModelStartedAt(Date.now());
    let cancelled = false;
    let cancelChoice: (() => void) | null = null;
    let downloading = false;
    cancelLocalModelSetupRef.current = () => {
      cancelled = true;
      cancelChoice?.();
      setLocalModelChoice(null);
      setRuntimeChoice(null);
      if (downloading) void window.agenc.localModelsCancelInstall().catch(() => {});
    };
    // The underlying scan can finish after Stop. Never let that late result
    // open a picker, start a download or activate a session.
    const check = (): void => {
      if (cancelled) throw new Error("Local model setup stopped.");
    };
    const io = async <T,>(action: () => Promise<T>): Promise<T> => {
      check();
      const result = await action();
      check();
      return result;
    };
    let sessionId: string | null = null;
    const narration: FlowNarration[] = [];
    let installedModel = false;
    const appendNarration = (target: string, lines: readonly FlowNarration[]): void => {
      dispatch({
        type: "appendLocal",
        sessionId: target,
        items: lines.map(line => ({ kind: line.kind, id: uid(), text: line.text })),
      });
    };
    const say = (line: FlowNarration): void => {
      if (cancelled) return;
      narration.push(line);
      if (sessionId !== null) appendNarration(sessionId, [line]);
      else setLocalModelChat(current => current?.id === chatId
        ? { ...current, items: [...current.items, { kind: line.kind, id: uid(), text: line.text }] }
        : current);
    };
    let pickedLabel = "a local model";
    try {
      const outcome = await runLocalModelFlow({
        say,
        step: (label) => { if (!cancelled) setLocalModelStep(label); },
        checkerAvailable: async () =>
          (await io(() => window.agenc.localModelsAvailability())).checkerAvailable,
        runtimeStatus: async () =>
          (await io(() => window.agenc.localModelsAvailability())).runtime,
        startRuntime: () => io(() => window.agenc.localModelsStartRuntime()),
        scan: () => io(() => window.agenc.localModelsScan()),
        choose: (candidates) =>
          new Promise<LocalModelCandidate | null>((resolve) => {
            check();
            cancelChoice = () => resolve(null);
            setLocalModelChoice({
              candidates,
              resolve: (candidate) => {
                cancelChoice = null;
                if (candidate !== null) pickedLabel = candidate.label;
                resolve(candidate);
              },
            });
          }),
        verifyToolCalling: (tag) => io(() => window.agenc.localModelsVerifyTools(tag)),
        runtimeOptions: () => io(() => window.agenc.localModelsRuntimeOptions()),
        chooseRuntime: (options) =>
          new Promise<RuntimeInstallOption | null>((resolve) => {
            check();
            cancelChoice = () => resolve(null);
            setRuntimeChoice({ options, modelLabel: pickedLabel, resolve: option => {
              cancelChoice = null;
              resolve(option);
            } });
          }),
        installRuntime: (option) =>
          io(() => window.agenc.localModelsInstallRuntime(option.kind)),
        install: (tag, onProgress) => io(async () => {
          downloading = true;
          try { return await installWithProgress(window.agenc, tag, onProgress); }
          finally { downloading = false; }
        }),
        useModel: async (candidate) => {
          const cwd = await io(() => window.agenc.defaultWorkspace());
          if (!cwd) throw new Error("The workspace for this setup could not be prepared.");
          // Point the app at what was just installed, the same way the providers
          // pane does it: address the server, reload, then make it the default.
          await io(() => window.agenc.configSet(
            "providers.ollama.base_url",
            "http://127.0.0.1:11434",
          ));
          // And tell it how much context to load the model with.
          //
          // Ollama loads every model at 4096 tokens regardless of what the model
          // supports, and only `num_ctx` changes that. The agent's own prompt is
          // far past that before the user has typed anything. Measured against
          // ollama's own tokenizer on a real first turn: 6,012 tokens of system
          // prompt and messages, and 15,055 once the tool definitions are
          // included. At the 4096 default every single turn is rejected:
          //
          //   request (6005 tokens) exceeds the available context size
          //   (4096 tokens), try increasing it
          //
          // Core surfaces that as a bare "turn errored" with no reason, which is
          // what a local model looked like from the chat: instant, silent
          // failure. Measured on a 7B model, 4096 costs 5.0GB resident and
          // 32768 costs 6.9GB. The picker sizes every model it offers at this
          // same figure (whyNotOffered), so it only offers models that fit it.
          await io(() => window.agenc.configSet(
            "providers.ollama.context_window_tokens",
            String(LOCAL_MODEL_CONTEXT_TOKENS),
          ));
          await io(() => window.agenc.reloadDaemon());
          await io(() => window.agenc.setDefaultModel("ollama", candidate.tag));
          // A local model has no fast tier: a stored Fast would otherwise
          // survive this switch and resume its price on the next cloud model.
          await io(() => syncSpeedForModel(candidate.tag, "ollama"));

          sessionId = await createSession({
            cwd,
            model: candidate.tag,
            provider: "ollama",
            permissionMode: settingsRef.current.defaultPermissionMode,
            projectless: true,
            origin: "settings-default",
          }, undefined, [], undefined, {
            current: () => !cancelled,
            deferActivation: (_id, activate) => { if (!cancelled) activate(); },
          });
          check();
          if (sessionId === null) throw new Error("The local model is ready, but its chat could not be opened. Try again.");
          localModelSessionRef.current = sessionId;
          appendNarration(sessionId, narration);
          setLocalModelChat(null);

          // And remember the pair for the NEXT session, not just this one.
          // Writing the model without its provider leaves the two disagreeing;
          // see defaultsForInstalledLocalModel.
          setSettings((current) => {
            const next = defaultsForInstalledLocalModel(current, candidate.tag);
            saveSettings(next);
            return next;
          });
        },
        // Asked when the flow needs it, after the runtime is up: a stopped
        // Ollama lists nothing, and a list taken before it started made a
        // model already on disk look missing.
        installedTags: async () =>
          (await io(() => window.agenc.localModelsAvailability())).installed,
      });
      installedModel = outcome.kind === "installed";
      return installedModel;
    } catch (error) {
      const notice: FlowNarration = {
        kind: "error",
        text: readableFlowError(error, "Local model setup failed. Try again."),
      };
      say(notice);
      return false;
    } finally {
      if (cancelled) setLocalModelChat(current => current?.id === chatId
        ? { ...current, items: [...current.items, { kind: "assistant", id: uid(), text: "Local model setup stopped. You can try again when you are ready." }] }
        : current);
      setLocalModelStep(null);
      setLocalModelStartedAt(null);
      setModelChoiceBusy(null);
      localModelSessionRef.current = null;
      localModelSetupBusy.current = false;
      cancelLocalModelSetupRef.current = null;
    }
  }, [createSession, dispatch]);

  const startingOutsideChat = useRef(false);
  const quickStart = useCallback(
    async (
      content: string | null,
      imageAttachments: readonly string[] = [],
      guard?: SessionCreationGuard,
    ) => {
      if (guard && !guard.current()) return null;
      if (!welcomeModelUsable) {
        setCreateError(null);
        setModelChoiceRequest(content === null ? "chat" : "send");
        return null;
      }
      // The home directory is not a usable workspace: the daemon's sandbox
      // helper lives under it and refuses to run from inside the writable
      // root, so a session started there cannot execute a single command.
      const projectless = settings.defaultProjectMode === "none";
      const chosen = configuredProjectCwd(
        settings.defaultProjectMode,
        settings.defaultCwd,
        snapshot?.homeDir ?? "",
      );
      if (!projectless && chosen === null) {
        const projectPicker = document.querySelector<HTMLButtonElement>(".composer .composer-ws");
        if (projectPicker) {
          projectPicker.focus();
          if (projectPicker.getAttribute("aria-expanded") === "false") projectPicker.click();
        }
        return null;
      }
      if (welcomeAgent !== "agenc") {
        if (startingOutsideChat.current) return null;
        startingOutsideChat.current = true;
        setCreating(true);
        setCreateError(null);
        const epoch = whisperNavigationEpochRef.current;
        try {
          const hint = chosen !== null && worktreeNextRef.current ? content?.slice(0, 4000) || agentLabel(welcomeAgent) : undefined;
          const session = await createAgentChat(welcomeAgent, chosen, hint !== undefined ? { hint } : undefined);
          if ((!guard || guard.current()) && epoch === whisperNavigationEpochRef.current) {
            commitSessionNavigation(visitSessionNavigation(sessionNavigationRef.current, session.sessionId));
            dispatch({ type: "activate", sessionId: session.sessionId });
          }
          if (content !== null && (!guard || guard.current())) sendPrompt(session.sessionId, content, undefined, imageAttachments);
          setWelcomeDraftKept(null);
          return session.sessionId;
        } catch (error) {
          if (epoch === whisperNavigationEpochRef.current) setCreateError(error instanceof Error ? cleanIpcError(error) : "Could not open chat.");
          return null;
        } finally {
          startingOutsideChat.current = false;
          setCreating(false);
        }
      }
      const cwd = projectless
        ? await window.agenc.defaultWorkspace().catch(() => "")
        : (chosen ?? "");
      if (guard && !guard.current()) return null;
      if (cwd.length === 0) {
        setCreateError("The no-project workspace could not be prepared.");
        return;
      }
      if (!guard && cwd !== settings.defaultCwd) {
        changeSettings({ ...settings, defaultCwd: cwd });
      }
      // Goal mode needs the same resolved cwd as an ordinary first message.
      // In particular, never let an unset project fall through as "" and
      // resolve against Electron's process directory.
      if (content !== null) {
        // A send takes the message; it comes back only if Core refuses the chat.
        setWelcomeDraftKept(null);
        // Retain the selection while setup can fail. A successful start
        // consumes Goal in both composers so follow-ups are ordinary chat.
        const chatModes = homeModesRef.current;
        if (divertToGoal(content, cwd, undefined, chatModes) !== undefined) {
          return;
        }
      }
      // The shell below takes the welcome view's place when no chat is open.
      const fromWelcome = content !== null && content.trim().length > 0 && stateRef.current.activeSessionId === null;
      const tempId = `pending-${Date.now()}`;
      if (content !== null && content.trim().length > 0) {
        dispatch({
          type: "appendLocal",
          sessionId: tempId,
          items: [
            { kind: "user", id: `${tempId}-msg`, text: stripModePrefixes(content) },
          ],
        });
        setPendingStart({ id: tempId, cwd });
      }
      const creationModels =
        snapshot === null
          ? undefined
          : defaultSessionCreationModels(draftSettings, snapshot);
      const startVerbosity = welcomeVerbosityRef.current;
      const created = await createSession(
        {
          cwd,
          model:
            creationModels?.requested.model ?? settings.defaultModel.trim(),
          provider:
            creationModels?.requested.provider ??
            settings.defaultProvider.trim(),
          permissionMode:
            nextPermissionRef.current ?? settings.defaultPermissionMode,
          projectless,
          origin: "settings-default",
          ...(startVerbosity !== null ? { modelVerbosity: startVerbosity } : {}),
        },
        content ?? undefined,
        imageAttachments,
        creationModels?.displayed,
        guard,
      );
      if (guard && !guard.current()) return null;
      if (created !== null) {
        // What was typed in the shell while Core made the chat.
        moveChatDraft(tempId, created);
        // The level went to that conversation; the next one starts Balanced.
        if (welcomeVerbosityRef.current === startVerbosity) pickWelcomeVerbosity(null);
        // A conversation stance follows the welcome handoff. Swarm and
        // TODO already rode the first message and must not remain armed.
        setModesBySession((current) => ({
          ...current,
          [created]: content === null ? homeModesRef.current : composerModesAfterSend(homeModesRef.current),
        }));
        if (!guard) setHomeModes([]);
        // The welcome message went to that conversation (Whisper's too).
        setWelcomeDraftKept(null);
      }
      // The person opened another place while Core made the chat: the chat
      // waits in the sidebar, so the pending shell goes too.
      if (created !== null && !guard && stateRef.current.activeSessionId !== created) setPendingStart(null);
      if (created === null) {
        // Back to the welcome composer, message intact, error inline. The
        // shell unmounted it, so the one that comes back takes the message.
        setPendingStart(null);
        if (fromWelcome) setWelcomeDraftKept(uid());
      }
      return created;
    },
    [settings, draftSettings, createSession, snapshot, changeSettings, divertToGoal, pickWelcomeVerbosity,
      welcomeAgent, welcomeModelUsable, createAgentChat, commitSessionNavigation, sendPrompt],
  );

  // The next new chat's Core session, made when the welcome composer gets
  // focus, with the settings quickStart would send: Core's agent.create and the
  // Desktop tools then run while the person types, as the TUI makes its session
  // at start-up. The main process hands it to the send only when the settings
  // still match, and retires it otherwise.
  const prepareNewChat = useCallback(() => {
    if (!welcomeModelUsable || welcomeAgent !== "agenc") return;
    const creationModels = snapshot === null ? undefined : defaultSessionCreationModels(draftSettings, snapshot);
    const options = newChatAheadOptions({
      creating, projectMode: settings.defaultProjectMode,
      cwd: configuredProjectCwd(settings.defaultProjectMode, settings.defaultCwd, snapshot?.homeDir ?? ""),
      model: creationModels?.requested.model ?? settings.defaultModel.trim(),
      provider: creationModels?.requested.provider ?? settings.defaultProvider.trim(),
      permissionMode: nextPermissionRef.current ?? settings.defaultPermissionMode,
      lightMode: settingsRef.current.defaultLightMode,
      timeline: timelineEnabled(), worktreeNext: worktreeNextRef.current,
    });
    if (options !== null) void window.agenc.prepareSession(options).catch(() => undefined);
  }, [creating, settings, snapshot, draftSettings, welcomeAgent, welcomeModelUsable]);

  // File > New Session (and its shortcut) quick-start too; the dialog is
  // only the fallback when defaults are missing.
  // Warm the plugin snapshot early: the Add menu and composer mentions
  // read it synchronously and must not pay a first-open round trip. The
  // daemon may still be booting, so retry with backoff until it answers.
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const attempt = (delay: number): void => {
      timer = window.setTimeout(() => {
        void window.agenc
          .pluginStatus()
          .then((status) => {
            if (!cancelled) setPluginStatus(status);
          })
          .catch(() => {
            if (!cancelled && delay < 20_000) attempt(delay * 2);
          });
      }, delay);
    };
    attempt(1_200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    const onTryPlugin = (event: Event): void => {
      // Try now lives in the Plugins surface; the composer lives in main.
      setView("main");
      startNewSession();
      const prompt = (event as CustomEvent<{ prompt?: unknown }>).detail?.prompt;
      if (typeof prompt === "string" && prompt.length > 0) {
        pushToComposer({ text: prompt });
      }
    };
    window.addEventListener("agenc:try-plugin", onTryPlugin);
    const offMenu = window.agenc.onMenuNewSession(() => { setView("main"); startNewSession(); });
    return () => {
      window.removeEventListener("agenc:try-plugin", onTryPlugin);
      offMenu();
    };
  }, [startNewSession, pushToComposer]);

  useEffect(() => {
    if (view !== "main") return;
    window.addEventListener("keydown", cycleChatArea, true);
    return () => window.removeEventListener("keydown", cycleChatArea, true);
  }, [view]);

  // Ctrl/Cmd+K opens the session search palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setView("main");
        setSearchOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  quickStartRef.current = quickStart;

  const stopAgent = useCallback((agent: AgentInfo) => {
    void window.agenc.stopAgent(agent.agentId).catch(() => {});
  }, []);

  /** Fork: a fresh conversation in the same folder with the defaults. */
  const forkSession = useCallback(
    (session: SessionInfo) => {
      const cwd = (session.cwd ?? settings.defaultCwd).trim();
      if (cwd.length === 0) return;
      lineageFromRef.current = { parent: session.sessionId, relation: "fork" };
      void createSession({
        cwd,
        model: settings.defaultModel.trim(),
        provider: settings.defaultProvider.trim(),
        permissionMode:
          nextPermissionRef.current ?? settings.defaultPermissionMode,
        projectless: sessionMeta[session.sessionId]?.projectless === true,
        lightMode: existingSessionLightMode(session, sessionMeta[session.sessionId], recoverySessionRequestsRef.current[session.sessionId]),
        origin: "fork",
        ...(sessionVerbosity.shown(session.sessionId) !== null
          ? { modelVerbosity: sessionVerbosity.shown(session.sessionId) } : {}),
      });
    },
    [settings, createSession, sessionMeta, sessionVerbosity.shown],
  );

  // Assigned every render so the closure sees current settings/snapshot.
  continueDeadRef.current = (deadSessionId: string, clientMessageId?: string): void => {
    if (routineSessionMetaRef.current[deadSessionId]?.routineId) return;
    // A queued prompt the dead turn was sending goes on as it was queued,
    // words and attachments; after a reload it is the only record of them.
    const inFlight = queueStateRef.current.sending[deadSessionId];
    const sent =
      clientMessageId !== undefined && inFlight?.clientMessageId === clientMessageId
        ? inFlight
        : undefined;
    const text = sent?.text ?? lastPromptRef.current[deadSessionId];
    const liveSession = state.snapshot?.sessions.find(
      (session) => session.sessionId === deadSessionId,
    );
    const request = recoverySessionRequest(
      liveSession,
      sessionMeta[deadSessionId],
      sessionMetaRef.current[deadSessionId],
      {
        cwd: settings.defaultCwd,
        model: settings.defaultModel,
        provider: settings.defaultProvider,
        permissionMode: settings.defaultPermissionMode,
      },
      recoverySessionRequestsRef.current[deadSessionId],
      sessionVerbosity.toSend(deadSessionId),
    );
    const action = deadSessionRecoveryAction({
      alreadyHandled: continuedRef.current.has(deadSessionId),
      isContinuation: continuationSessionsRef.current.has(deadSessionId),
      cooldownElapsed: Date.now() - lastContinueAtRef.current >= 10_000,
      hasPrompt: text !== undefined,
      hasWorkspace: request.cwd.trim().length > 0,
    });
    if (action === "ignore") return;
    continuedRef.current.add(deadSessionId);

    /*
     * That prompt stays saved in this session, marked as carried, until the
     * replacement's own hand-off is saved in the same step as its send. A
     * reload on the way finds the mark and resumes the recovery, so the
     * prompt is neither lost nor sent twice. If the recovery hands it back
     * to the composer instead, it lets go.
     */
    if (sent !== undefined) {
      recoveriesRef.current.add(sent.clientMessageId);
      updateQueueState((current) => carryQueuedPrompt(current, deadSessionId, sent.clientMessageId));
    }
    const letGo = (): void => {
      if (sent === undefined) return;
      recoveriesRef.current.delete(sent.clientMessageId);
      updateQueueState((current) => settleQueuedPrompt(current, deadSessionId, sent.clientMessageId));
    };

    /*
     * When the app gives up on continuing, the message it was carrying has
     * to come back to the user. Silently returning to the welcome screen
     * reads as the app having eaten the prompt.
     */
    const handBack = (reason: string): void => {
      setSessionNotice({ tone: "error", text: reason });
      if (text !== undefined) returnPromptToComposer(text);
      letGo();
    };

    if (action === "hand-back") {
      replaceNavigationDestination(null);
      dispatch({ type: "activate", sessionId: null });
      handBack(
        text === undefined
          ? "The agent ended before there was a message to recover."
          : request.cwd.trim().length === 0
            ? "The agent ended and no workspace was available for a fresh session."
            : "The agent ended again within a few seconds, so the message was not resent.",
      );
      return;
    }

    if (action === "fresh-without-resend") {
      void createSession({ ...request, origin: "continuation" }, undefined, [], undefined, undefined, deadSessionId).then((newId) => {
        if (newId === null) {
          replaceNavigationDestination(null);
          dispatch({ type: "activate", sessionId: null });
          handBack(
            "The continued agent also ended, and a fresh session could not be started.",
          );
          return;
        }
        handBack(
          "The continued agent also ended. A fresh session is ready; review the model or provider, then send when ready.",
        );
      });
      return;
    }

    if (text === undefined) return;
    lastContinueAtRef.current = Date.now();
    const fromLabel =
      sessionMeta[deadSessionId]?.title ??
      request.cwd.split("/").filter(Boolean).pop() ??
      "session";
    void createSession({ ...request, origin: "continuation" }, undefined, [], undefined, undefined, deadSessionId).then((newId) => {
      if (newId === null) {
        replaceNavigationDestination(null);
        dispatch({ type: "activate", sessionId: null });
        handBack("The session ended and a fresh one could not be started.");
        return;
      }
      continuationSessionsRef.current.add(newId);
      // The new chat explains itself before the resent message.
      dispatch({
        type: "appendLocal",
        sessionId: newId,
        items: [
          {
            kind: "status",
            id: uid(),
            text: `Continued from "${fromLabel}" (its agent ended).`,
          },
        ],
      });
      if (sent === undefined) {
        sendPrompt(newId, text);
        return;
      }
      const sentAs = { clientMessageId: uid(), operationId: uid() };
      recoveriesRef.current.delete(sent.clientMessageId);
      updateQueueState((current) =>
        transferQueuedPrompt(current, deadSessionId, sent.clientMessageId, newId, sentAs),
      );
      sendPrompt(newId, sent.text, undefined, sent.imageAttachments ?? [], sentAs);
    });
  };

  const terminateSession = useCallback(
    (session: SessionInfo) => {
      deletedSessionIdsRef.current.add(session.sessionId);
      cancelAuthorityRead(session.sessionId);
      clearBlockRunsForSession(session.sessionId);
      if (state.activeSessionId === session.sessionId) {
        replaceNavigationDestination(null);
        dispatch({ type: "activate", sessionId: null });
      }
      // Marked before the request, not after it: terminate ends with a
      // refresh that re-lists the session as "closed", and a closed row is
      // one the bridge deliberately keeps, so a mark applied afterwards
      // would race the row back onto the sidebar.
      setSessionMeta((current) =>
        updateSessionMeta(current, session.sessionId, { deleted: true }),
      );
      // Its queue goes too. Terminating ends the running turn, and a queue
      // left behind would then drain into the session the bridge resumes.
      updateQueueState((current) => forgetQueuedPrompts(current, session.sessionId));
      steeredRef.current.delete(session.sessionId);
      void window.agenc.terminateSession(session.sessionId).catch(() => {});
    },
    [cancelAuthorityRead, dispatch, replaceNavigationDestination, state.activeSessionId, updateQueueState, updateSessionMeta],
  );

  const sendPermissionAnswer = useCallback(
    (pendingId: string, decision: PermissionDecisionPayload) => {
      if (timelineEnabled() && !beginAskAnswer(pendingId)) return;
      void window.agenc.permissionRespond(pendingId, decision).catch((error: unknown) => {
        if (timelineEnabled()) failAskAnswer(pendingId, error instanceof Error ? error.message : "Could not answer this request.");
        setSessionNotice({ tone: "error", text: error instanceof Error ? error.message : "Could not answer this request." });
      });
    },
    [],
  );
  // What the person pressed on a card, in either look or in the Agents pane.
  const respondPermission = useCallback(
    (pendingId: string, decision: PermissionDecisionPayload) => {
      if (answersThisAsk(pendingId, allowsSomething(decision))) sendPermissionAnswer(pendingId, decision);
    },
    [sendPermissionAnswer],
  );

  /*
   * Bypass means bypass, including this one. The daemon gates an unknown
   * folder with "approve every call", and that gate outranks the session
   * mode, so the sheet can still reach a bypass session: the folder lost
   * its trust, or the daemon re-read it mid-session. Answer it here rather
   * than showing a question the user already answered by picking bypass.
   * Trust is rewritten first so the next call does not come back.
   */
  const untrustedPermission = state.permissions[0];
  useEffect(() => {
    if (untrustedPermission === undefined) return;
    if (!asksForFolderTrust(untrustedPermission)) return;
    const listed = state.snapshot?.sessions.find(
      (session) => session.sessionId === untrustedPermission.sessionId,
    );
    if (!mayAutoTrustSession(sessionMeta[untrustedPermission.sessionId], listed) || !listed?.cwd) return;
    void window.agenc.trustWorkspace(listed.cwd).then(trusted => {
      if (!trusted || !stateRef.current.permissions.some(item => item.pendingId === untrustedPermission.pendingId)) return;
      const currentSession = stateRef.current.snapshot?.sessions.find(item => item.sessionId === untrustedPermission.sessionId);
      if (!mayAutoTrustSession(routineSessionMetaRef.current[untrustedPermission.sessionId], currentSession)) return;
      sendPermissionAnswer(untrustedPermission.pendingId, {
        behavior: "allow",
        scope: "session",
      });
    }).catch(() => { /* Keep the request visible if trust could not be recorded. */ });
  }, [
    untrustedPermission,
    sessionMeta,
    state.snapshot,
    sendPermissionAnswer,
  ]);

  /*
   * A session whose agent dies is dropped from the daemon's list without a
   * turn-error ever reaching us, so the only signal is its disappearance.
   * Left unhandled it reads as the app swallowing the prompt: the message
   * shows for a second, then the welcome screen is back and the text is
   * gone. Watch the list and route it through the same continuation the
   * turn-error path uses.
   */
  // A session that disappears from the daemon's listing is treated as dead,
  // and the dead-session path carries the pending message into a new
  // session. That inference is only sound within one connection: a reconnect
  // re-lists everything from scratch, and a session that is merely closed —
  // which the daemon can still resume from its rollout — comes back absent
  // from this list. Live, an in-app daemon restart therefore read as a death
  // and a failed message was re-sent into a fresh session with no context,
  // which redid a completed piece of work from scratch. Every other piece of
  // per-connection bookkeeping in this component is already keyed on
  // `connectionGeneration`; this one was not.
  const seenSessionsRef = useRef<{ generation: number; ids: Set<string> }>({
    generation: -1,
    ids: new Set(),
  });
  useEffect(() => {
    const sessions = state.snapshot?.sessions;
    if (sessions === undefined || sessions.length === 0) return;
    const previousGeneration = seenSessionsRef.current.generation;
    if (previousGeneration !== state.connectionGeneration) {
      seenSessionsRef.current = {
        generation: state.connectionGeneration,
        ids: new Set(),
      };
    }
    const seen = seenSessionsRef.current.ids;
    const live = new Set(sessions.map((session) => session.sessionId));
    const active = state.activeSessionId;
    if (
      absenceMeansSessionDied({
        activeSessionId: active,
        seenGeneration: previousGeneration,
        connectionGeneration: state.connectionGeneration,
        seenIds: seen,
        liveIds: live,
      })
    ) {
      seen.delete(active as string);
      // Its queued prompt in flight, if any, is carried like a dead turn's.
      continueDeadRef.current?.(
        active as string,
        queueStateRef.current.sending[active as string]?.clientMessageId,
      );
    }
    for (const id of live) seen.add(id);
  }, [state.snapshot, state.activeSessionId, state.connectionGeneration]);

  // A recovery that was carrying a queued prompt when the window reloaded
  // picks up where it stopped: into a fresh session, never back into the
  // session that died or vanished. One that declines it after all gives it
  // back to the drain.
  useEffect(() => {
    if (state.snapshot?.status !== "connected") return;
    for (const [sessionId, sent] of Object.entries(queueState.sending)) {
      if (sent.carried !== true || recoveriesRef.current.has(sent.clientMessageId)) continue;
      continueDeadRef.current?.(sessionId, sent.clientMessageId);
      if (!recoveriesRef.current.has(sent.clientMessageId)) {
        updateQueueState((current) => carryQueuedPrompt(current, sessionId, sent.clientMessageId, false));
      }
    }
  }, [queueState, state.snapshot?.status, updateQueueState]);

  const respondElicitation = useCallback(
    (pendingId: string, response: ElicitationResponsePayload) => {
      if (!answersThisAsk(pendingId, response?.kind === "mcp" && response.action === "accept")) return;
      if (timelineEnabled() && !beginAskAnswer(pendingId, response)) return;
      void window.agenc.elicitationRespond(pendingId, response).catch((error: unknown) => {
        if (timelineEnabled()) failAskAnswer(pendingId, error instanceof Error ? error.message : "Could not answer this question.");
      });
    },
    [],
  );

  const retryConnection = useCallback(() => {
    void window.agenc.reconnect();
  }, []);

  const reloadDaemon = useCallback(() => {
    return window.agenc.reloadDaemon().then(() => undefined);
  }, []);

  const toggleSidebar = useCallback(() => {
    // Toggles what is on screen, not what is stored. On the first-run choice
    // the two disagree: the rail is collapsed by the view while the stored
    // preference still says visible, so flipping the preference moved nothing
    // and the first click did nothing at all.
    const showing = !railCollapsedRef.current;
    setWelcomeRailCollapsed(false);
    if (compactRail) {
      setCompactRailOpen(!showing);
      return;
    }
    setSidebarHidden(() => {
      const next = showing;
      try {
        window.localStorage.setItem(
          "agenc-desktop:sidebar-hidden",
          next ? "1" : "",
        );
      } catch {
        // Preference just will not persist.
      }
      return next;
    });
  }, [compactRail]);

  // These arrays feed both the workspace picker and the sidebar. Keep their
  // identities stable while a turn streams so the sidebar model does not
  // regroup and sort on every token tick. Hooks stay above the early returns.
  const snapshotSessions = snapshot?.sessions ?? EMPTY_SESSIONS;
  const storedWorkspaces = useMemo<readonly string[]>(() => {
    try {
      const raw = window.localStorage.getItem("agenc-desktop:workspaces");
      const parsed: unknown = raw !== null ? JSON.parse(raw) : [];
      return Array.isArray(parsed)
        ? parsed.filter((entry): entry is string => typeof entry === "string")
        : [];
    } catch {
      return [];
    }
  }, [settings.defaultCwd]);
  const visibleSessions = useMemo(
    () =>
      snapshotSessions.filter((session) =>
        sessionRowIsVisible(sessionMeta[session.sessionId], {
          showAllSessions: state.showAllSessions,
          isMine: state.mySessionIds.has(session.sessionId),
          isChild: session.parentThreadId !== undefined,
          isGoalRunSession: session.goalRunSession === true,
        }),
      ),
    [sessionMeta, snapshotSessions, state.mySessionIds, state.showAllSessions],
  );
  const archivedSessions = useMemo(
    () =>
      snapshotSessions.filter((session) =>
        archivedSessionRowIsVisible(sessionMeta[session.sessionId], {
          isChild: session.parentThreadId !== undefined,
          isGoalRunSession: session.goalRunSession === true,
        }),
      ),
    [sessionMeta, snapshotSessions],
  );
  // Back/Forward must not silently skip a session the user explicitly
  // opened from the Archived list or from search, so archived sessions
  // count as navigable alongside the ordinary visible ones. Kept as one
  // array (not just the id set below) because opening a landed-on
  // destination has to find the session itself, not only confirm it exists.
  const navigableSessions = useMemo(
    () => [...visibleSessions, ...archivedSessions],
    [archivedSessions, visibleSessions],
  );
  const navigableSessionIds = useMemo(
    () => new Set(navigableSessions.map((session) => session.sessionId)),
    [navigableSessions],
  );
  useEffect(() => {
    if (!resumeLastChat.current || !timelineEnabled()) return;
    if (view !== "main" || creating || pendingStart || state.activeSessionId !== null) {
      resumeLastChat.current = false;
      return;
    }
    const id = window.localStorage.getItem("agenc-desktop:last-chat");
    if (!id) { resumeLastChat.current = false; return; }
    const session = navigableSessions.find(entry => entry.sessionId === id);
    if (session) visitSession(session);
  }, [view, creating, pendingStart, state.activeSessionId, navigableSessions, visitSession]);
  const canNavigateBack =
    view === "main" &&
    !creating &&
    pendingStart === null &&
    canGoBackSessionNavigation(sessionNavigation, navigableSessionIds);
  const canNavigateForward =
    view === "main" &&
    !creating &&
    pendingStart === null &&
    canGoForwardSessionNavigation(sessionNavigation, navigableSessionIds);
  const openNavigationDestination = useCallback(
    (sessionId: string | null): void => {
      setSearchOpen(false);
      setGlobalPicker(false);
      setSessionMenuAt(null);
      setView("main");
      if (sessionId === null) {
        dispatch({ type: "activate", sessionId: null });
        return;
      }
      // Not just visibleSessions: Back/Forward can land on a session the
      // user explicitly opened from the Archived list or from search, and
      // that destination must still open instead of silently doing nothing.
      const session = navigableSessions.find(
        (candidate) => candidate.sessionId === sessionId,
      );
      if (session !== undefined) activateSession(session);
    },
    [activateSession, dispatch, navigableSessions],
  );
  const navigateChatHistory = useCallback(
    (direction: "back" | "forward"): void => {
      const current = sessionNavigationRef.current;
      const next =
        direction === "back"
          ? goBackSessionNavigation(current, navigableSessionIds)
          : goForwardSessionNavigation(current, navigableSessionIds);
      commitSessionNavigation(next);
      if (next.current !== current.current) {
        openNavigationDestination(next.current);
      }
    },
    [commitSessionNavigation, navigableSessionIds, openNavigationDestination],
  );
  const selectableSessionWorkspaces = useMemo(
    () =>
      visibleSessions
        .filter(
          // A chat's private folder is never offered as a project.
          (session) => sessionMeta[session.sessionId]?.projectless !== true && session.privateFolder !== true,
        )
        .map((session) => sidebarSessionProjectCwd(session, sessionMeta[session.sessionId]) ?? ""),
    [sessionMeta, visibleSessions],
  );
  const homeDir = snapshot?.homeDir ?? "";
  const selectedProjectCwd =
    configuredProjectCwd(
      settings.defaultProjectMode,
      settings.defaultCwd,
      homeDir,
    ) ?? "";
  const listedStoredWorkspaces = useMemo(
    () =>
      storedWorkspaces.filter(
        (cwd) =>
          (settings.defaultProjectMode !== "none" ||
            cwd !== settings.defaultCwd) &&
          configuredProjectCwd("project", cwd, homeDir) !== null,
      ),
    [homeDir, settings.defaultCwd, settings.defaultProjectMode, storedWorkspaces],
  );
  const knownWorkspaces = useMemo(
    () => [
      ...new Set(
        [
          selectedProjectCwd,
          ...listedStoredWorkspaces,
          ...selectableSessionWorkspaces,
        ].filter(
          (cwd) =>
            configuredProjectCwd("project", cwd, homeDir) !== null,
        ),
      ),
    ],
    [homeDir, listedStoredWorkspaces, selectableSessionWorkspaces, selectedProjectCwd],
  );
  const sidebarWorkspaces = useMemo(
    () =>
      stableSidebarWorkspaceOrder(
        listedStoredWorkspaces,
        selectableSessionWorkspaces,
        selectedProjectCwd,
      ).filter(
        (cwd) => configuredProjectCwd("project", cwd, homeDir) !== null,
      ),
    [homeDir, listedStoredWorkspaces, selectableSessionWorkspaces, selectedProjectCwd],
  );

  const desktopControlHandler = useRef<(request: DesktopUiRequest) => unknown>(() => { throw new DesktopUiPreDispatchError("Desktop is starting."); });
  const routineOwnersRef = useRef(new Map<string, RoutineOwnerRecord>());
  useEffect(() => {
    if (state.snapshot?.status !== "connected") return;
    const reconciler = createRoutineOwnerReconciler(routineOwnersRef.current,
      input => window.agenc.routineOwnerRuns(input));
    void reconciler.enqueue();
    const off = window.agenc.onEvent(event => {
      if (event.kind !== "routine-updated" || !["run", "deleted"].includes(event.reason)) return;
      if (![...routineOwnersRef.current.values()].some(owner => owner.routineId === event.id)) return;
      void reconciler.enqueue(event.id);
    });
    return () => { reconciler.stop(); off(); };
  }, [state.connectionGeneration, state.snapshot?.status]);
  desktopControlHandler.current = request => {
    if (request.command.action === "routine.owner") {
      return { registered: establishRoutineOwner(request.command.owner as RoutineOwnerRecord,
        request.callerSessionId, routineOwnersRef.current) };
    }
    const ownedSessions = routineOwnedSessions(snapshotSessions, state.mySessionIds, sessionMeta, routineOwnersRef.current, request.callerSessionId);
    let value: unknown;
    flushSync(() => {
      value = executeDesktopUiCommand(request.command, {
        settings, sessions: ownedSessions, meta: sessionMeta, activeSessionId: state.activeSessionId, projects: knownWorkspaces,
        changeSettings, changeSession: (id, patch) => {
          const owner = routineOwnersRef.current.get(id);
          const routineIdentity = owner ? { routineId: owner.routineId, routineRunId: owner.runId } : {};
          const next = { ...routineSessionMetaRef.current, [id]: { ...routineSessionMetaRef.current[id], ...routineIdentity, ...patch } };
          routineSessionMetaRef.current = next;
          setSessionMeta(next);
          return saveSessionMeta(next);
        },
        openSession: session => {
          const owner = routineOwnersRef.current.get(session.sessionId);
          if (owner) return openRoutineSession(
            { id: owner.routineId, name: owner.session.objective ?? "Routine" },
            { id: owner.runId, sessionId: owner.durableSessionId },
          );
          setView("main"); visitSession(session);
        },
        openSettings: section => { setSettingsSection(section ?? "general"); setView("settings"); },
        openRoutines: () => { setView("routines"); },
        selectProject: cwd => {
          cancelWhisperPreparation();
          workspaceChoiceEpochRef.current += 1;
          return changeSettings({ ...settings, defaultCwd: cwd, defaultProjectMode: "project" });
        },
      });
    });
    return value;
  };
  useEffect(() => {
    if (!window.agenc.onDesktopControl) return;
    return window.agenc.onDesktopControl(request => {
      void Promise.resolve().then(() => desktopControlHandler.current(request)).then(
        value => window.agenc.desktopControlResponse({ requestId: request.requestId, ok: true, value }),
        error => window.agenc.desktopControlResponse({ requestId: request.requestId, ok: false, noEffect: error instanceof DesktopUiPreDispatchError, error: error instanceof Error ? error.message : "Desktop operation failed" }),
      );
    });
  }, []);

  const whisperTargetKey = view === "main" && snapshot?.status === "connected"
    && activeSession !== null && !sessionMeta[activeSession.sessionId]?.routineId
    ? activeSession.sessionId : null;
  const whisperChatModel = resolveActiveSessionModel({
    stored: activeSession === null ? undefined : sessionMeta[activeSession.sessionId],
    created: activeSession === null ? undefined : sessionMetaRef.current[activeSession.sessionId],
    session: activeSession,
    defaults: snapshot ? resolveDefaultSessionModel(activeSession === null ? draftSettings : settings, snapshot)
      : { provider: settings.defaultProvider, model: settings.defaultModel },
  });
  const checkWhisperChat = async (): Promise<void> => {
    const meta = PROVIDER_CATALOG.find(entry => entry.id === whisperChatModel.provider);
    await requireWhisperChatReady(whisperChatModel, {
      status: () => window.agenc.providerStatus(),
      ...(meta?.localUrl ? { localModels: () => window.agenc.probeLocalModels(meta.id, meta.localUrl!, meta.envVar) } : {}),
    });
  };
  // Reserve synchronously between React commits so quick transcription results
  // cannot all observe the same old queue length and over-admit voice messages.
  const whisperQueueRef = useRef({ source: queued, counts: new Map<string, number>() });
  if (whisperQueueRef.current.source !== queued) {
    whisperQueueRef.current = { source: queued, counts: new Map() };
  }
  // A reconnect can be batched into one React commit with the same session ID.
  // Bind capture to that connection lifetime too, not just the selected row.
  const whisperCaptureKey = whisperTargetKey === null ? null
    : JSON.stringify([whisperTargetKey, state.connectionGeneration, whisperChatModel]);
  useWhisperTarget(whisperCaptureKey, text => {
    if (whisperTargetKey === null || stateRef.current.activeSessionId !== whisperTargetKey
      || stateRef.current.snapshot?.status !== "connected"
      || stateRef.current.connectionGeneration !== state.connectionGeneration) return false;
    const admission = whisperQueueAdmission(whisperQueueRef.current.counts, whisperTargetKey, queued[whisperTargetKey]?.length ?? 0);
    if (admission === null) return false;
    // Voice is plain chat text, not a slash command or an implicit goal/permission change.
    return submitOrQueue(whisperTargetKey, text, [], undefined, admission);
  }, checkWhisperChat);
  const whisperOrigin = JSON.stringify([
    settings.defaultProjectMode, settings.defaultCwd, settings.defaultProvider, settings.defaultModel,
    nextPermissionRef.current ?? settings.defaultPermissionMode, effort, homeModes, whisper.config,
  ]);
  const whisperScopeRef = useRef({ view, origin: whisperOrigin });
  whisperScopeRef.current = { view, origin: whisperOrigin };
  const toggleWhisper = useCallback((): void => {
    const pending = whisperPreparationRef.current;
    if (pending) {
      cancelWhisperPreparation();
      return;
    }
    if (whisper.enabled || isWhisperPreview() || stateRef.current.activeSessionId !== null) {
      setWhisperEnabled(!whisper.enabled);
      return;
    }
    if (view !== "main" || creating || pendingStart !== null || stateRef.current.snapshot?.status !== "connected") {
      setSessionNotice({ tone: "error", text: "Wait for the chat to connect before starting Whisper." });
      return;
    }
    if (welcomeDraftRef.current.ready === false) {
      setSessionNotice({ tone: "error", text: "Finish or cancel the attachment before starting Whisper." });
      return;
    }
    const origin = whisperScopeRef.current.origin;
    const connectionGeneration = stateRef.current.connectionGeneration;
    const intent: WhisperPreparation = {
      cancelled: false, sessionId: null, navigation: whisperNavigationEpochRef.current, timer: null, activate: null,
      current: () => whisperPreparationRef.current === intent && !intent.cancelled
        && isWindowVisible() && whisperScopeRef.current.view === "main"
        && stateRef.current.snapshot?.status === "connected"
        && stateRef.current.connectionGeneration === connectionGeneration
        && whisperScopeRef.current.origin === origin
        && whisperNavigationEpochRef.current === intent.navigation
        && (intent.sessionId === null
          ? stateRef.current.activeSessionId === null
          : stateRef.current.activeSessionId === null || stateRef.current.activeSessionId === intent.sessionId),
    };
    // Ref assignment is synchronous: a second click cancels this one instead
    // of racing React's creating flag and creating another conversation.
    whisperPreparationRef.current = intent;
    setWhisperPreparing(true);
    setSessionNotice(null);
    intent.timer = window.setTimeout(() => {
      if (!intent.current()) return;
      cancelWhisperPreparation();
      setSessionNotice({ tone: "error", text: "The conversation was not ready in time. Whisper stayed off." });
    }, 45_000);
    void (async () => {
      await checkWhisperChat();
      if (!intent.current()) return null;
      // No chat is made for voice that cannot listen: a missing speech model
      // raises the note with its download, a missing engine says why.
      if (!(await whisperModelReady()) || !intent.current()) return null;
      return quickStart(null, [], {
        current: intent.current,
        deferActivation: (sessionId, activate) => {
          intent.sessionId = sessionId;
          intent.activate = activate;
          refreshWhisperReadiness(value => value + 1);
        },
      });
    })().then(sessionId => {
      if (!sessionId || !intent.current()) {
        if (whisperPreparationRef.current === intent) {
          cancelWhisperPreparation();
          whisperPreparationRef.current = null;
        }
      }
      // Success starts in the layout effect below, after Core's session row
      // arrives and useWhisperTarget has actually bound the created session.
    }).catch((error: unknown) => {
      if (intent.current()) setSessionNotice({ tone: "error", text: error instanceof Error ? error.message : "Could not prepare the conversation. Whisper stayed off." });
      if (whisperPreparationRef.current === intent) {
        cancelWhisperPreparation();
        whisperPreparationRef.current = null;
      }
    });
  }, [cancelWhisperPreparation, creating, pendingStart, quickStart, view, whisper.enabled, whisperChatModel.provider, whisperChatModel.model]);
  // The composer mic means start/resume; the topbar toggle still means mode on/off.
  const toggleComposerWhisper = useCallback((): void => {
    if (!whisperPreparing && !whisper.starting && whisper.enabled && whisper.phase === "paused") {
      setWhisperEnabled(true);
    } else toggleWhisper();
  }, [toggleWhisper, whisperPreparing, whisper.starting, whisper.enabled, whisper.phase]);
  useLayoutEffect(() => {
    const pending = whisperPreparationRef.current;
    if (!pending) return;
    if (!pending.current()) {
      cancelWhisperPreparation();
      // Keep the synchronous latch until any dispatched creation has settled.
      if (pending.sessionId !== null) whisperPreparationRef.current = null;
      return;
    }
    if (pending.activate !== null && pending.sessionId !== null
      && welcomeDraftRef.current.ready !== false
      && snapshot?.sessions.some(session => session.sessionId === pending.sessionId)) {
      const activate = pending.activate;
      pending.activate = null;
      // This callback performs exactly one navigation commit. Capture the
      // latest committed welcome draft, not the draft at RPC completion.
      pending.navigation = whisperNavigationEpochRef.current + 1;
      setWhisperDraftTransfer({ sessionId: pending.sessionId, id: uid(), draft: welcomeDraftRef.current });
      activate();
      return;
    }
    if (pending.sessionId !== null && whisperTargetKey === pending.sessionId) {
      if (pending.timer !== null) window.clearTimeout(pending.timer);
      whisperPreparationRef.current = null;
      setWhisperPreparing(false);
      setDraftModel(null);
      nextPermissionRef.current = null;
      setPendingPermission(null);
      setHomeModes([]);
      setWhisperEnabled(true);
    }
  });
  useEffect(() => {
    const hidden = (): void => { if (!isWindowVisible()) cancelWhisperPreparation(); };
    window.addEventListener("pagehide", cancelWhisperPreparation);
    const unsubscribeVisibility = onWindowVisibility(hidden);
    return () => {
      cancelWhisperPreparation();
      window.removeEventListener("pagehide", cancelWhisperPreparation);
      unsubscribeVisibility();
    };
  }, [cancelWhisperPreparation]);

  // Sidebar inputs stay stable across renders so the memoized sidebar only
  // re-renders when one of its own inputs changed. These hooks sit above the
  // early returns below; the records themselves are derived after them.
  const runningSessionsRef = useRef<Readonly<Record<string, boolean>>>({});
  const attentionSessionsRef = useRef<Readonly<Record<string, "input" | "done">>>({});
  const openUpdatesSettings = useCallback(() => {
    setSettingsSection("general");
    setView("settings");
  }, []);
  // The sidebar card's two actions; stable so the memoized sidebar keeps still.
  const installAppUpdate = appUpdate.install;
  const downloadAppUpdate = appUpdate.download;
  const relaunchToUpdate = useCallback(() => { void installAppUpdate(); }, [installAppUpdate]);
  const openUpdateDownloadPage = useCallback(() => { void downloadAppUpdate(); }, [downloadAppUpdate]);
  const openSidebarSettings = useCallback(() => {
    setSettingsSection("general");
    setView("settings");
  }, []);
  const openRoutinesView = useCallback(() => {
    setSearchOpen(false);
    setGlobalPicker(false);
    setSessionMenuAt(null);
    setRoutinesListRequest((count) => count + 1);
    setView("routines");
  }, []);
  const openPluginsView = useCallback(() => {
    setSearchOpen(false);
    setGlobalPicker(false);
    setSessionMenuAt(null);
    setManagePlugins(false);
    setView("plugins");
  }, []);
  const openMarketView = useCallback(() => {
    setSearchOpen(false);
    setGlobalPicker(false);
    setSessionMenuAt(null);
    setView("market");
  }, []);
  // Review shortcuts in the toast open the inbox. The sidebar still resumes the last tab.
  const openMarketNotifications = useCallback(() => {
    keepMarketPlace({ place: "notifications", role: keptMarketPlace()?.role ?? "buying" });
    openMarketView();
  }, [openMarketView]);
  // Hires waiting for a yes follow the person around: a count in the sidebar
  // and one card over whatever they are doing. A delivery to look at counts too.
  const marketApprovals = useMarketApprovals(true);
  // The wallet polls less when nobody looks at Market or Earns.
  useEffect(() => startMarketPresence(), []);
  // A clicked Market notification brings its view forward.
  useEffect(() => {
    if (typeof window.agenc.onMarketOpen !== "function") return undefined;
    return window.agenc.onMarketOpen((link?: unknown) => { selectMarketJob(link); openMarketView(); });
  }, [openMarketView]);
  // Each Market card a chat's agent asked for is drawn in that chat (product decision, 2026-11-25), with the same answers.
  const marketChatCards = useMemo<MarketChatCards>(() => ({
    approvals: marketApprovals.approvals, offerAsks: marketApprovals.offerAsks, workAsks: marketApprovals.workAsks,
    workerSetup: marketApprovals.workerSetup, chats: marketApprovals.chats, working: marketApprovals.working, buying: marketApprovals.buying, agentNames: marketApprovals.agentNames, decide: marketApprovals.decide, decideOffer: marketApprovals.decideOffer, openMarket: openMarketView,
  }), [marketApprovals.approvals, marketApprovals.offerAsks, marketApprovals.workAsks, marketApprovals.workerSetup, marketApprovals.chats, marketApprovals.working, marketApprovals.buying, marketApprovals.agentNames, marketApprovals.decide, marketApprovals.decideOffer, openMarketView]);
  // A card is kept for its chat even while that chat is not on screen, so a yes in Market is read there later.
  useEffect(() => { keepChatCards(marketChatCards); }, [marketChatCards]);
  const selectSidebarSession = useCallback((session: SessionInfo) => {
    setView("main");
    visitSession(session);
    setCompactRailOpen(false);
  }, [visitSession]);
  // A delegated job's chat sits under the project of the chat that handed it the job, titled by the job.
  const delegationJobs = useDelegationJobs(timelineEnabled());
  useEffect(() => {
    if (delegationJobs.length === 0) return;
    setSessionMeta(current => {
      let next = current;
      for (const job of delegationJobs) {
        const child = job.childSessionId;
        if (child === null || next[child]?.sourceProjectCwd !== undefined) continue;
        const parentCwd = next[job.parentSessionId]?.sourceProjectCwd
          ?? stateRef.current.snapshot?.sessions.find(item => item.sessionId === job.parentSessionId)?.cwd;
        if (parentCwd === undefined) continue;
        const projectName = sidebarWorkspaceLabel(parentCwd).name;
        const jobTitle = titleFromPrompt(job.text);
        // The chat says it is a job, also once its agent names it ("Codex job: <the agent's title>").
        const jobPrefix = `${delegateAgentLabel(job.agent)} job: `;
        next = updateSessionMeta(next, child, {
          sourceProjectCwd: parentCwd,
          ...(projectName.length > 0 ? { group: projectName } : {}),
          ...(next[child]?.title === undefined
            ? { title: jobTitle.length > 0 ? `${jobPrefix}${jobTitle}` : jobPrefix.slice(0, -2), titleSource: "prompt" as const, titlePrefix: jobPrefix }
            : {}),
        });
        dispatch({ type: "registerMySession", sessionId: child });
      }
      return next;
    });
  }, [delegationJobs]);
  // A job card's Open: the job's own chat (delegation, timeline switch on).
  useEffect(() => {
    if (!timelineEnabled()) return;
    setJobChatOpener(sessionId => {
      const session = stateRef.current.snapshot?.sessions.find(item => item.sessionId === sessionId);
      if (session === undefined) return false;
      selectSidebarSession(session);
      return true;
    });
    return () => setJobChatOpener(null);
  }, [selectSidebarSession]);
  // Delegation jobs as job nodes in the lineage panel (timeline switch on).
  useEffect(() => {
    if (!timelineEnabled()) return;
    return connectDelegationLineage({ registerLineageJobs, registerLineageJobOpener });
  }, []);
  const newSidebarSession = useCallback(() => {
    setView("main");
    startNewSession();
  }, [startNewSession]);
  const newSessionIn = useCallback((cwd: string) => {
    setView("main");
    changeSettings({
      ...settings,
      defaultCwd: cwd,
      defaultProjectMode: "project",
    });
    startNewSession();
  }, [changeSettings, settings, startNewSession]);
  const focusSidebarProject = useCallback((cwd: string) => {
    // Opening a project points the composer's workspace at it, so
    // "New session" creates the session where the user is looking
    // instead of wherever the previous session happened to live.
    changeSettings({
      ...settings,
      defaultCwd: cwd,
      defaultProjectMode: "project",
    });
  }, [changeSettings, settings]);
  const goBackChat = useCallback(() => navigateChatHistory("back"), [navigateChatHistory]);
  const goForwardChat = useCallback(() => navigateChatHistory("forward"), [navigateChatHistory]);
  const openSearch = useCallback(() => setSearchOpen(true), []);

  // Hooks stay above the early returns below.
  // The lineage panel (pw-lineage): the chat's tree, from the session list and the meta's edges.
  const lineageFocus = timelineEnabled() && view === "main" ? activeSession?.sessionId ?? null : null;
  const lineageSessions = snapshot?.sessions;
  const lineageRunning = lineageFocus !== null && sessionIsBusy(state, lineageFocus);
  const lineageSource = useMemo((): LineageSource | null => {
    if (lineageFocus === null) return null;
    const chats = (lineageSessions ?? []).filter((session) => sessionMeta[session.sessionId]?.deleted !== true).map((session) => ({
      sessionId: session.sessionId,
      title: (sessionMeta[session.sessionId]?.title ?? "").replace(/…\s*$/, "").trim() || session.objective?.trim() || "Chat",
      agentKind: session.outsideAgent ?? "agenc",
      ...(session.model !== undefined ? { model: session.model } : {}),
      running: session.sessionId === lineageFocus && lineageRunning,
      ...(session.createdAt !== undefined && Number.isFinite(Date.parse(session.createdAt)) ? { startedAt: Date.parse(session.createdAt) } : {}),
    }));
    const edges = Object.fromEntries(Object.entries(sessionMeta).flatMap(([id, meta]) => meta.lineage !== undefined ? [[id, meta.lineage]] : []));
    return { focus: lineageFocus, chats, edges };
  }, [lineageFocus, lineageSessions, sessionMeta, lineageRunning]);
  // A Core sub-agent is a session of its own (listed with a parent thread): its child view can open it as a chat.
  useEffect(() => {
    if (!timelineEnabled()) return undefined;
    registerChildSessionOpener((childSessionId) => {
      const session = stateRef.current.snapshot?.sessions.find((candidate) =>
        candidate.parentThreadId !== undefined && (candidate.agentId === childSessionId || candidate.sessionId === childSessionId));
      return session === undefined ? null : () => { closeChild(); selectSidebarSession(session); };
    });
    return () => registerChildSessionOpener(null);
  }, [selectSidebarSession]);
  const openLineage = useCallback((target: LineageOpen) => {
    if (target.kind === "job") { openLineageJob(target.jobId); return; }
    const session = stateRef.current.snapshot?.sessions.find((candidate) => candidate.sessionId === target.sessionId);
    if (session !== undefined && stateRef.current.activeSessionId !== target.sessionId) selectSidebarSession(session);
    if (target.kind === "child") openChild(target.sessionId, target.childId);
  }, [selectSidebarSession]);
  const draftSession = state.activeSessionId;
  const draftProject = activeSession?.cwd ?? selectedProjectCwd;
  const primaryAgent = activeSession?.outsideAgent ?? welcomeAgent;
  const group = useAgentRecipients({
    // Off (product decision, 2026-11-18): the same prompt to several agents only makes sense with an orchestrator that
    // splits and merges the work, and there is none yet. The code stays for when there is.
    enabled: MULTI_AGENT_SEND && timelineEnabled(), primary: primaryAgent, draftKey: draftSession ?? `welcome:${draftProject}`,
    send: async (agent, content) => {
      const openChat = draftSession && groupChats.includes(draftSession)
        ? snapshot?.sessions.find(session => groupChats.includes(session.sessionId) && (session.outsideAgent ?? "agenc") === agent)
        : undefined;
      let id = agent === primaryAgent ? draftSession : openChat?.sessionId ?? null;
      if (id === null && agent === "agenc") {
        const models = snapshot ? defaultSessionCreationModels(draftSettings, snapshot) : undefined;
        id = await createSession({ cwd: draftProject, model: models?.requested.model ?? settings.defaultModel.trim(),
          provider: models?.requested.provider ?? settings.defaultProvider.trim(), origin: "settings-default",
          permissionMode: nextPermissionRef.current ?? settings.defaultPermissionMode }, undefined, [], models?.displayed);
      } else if (id === null && agent !== "agenc") id = (await createAgentChat(agent, draftProject)).sessionId;
      if (!id || !submitOrQueue(id, content)) throw new Error(`${agent === "agenc" ? "AgenC" : agentLabel(agent)}: message could not be sent.`);
      return id;
    },
    opened: ids => {
      setGroupChats(ids);
      const current = stateRef.current.activeSessionId;
      if (current === draftSession && (current === null || !ids.includes(current))) {
        commitSessionNavigation(visitSessionNavigation(sessionNavigationRef.current, ids[0]!));
        dispatch({ type: "activate", sessionId: ids[0]! });
      }
    },
    error: text => setSessionNotice({ tone: "error", text }),
  });
  const recipients = group.recipients;
  const groupOutsideOnly = group.addressed && !group.selected.includes("agenc");
  const needsDaemon = group.addressed ? !groupOutsideOnly : activeSession?.outsideAgent === undefined;

  if (snapshot === null) {
    return <div className="app" />;
  }

  if (view === "settings") {
    return (
      <SettingsView
        initialSection={settingsSection}
        initialSetting={settingsRow}
        defaultsSaving={defaultsSaving}
        defaultsError={defaultsError}
        onRetryDefaults={() => {
          defaultsAppliedRef.current = { provider: "", model: "" };
          setDefaultsRetry(value => value + 1);
        }}
        snapshot={snapshot}
        settings={settings}
        avatarChoice={avatarChoice}
        onChangeSettings={changeSettings}
        onChangeAvatar={changeAvatar}
        onReconnect={() => window.agenc.reconnect()}
        onReloadDaemon={reloadDaemon}
        projectCwd={state.activeSessionId === null
          ? selectedProjectCwd
          : sessionMeta[state.activeSessionId]?.projectless === true
            ? null
            : snapshot.sessions.find((session) => session.sessionId === state.activeSessionId)?.cwd ?? null}
        onOpenPlugins={() => {
          setSearchOpen(false);
          setGlobalPicker(false);
          setSessionMenuAt(null);
          setManagePlugins(true);
          setView("plugins");
        }}
        openaiAuthMode={openaiAuthMode}
        openaiAuthModeKnown={openaiAuthModeKnown}
        credentialGeneration={providerCredentialGeneration}
        openaiCredentialGeneration={openaiCredentialGeneration}
        onProviderCredentialChanged={providerCredentialChanged}
        onOpenAiAuthRefresh={refreshOpenAiAuthMode}
        onBack={() => {
          setView("main");
          // Back to app by keyboard left focus on <body>. Land it where a
          // new session does, once the main view has rendered.
          window.setTimeout(() => {
            document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus();
          }, 60);
        }}
        appUpdate={appUpdate.state}
        appUpdateBusy={appUpdate.busy}
        appUpdateError={appUpdate.error}
        hasActiveWork={Object.values(busySessions(state)).some(Boolean) || (goalRun !== null && !goalRun.terminal)}
        onCheckAppUpdate={() => void appUpdate.check()}
        onDownloadAppUpdate={() => void appUpdate.download()}
        onInstallAppUpdate={() => void appUpdate.install()}
        onSetAppUpdateAutomaticChecks={(enabled) => void appUpdate.setAutomaticChecks(enabled)}
      />
    );
  }

  const {
    provider: effectiveProvider,
    model: effectiveModel,
  } = resolveDefaultSessionModel(draftSettings, snapshot);
  // One credential per provider unlocks its whole model family: the chip
  // lists the CURRENT provider's models from the catalog, with a section
  // to switch provider.
  const providerModels = catalogFor(effectiveProvider);
  const providerDefaultModel =
    snapshot.providers.find((p) => p.name === effectiveProvider)
      ?.defaultModel ?? null;
  const modelForProviderSwitch = (provider: string): string => {
    const curated = catalogFor(provider);
    if (
      provider === "openai" &&
      (!openaiAuthModeKnown || openaiAuthMode === "chatgpt")
    ) {
      return curated[0]?.model ?? "";
    }
    return (
      usableProviderDefault(
        provider,
        snapshot.providers.find((entry) => entry.name === provider)?.defaultModel,
      ) ??
      curated[0]?.model ??
      ""
    );
  };
  // Only a Core that accepts session.applyConfig.modelVerbosity can take it.
  const responseDetailDisabledReason = snapshot?.status !== "connected"
    ? "Connect to AgenC Core to change response detail."
    : snapshot.responseDetailAvailable === true
      ? undefined
      : "This AgenC Core cannot set response detail. Update AgenC Core to use it.";
  // With the timeline switch on, reply length shows only where it works: an AgenC chat on a model that takes a
  // verbosity setting (OpenAI's, per Core's model catalog) and a Core that applies it. Off, it shows as before.
  const responseDetailShown = (provider: string | null | undefined): boolean =>
    !timelineEnabled() || (snapshot?.responseDetailAvailable === true && provider === "openai");
  const composerChips = {
    ...(responseDetailShown(effectiveProvider) ? { responseDetail: {
      value: welcomeVerbosity,
      onChange: pickWelcomeVerbosity,
      ...(responseDetailDisabledReason !== undefined ? { disabledReason: responseDetailDisabledReason } : {}),
    } } : {}),
    modelValue: effectiveModel,
    providerId: effectiveProvider,
    providerName:
      PROVIDER_CATALOG.find((meta) => meta.id === effectiveProvider)?.name ??
      modelDisplay(effectiveProvider),
    effortValue: resolvedEffort(effectiveModel, effort, effectiveProvider),
    onPickEffort: pickEffort,
    speedValue: speed,
    onPickSpeed: pickSpeed,
    // No model yet (a provider picked before it has access): the chip
    // carries the provider's own name, not a guess.
    modelLabel:
      !welcomeModelUsable ? "Choose a model"
        : welcomeAgent !== "agenc" ? agentLabel(welcomeAgent)
        : modelLabelFor(effectiveProvider, effectiveModel),
    onOpenModelChoice: !welcomeModelUsable || welcomeAgent !== "agenc" ? openModelChoice : undefined,
    modelOptions:
      providerModels.length > 0
        ? // The chip lists the pinned few, not the whole provider — the
          // picker dialog is where the full catalog lives.
          composerModelsFor(settings, effectiveProvider, providerModels).map(
            (id) => ({
              value: id,
              label: modelLabelFor(effectiveProvider, id),
            }),
          )
        : providerDefaultModel !== null
          ? [
              {
                value: providerDefaultModel,
                label: modelLabelFor(
                  effectiveProvider,
                  providerDefaultModel,
                ),
              },
            ]
          : [],
    onPickModel: (value: string) =>
      pickDraftModel({ provider: effectiveProvider, model: value }),
    pinLimit: PINNED_MODEL_LIMIT,
    onTogglePin: (model: string) =>
      changeSettings(
        togglePinnedModel(
          settings,
          effectiveProvider,
          model,
          catalogFor(effectiveProvider),
        ),
      ),
    // The browser dialog's provider panel: the whole curated catalog,
    // configured ones first — the daemon's snapshot only reports
    // providers already set up, and a switcher that hides the rest
    // would have nowhere to switch to. Clouds the daemon doesn't know
    // yet wear "no key" instead of their grouping.
    providerOptions: (() => {
      const known = new Set(snapshot.providers.map((entry) => entry.name));
      // A provider counts as connected when ANY credential source can
      // feed it: the daemon config, the CLI's usable flag (env keys the
      // snapshot never mentions), or a key stored in the app's keystore.
      const connected = (meta: (typeof PROVIDER_CATALOG)[number]): boolean => {
        if (known.has(meta.id)) return true;
        const entry =
          providerTruth?.status.find((status) => status.provider === meta.id) ??
          settingsCache.providers?.find(
            (status) => status.provider === meta.id,
          );
        if (entry?.usable === true) return true;
        const envVar = entry?.keyEnvVar ?? meta.envVar;
        const stored = providerTruth?.storedKeys ?? settingsCache.storedKeys;
        return envVar !== undefined && stored.includes(envVar);
      };
      const rows = PROVIDER_CATALOG.map((meta) => ({
        value: meta.id,
        label:
          meta.name,
        kind:
          connected(meta) || meta.kind !== "cloud" ? meta.kind : "no key",
      }));
      const catalogIds = new Set(rows.map((row) => row.value));
      const extras = snapshot.providers
        .filter((entry) => !catalogIds.has(entry.name))
        .map((entry) => ({
          value: entry.name,
          label: entry.name,
          kind: "cloud",
        }));
      return [
        ...rows.filter((row) => row.kind !== "no key"),
        ...extras,
        ...rows.filter((row) => row.kind === "no key"),
      ];
    })(),
    // The provider switch must carry a model of its own: an empty model
    // keeps the previous provider's model in config, and that mixed pair
    // births agents that die on arrival.
    onPickProvider: (value: string) =>
      pickDraftModel({ provider: value, model: modelForProviderSwitch(value) }),
    permissionLabel:
      permissionLabels[pendingPermission ?? settings.defaultPermissionMode] ??
      "Permissions",
    permissionValue: pendingPermission ?? settings.defaultPermissionMode,
    permissionOptions: [...permissionOptionsFor(window.agenc.platform)],
    onPickPermission: (value: string) => {
      const mode = value as PermissionMode;
      if (timelineEnabled()) {
        nextPermissionRef.current = mode;
        setPendingPermission(mode);
      } else changeSettings({ ...settings, defaultPermissionMode: mode });
    },
    onEnforcedMode: (mode: string, on: boolean) => {
      // No session yet: hold it for the one about to be created rather
      // than rewriting the default the user chose in the chip.
      nextPermissionRef.current = on
        ? (mode as AppSettings["defaultPermissionMode"])
        : null;
      setPendingPermission(on ? (mode as AppSettings["defaultPermissionMode"]) : null);
    },
  };

  // Projects offered to new sessions. Keep this list owned by the app:
  // persisted picks plus visible, non-projectless sessions. The daemon can
  // expose sessions from other clients, which must not leak into this menu.
  const pickWorkspace = (cwd: string): void => {
    if (configuredProjectCwd("project", cwd, snapshot.homeDir) === null) {
      setCreateError(
        "Choose a project folder other than your home directory.",
      );
      return;
    }
    workspaceChoiceEpochRef.current += 1;
    setCreateError(null);
    changeSettings({
      ...settings,
      defaultCwd: cwd,
      defaultProjectMode: "project",
    });
    try {
      window.localStorage.setItem(
        "agenc-desktop:workspaces",
        JSON.stringify([...new Set([cwd, ...storedWorkspaces])].slice(0, 20)),
      );
    } catch {
      // History just will not persist.
    }
  };
  const workspaceConfig = {
    label:
      settings.defaultProjectMode === "none"
        ? "No project"
        : selectedProjectCwd.length > 0
          ? workspaceName(selectedProjectCwd)
          : "Choose a project",
    value:
      selectedProjectCwd.length > 0
        ? selectedProjectCwd
        : settings.defaultProjectMode === "none"
          ? null
          : undefined,
    options: knownWorkspaces.map((cwd) => ({
      cwd,
      name: workspaceName(cwd),
    })),
    onPick: pickWorkspace,
    onBrowse: () => {
      void window.agenc
        .pickDirectory()
        .then((dir) => {
          if (dir !== null) pickWorkspace(dir);
        })
        .catch((error: unknown) => {
          setCreateError(
            error instanceof Error ? error.message : String(error),
          );
        });
    },
    onClear: async () => {
      const epoch = ++workspaceChoiceEpochRef.current;
      const previousCwd = settings.defaultCwd;
      const previousMode = settings.defaultProjectMode;
      try {
        const cwd = await window.agenc.defaultWorkspace();
        if (workspaceChoiceEpochRef.current !== epoch) return;
        setCreateError(null);
        setSettings((current) => {
          if (
            workspaceChoiceEpochRef.current !== epoch ||
            current.defaultCwd !== previousCwd ||
            current.defaultProjectMode !== previousMode
          ) {
            return current;
          }
          const next: AppSettings = {
            ...current,
            defaultCwd: cwd,
            defaultProjectMode: "none",
          };
          saveSettings(next);
          return next;
        });
      } catch (error) {
        if (workspaceChoiceEpochRef.current !== epoch) return;
        setCreateError(
          error instanceof Error
            ? error.message
            : "The managed workspace could not be prepared.",
        );
      }
    },
  };
  /*
   * A goal run has no daemon turn of its own, so the session it narrates
   * into looked idle: the chat showed three grey lines and no sign that
   * anything was happening. It is working, and the chat says so.
   */
  const goalRunning =
    goalRun !== null &&
    !goalRun.terminal &&
    goalSessionRef.current !== null &&
    goalSessionRef.current === state.activeSessionId;
  const goalPaused = goalRun?.control?.state === "paused";
  const goalStopped = goalRun?.runtimeFailure !== undefined;
  const localModelRunning =
    localModelStep !== null &&
    localModelSessionRef.current !== null &&
    localModelSessionRef.current === state.activeSessionId;
  const running =
    (goalRunning && !goalPaused && !goalStopped) ||
    // Same reason as a goal run, and it bit harder: the local-model flow has
    // no daemon turn either, so the session looked idle while three and a half
    // gigabytes came down. It is working, and the chat says so.
    localModelRunning ||
    (activeSession?.status === "active" && !!sessionMeta[activeSession.sessionId]?.routineId) ||
    (state.activeSessionId !== null &&
      sessionIsBusy(state, state.activeSessionId));
  // The sidebar dot pulses for every session doing work — daemon turns,
  // plus the session a live goal run narrates into (it has no turn of its
  // own, but it is working all the same).
  // What a relaunch would interrupt; Settings and the sidebar card both wait for it.
  const hasActiveWork = Object.values(busySessions(state)).some(Boolean) || (goalRun !== null && !goalRun.terminal);
  const runningSessionMap = stableRecord(runningSessionsRef, {
    ...busySessions(state),
    ...Object.fromEntries(snapshot.sessions.filter(session => session.status === "active" && sessionMeta[session.sessionId]?.routineId).map(session => [session.sessionId, true])),
    ...(goalRun !== null &&
    !goalRun.terminal &&
    !goalPaused &&
    !goalStopped &&
    goalSessionRef.current !== null
      ? { [goalSessionRef.current]: true }
      : {}),
  });
  const activeProject = activeSession === null ? null
    : sidebarSessionProject(activeSession, sessionMeta[activeSession.sessionId]);
  const activeProjectSessions = activeProject === null
    ? activeSession === null ? [] : [activeSession]
    : visibleSessions.filter(session => sidebarSessionProject(session, sessionMeta[session.sessionId])?.id === activeProject.id);
  const activeProjectTaskCount = activeProjectSessions.length;
  const activeProjectActiveCount = activeProjectSessions.filter(
    (session) => runningSessionMap[session.sessionId] === true,
  ).length;

  // Questions and permission prompts belong to their session: only the
  // one on screen may pop its dialog. Everything else raises the sidebar
  // alarm — red pulse for "answer me", amber for "finished while away".
  const activePermission = state.permissions.find(
    (permission) => permission.sessionId === state.activeSessionId,
  );
  const activeConsentQueue = crossProviderConsentQueue(state.permissions, state.activeSessionId);
  // A sub-agent's request is also answerable from the Agents pane, beside
  // the lane it is holding up.
  const activeSubAgentPermissions = state.permissions.filter(
    (permission) =>
      permission.sessionId === state.activeSessionId &&
      permission.subAgent !== undefined && permission.kind !== "cross_provider_spawn",
  );
  const activeElicitation = state.elicitations.find(
    (elicitation) => elicitation.sessionId === state.activeSessionId,
  );
  const attentionNow: Record<string, "input" | "done"> = {};
  for (const [sessionId] of Object.entries(state.unseenDone)) {
    if (!delegationJobs.some(job => job.childSessionId === sessionId)) attentionNow[sessionId] = "done";
  }
  for (const pending of [...state.permissions, ...state.elicitations]) {
    if (timelineEnabled() || pending.sessionId !== state.activeSessionId) {
      attentionNow[pending.sessionId] = "input";
    }
  }
  const attentionSessions = stableRecord(attentionSessionsRef, attentionNow);

  // The ACTIVE session's chip reflects ITS provider and model, not the
  // global defaults for future sessions. The stored model wins: it is the
  // one a mid-session switch wrote, while the ref keeps the creation pick.
  const activeMeta =
    activeSession !== null
      ? sessionMetaRef.current[activeSession.sessionId]
      : undefined;
  /** The outside chat the header's terminal button opens in its CLI, with the chat look on. */
  const cliChat = timelineEnabled() && activeSession !== null && activeSession.outsideAgent !== undefined
    && !activeSession.outsideAgent.startsWith("acp:") && activeSession.outsideChat?.hasConversation === true
    && activeSession.outsideChat.openInCli !== true && !running
    ? { sessionId: activeSession.sessionId, agent: activeSession.outsideAgent } : null;
  const reportedSessionModel = (sessionId: string): ResolvedDefaultSessionModel | undefined => {
    const accounting = state.usageAccounting[sessionId];
    const calls = accounting === undefined ? [] : lastSessionTurnModels(accounting);
    const first = calls[0];
    if (first && calls.every(call => call.model === first.model && call.provider === first.provider)) return first;
    const usage = state.usage[sessionId];
    return usage?.contextModel && usage.contextProvider ? { model: usage.contextModel, provider: usage.contextProvider } : undefined;
  };
  const { model: activeModelName, provider: activeProviderName } =
    resolveActiveSessionModel({
      stored: activeSession === null ? undefined : sessionMeta[activeSession.sessionId],
      created: activeMeta,
      session: activeSession,
      reported: activeSession === null ? undefined : reportedSessionModel(activeSession.sessionId),
      defaults: coreDraftUsable ? { model: effectiveModel, provider: effectiveProvider } : { model: "", provider: "" },
    });
  // A session already sitting on a model nobody is offered any more answers
  // with silence or a refusal. Say why, offer the model to go on with, and
  // leave the line up until the chat runs on another one.
  const activeUnoffered = activeModelName === null ? null : unofferedModel(activeModelName, activeProviderName, modelForProviderSwitch);
  const unreachableModelNotice = activeUnoffered === null ? null : {
    tone: "error" as const,
    text: activeUnoffered.use === undefined ? `${activeUnoffered.text} Pick another model.` : activeUnoffered.text,
    ...(activeUnoffered.use !== undefined && activeSession !== null ? { action: {
      label: `Use ${activeUnoffered.use.label}`,
      run: () => switchSessionModel(activeSession.sessionId, activeProviderName, activeUnoffered.use!.model),
    } } : {}),
  };
  const sessionFamily = catalogFor(activeProviderName);
  // Core reports a session's mode once it has taken a turn. This flow never
  // takes one, so without the local fallback its chip read "permissions
  // unknown" for a session that was created with an explicit mode.
  const knownSessionPermission =
    activeSessionPermission(activeSession, (timelineEnabled() ? pendingPermission : null) ?? settings.defaultPermissionMode) ??
    (activeSession === null
      ? undefined
      : sessionMeta[activeSession.sessionId]?.permissionMode);
  const sessionPermission = knownSessionPermission ?? "default";
  const { responseDetail: welcomeResponseDetail, ...composerChipsRest } = composerChips;
  const sessionChips = {
    ...composerChipsRest,
    // This conversation's own level; the welcome value never leaks in.
    ...(activeSession === null
      ? (welcomeResponseDetail !== undefined ? { responseDetail: welcomeResponseDetail } : {})
      : (!timelineEnabled() || activeSession.outsideAgent === undefined) && responseDetailShown(activeProviderName)
        ? { responseDetail: {
          value: sessionVerbosity.values.get(activeSession.sessionId) ?? null,
          onChange: (value: SessionVerbosity) => sessionVerbosity.pick(activeSession.sessionId, value),
          ...(responseDetailDisabledReason !== undefined ? { disabledReason: responseDetailDisabledReason } : {}),
        } }
        : {}),
    effortValue: activeSession === null ? null : sessionEffort.resolve(activeSession.sessionId, activeModelName, activeProviderName),
    onPickEffort: (value: string) => {
      if (activeSession === null) return;
      sessionEffort.pick(activeSession.sessionId, value);
      changeSessionMeta(activeSession.sessionId, { reasoningEffort: value });
    },
    // The pill renders from modelValue, not modelLabel — leaving the
    // global value here made every session wear the welcome default.
    modelValue: activeModelName ?? "",
    onOpenModelChoice: activeModelName === null && activeSession !== null
      ? () => setModelChoiceRequest({ sessionId: activeSession.sessionId }) : undefined,
    providerId: activeProviderName,
    providerName:
      PROVIDER_CATALOG.find((meta) => meta.id === activeProviderName)?.name ??
      modelDisplay(activeProviderName),
    permissionValue: knownSessionPermission ?? "",
    permissionLabel: knownSessionPermission === undefined ? "Permissions" : permissionLabels[knownSessionPermission] ?? "Permissions",
    modelLabel:
      activeModelName !== null
        ? modelLabelFor(activeProviderName, activeModelName)
        : "Choose a model",
    modelOptions:
      sessionFamily.length > 0
        ? composerModelsFor(settings, activeProviderName, sessionFamily).map(
            (id) => ({
              value: id,
              label: modelLabelFor(activeProviderName, id),
            }),
          )
        : composerChips.modelOptions,
    // Pins follow the SESSION's provider, which can differ from the
    // default the welcome chip pins against.
    onTogglePin: (model: string) =>
      changeSettings(
        togglePinnedModel(settings, activeProviderName, model, sessionFamily),
      ),
    // Inside a session the pick switches THIS session, live. The global
    // default for new sessions is only touched from the welcome view.
    ...(activeSession !== null
      ? {
          onPickModel: (value: string) =>
            switchSessionModel(
              activeSession.sessionId,
              activeProviderName,
              value,
            ),
          onPickPermission: (value: string) =>
            switchSessionPermission(
              activeSession.sessionId,
              value as AppSettings["defaultPermissionMode"],
            ),
          onEnforcedMode: (mode: string, on: boolean) =>
            switchSessionPermission(
              activeSession.sessionId,
              (on
                ? mode
                : settings.defaultPermissionMode) as AppSettings["defaultPermissionMode"],
            ),
          // Provider switch from the browser's panel: this session moves
          // to the new provider on its default (or first curated) model.
          onPickProvider: (value: string) => {
            const target = modelForProviderSwitch(value);
            if (target.length > 0)
              switchSessionModel(activeSession.sessionId, value, target);
          },
        }
      : {}),
  };

  // Render-time rows for the global picker (state lives above the early
  // returns; only the derivations belong here, next to the chip configs).
  const activeChips = activeSession !== null ? sessionChips : composerChips;
  const gpMeta = PROVIDER_CATALOG.find(
    (meta) => meta.id === activeChips.providerId,
  );
  const gpUrl = gpMeta?.listModelsUrl ?? gpMeta?.localUrl ?? null;
  // The browse dialog lists the provider's WHOLE catalog — it is where
  // the chip's seven are chosen from, so deriving it from the chip would
  // leave nothing to choose.
  const gpCurated: readonly PickerModel[] = catalogFor(
    activeChips.providerId ?? effectiveProvider,
  ).map((entry) => ({
    id: entry.model,
    label: entry.label,
    contextWindow: entry.contextWindow,
  }));
  const gpModels: readonly PickerModel[] = modelsForPicker({
    providerId: activeChips.providerId,
    curated: gpCurated,
    discovered: gpLiveFor === activeChips.providerId ? gpLive : [],
    discoveredDetails: gpLiveDetails,
    discoveryCurrent: gpLiveFor === activeChips.providerId,
  });
  const routineDefault = resolveDefaultSessionModel(settings, snapshot);
  const routineStatus = providerTruth?.status ?? settingsCache.providers ?? undefined;
  const routineDefaultModel = usableCoreModel(routineDefault, routineStatus, localModelInventory, !!settings.defaultProvider)
    ? routineDefault : null;
  const routineProviders = new Set((routineStatus ?? []).filter(entry => entry.usable).map(entry => entry.provider));
  for (const [provider, models] of Object.entries(localModelInventory ?? {})) {
    if (models.length > 0) routineProviders.add(provider);
  }
  if (routineDefaultModel) routineProviders.add(routineDefaultModel.provider);
  const routineModels = view !== "routines" && !choiceOpen ? [] : [...routineProviders].flatMap(provider => {
    const meta = PROVIDER_CATALOG.find(entry => entry.id === provider);
    const local = LOCAL_MODEL_PROVIDERS.some(entry => entry.id === provider);
    const discovered = local ? localModelInventory?.[provider] ?? [] : gpLiveFor === provider ? pickableModels(provider, gpLive, gpLiveDetails) : [];
    const curated = local ? [] : catalogFor(provider).map(entry => ({ id: entry.model, label: entry.label }));
    const models = modelsForPicker({
      providerId: provider, curated, discovered, discoveryCurrent: local || gpLiveFor === provider,
    });
    const configuredModel = routineStatus?.find(entry => entry.provider === provider)?.model ??
      snapshot.providers.find(entry => entry.name === provider)?.defaultModel;
    const fallback = routineDefaultModel?.provider === provider ? routineDefaultModel.model : configuredModel;
    const rows = fallback && !local && !models.some(entry => entry.id === fallback)
      ? [{ id: fallback, label: modelLabelFor(provider, fallback) }, ...models] : models;
    return rows.map(model => ({ provider, model: model.id, label: `${model.label} · ${meta?.name ?? provider}` }));
  });
  const chooseCloudModel = async (provider: string, method: "key" | "x"): Promise<string> => {
    providerCredentialChanged();
    const meta = PROVIDER_CATALOG.find(entry => entry.id === provider);
    const status = await window.agenc.providerStatus();
    const storedKeys = await window.agenc.providerKeys();
    setProviderTruth({ status, storedKeys });
    const entry = status.find(row => row.provider === provider);
    const configured = entry?.model;
    if (method === "key" && meta?.listModelsUrl) {
      const probe = await readLiveModels(provider, meta.listModelsUrl, entry?.keyEnvVar ?? meta.envVar).catch(() => null);
      const offered = probe?.ok ? pickableModels(provider, probe.models, probe.details) : null;
      if (offered) return configured && offered.includes(configured) ? configured : offered[0] ?? "";
    }
    if (entry?.usable === false) return "";
    return usableProviderDefault(provider, configured) ?? modelsForProvider(provider)[0]?.model ?? "";
  };

  const activeTranscript =
    activeSession === null
      ? []
      : transcriptForSession(state, activeSession.sessionId);
  const activeUsage =
    activeSession === null
      ? null
      : state.usage[activeSession.sessionId] ?? null;
  // Live measurements are keyed by the model that ran; a daemon-default
  // session resolves that identity from the runtime's last usage report.
  const activeContextIdentity = resolveContextIdentity(activeModelName, activeProviderName, activeUsage);
  const activeMeasurement = activeSession === null || activeContextIdentity.model === null || activeContextIdentity.provider === null
    ? undefined
    : matchContextMeasurement(state.liveContext[activeSession.sessionId], activeContextIdentity.provider, activeContextIdentity.model);
  const activeAccounting = activeSession === null ? undefined : state.usageAccounting[activeSession.sessionId];
  const lastTurnModels = activeAccounting === undefined ? [] : lastSessionTurnModels(activeAccounting)
    .map(row => `${modelLabelFor(row.provider, row.model)} (${row.provider})`);
  let liveOutputTokens = 0;
  if (running) {
    for (let index = activeTranscript.length - 1; index >= 0; index -= 1) {
      const item = activeTranscript[index];
      if (item?.kind === "assistant") {
        liveOutputTokens = Math.round(item.text.length / 4);
        break;
      }
    }
  }
  // Restored Goal items are appended after chat history, so prefer the saved
  // interaction type to keep subsequent ordinary chat costs visible on reload.
  const goalContext = goalRunning || composerModeKeys.includes("goal") || activeSession?.goalRunSession === true ||
    sessionLastInteractionIsGoal(activeSession === null ? undefined : sessionMeta[activeSession.sessionId], activeTranscript);
  const sessionContextPanel =
    activeSession !== null && sessionContextMode !== "closed" ? (
      <TokenCorePanel
        key={activeSession.sessionId}
        {...(timelineEnabled() && activeSession.outsideAgent !== undefined ? outsideContextProps(activeSession.outsideAgent, activeSession.outsideChat) : {
          model: activeModelName,
          provider: activeProviderName,
          modelLabel: activeModelName === null ? "Unknown model" : modelLabelFor(activeProviderName, activeModelName),
          providerLabel: PROVIDER_CATALOG.find(provider => provider.id === activeProviderName)?.name ?? activeProviderName,
        })}
        reportedContextTokens={activeMeasurement === undefined || activeMeasurement.estimated ? null : measuredContextTokens(activeMeasurement)}
        lastTurnModels={lastTurnModels}
        sessionId={activeSession.sessionId}
        connectionGeneration={state.connectionGeneration}
        showCost={settings.showCostInGoals || !goalContext}
        lastUsage={activeUsage}
        spend={state.sessionSpend[activeSession.sessionId] ?? null}
        running={running}
        liveOutputTokens={liveOutputTokens}
        onUsageSnapshot={(sessionId, usage, connectionGeneration) => dispatch({ type: "usage", sessionId, usage, connectionGeneration })}
        pinned={sessionContextMode === "docked"}
        onTogglePinned={toggleSessionContextPinned}
        onOpenActivity={openSessionContextActivity}
        onClose={closeSessionContext}
      />
    ) : null;

  /** The one screen where the three cards are offered. With the timeline switch on, the home offers none. */
  const showingLocalModelChat = activeSession === null && localModelChat !== null;
  const showingModelChoice =
    offerModelChoice && !modelChoiceTaken && activeSession === null && !showingLocalModelChat && !timelineEnabled();

  const railCollapsed =
    (compactRail ? !compactRailOpen : sidebarHidden) || (showingModelChoice && welcomeRailCollapsed);
  railCollapsedRef.current = railCollapsed;
  const showShellSidebarReveal = railCollapsed;
  // The update indicator sits in the sidebar's profile bar; while the sidebar
  // is hidden the button that brings it back carries the update instead.
  const sidebarRevealAttention = showAppUpdateIndicator(appUpdate.state)
    ? { label: appUpdateIndicatorLabel(appUpdate.state), tone: appUpdate.state?.status === "error" ? "error" as const : "accent" as const }
    : null;
  const usesIntegratedTopbar =
    window.agenc.platform === "darwin" || window.agenc.platform === "linux" || window.agenc.platform === "win32";
  const showsSessionHeader =
    view === "main" && (activeSession !== null || pendingStart !== null);
  // While a pane column is open it reaches the window top, so on frameless
  // platforms the window controls move to its first header row. The pane
  // toggles stay at the end of the chat topbar, just outside the column.
  const paneHeaderHostsWindowControls = view === "main" && sideOpen;
  const gitPanelCwd = timelineEnabled() && view === "main" ? activeSession?.cwd ?? "" : "";
  const showGitPanel = (open: boolean) => {
    if (open) {
      setSessionContextMode(mode => mode === "docked" ? "closed" : mode);
      setTerminalOpen(false);
      setAgentsOpen(false);
      if (browserState.visible) void window.agenc.browserShow(false);
      setLineageOpen(false);
    }
    setGitPanelOpen(open);
  };
  // With the timeline switch the pane tools are icon-only and each label shows as the
  // button's tooltip (look/frame.css), so the native title would only repeat it.
  const paneTooltips = timelineEnabled();
  // The switch also gives the header the look's own icon set (HeaderIcons.tsx).
  const headerIcons = timelineEnabled();
  const paneToggleButtons = (
    <div className="topbar-pane-tools" role={headerIcons ? "group" : undefined} aria-label="Pane controls">
      <LineageToggle source={lineageSource} open={lineageOpen} onToggle={() => {
        const next = !lineageOpen;
        if (next) setGitPanelOpen(false);
        setLineageOpen(next);
      }} />
      {gitPanelCwd !== "" && (
        <button
          type="button"
          className={`icon-btn git-panel-toggle ${gitPanelOpen ? "on" : ""}`}
          aria-label={gitPanelOpen ? "Close the git panel" : "Open the git panel"}
          aria-pressed={gitPanelOpen} aria-controls="chat-git-pane"
          onClick={() => showGitPanel(!gitPanelOpen)}
        >
          <HeaderIcon name="git" /><span className="pane-name">Git</span>
        </button>
      )}
      {isWhisperAvailable() && (
        <button
          type="button"
          className={`icon-btn whisper-mode-toggle ${whisper.enabled || whisperPreparing ? "on" : ""}`}
          title={paneTooltips ? undefined : whisperPreparing || whisper.starting ? "Cancel Whisper startup" : whisper.enabled ? "Turn off Whisper" : isWhisperPreview() ? "Turn on Whisper preview" : "Turn on Whisper. Send after a pause."}
          aria-label="Whisper mode"
          aria-pressed={whisper.enabled || whisperPreparing}
          aria-busy={whisperPreparing}
          onClick={toggleWhisper}
        >
          {headerIcons ? <HeaderIcon name="whisper" /> : <WhisperIcon size={17} />}{timelineEnabled() && <span className="pane-name">Whisper</span>}
        </button>
      )}
      <button
        className={`icon-btn ${terminalOpen ? "on" : ""}`}
        type="button"
        title={paneTooltips ? undefined : terminalOpen ? "Close the terminal" : "Open a terminal"}
        aria-label={terminalOpen ? "Close the terminal" : cliChat !== null ? `Open in ${agentLabel(cliChat.agent)}` : "Open a terminal"}
        aria-pressed={terminalOpen} aria-controls={headerIcons ? "chat-terminal-pane" : undefined}
        onClick={() => {
          // The chat look (product decision, 2026-11-18): for an outside agent's chat this button continues the
          // conversation in the CLI's own screen, which opens as a tab in this terminal pane.
          if (!terminalOpen && cliChat !== null) {
            setSessionContextMode("closed");
            void window.agenc.outsideChatOpenCli(cliChat.sessionId).then(result => { if (!result.ok) setTerminalOpen(true); },
              () => setTerminalOpen(true));
            return;
          }
          const next = !terminalOpen;
          if (next) setSessionContextMode("closed");
          setTerminalOpen(next);
        }}
      >
        {headerIcons ? <HeaderIcon name="terminal" /> : (
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <rect
              x="1.8"
              y="2.6"
              width="12.4"
              height="10.8"
              rx="2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
            />
            <path
              d="m4.6 6.2 2.2 1.9-2.2 1.9M8.6 10.4h3"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}{timelineEnabled() && <span className="pane-name">Terminal</span>}
      </button>
      <button
        className={`icon-btn ${browserState.visible ? "on" : ""}`}
        type="button"
        title={paneTooltips ? undefined : browserState.visible ? "Close the browser" : "Open the browser"}
        aria-label={
          browserState.visible ? "Close the browser" : "Open the browser"
        }
        aria-pressed={browserState.visible} aria-controls={headerIcons ? "chat-browser-pane" : undefined}
        onClick={() => {
          const next = !browserState.visible;
          if (next) setSessionContextMode("closed");
          void window.agenc.browserShow(next);
        }}
      >
        {headerIcons ? <HeaderIcon name="browser" /> : (
          <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
            <circle
              cx="8"
              cy="8"
              r="6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
            />
            <ellipse
              cx="8"
              cy="8"
              rx="2.6"
              ry="6"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.3"
            />
            <path
              d="M2.3 6.2h11.4M2.3 9.8h11.4"
              stroke="currentColor"
              strokeWidth="1.3"
            />
          </svg>
        )}{timelineEnabled() && <span className="pane-name">Browser</span>}
      </button>
    </div>
  );

  // The bridge KEEPS closed daemon sessions, so a cold-resumable one is not
  // lost from the sidebar; deleted rows are hidden here instead. Also
  // hidden: archived, and sessions foreign to this app (agent fleets running
  // against the same daemon spam the listing) — ours are the ones created
  // this run or carrying local metadata (auto-titled on first prompt).
  const visibleSessionNotice = sessionNotice?.sessionId !== undefined &&
    sessionNotice.sessionId !== state.activeSessionId ? null : sessionNotice;
  const chatTabOrder = timelineEnabled();
  // The same folder Settings hands its Telegram agents dialog.
  const activeProjectCwd = state.activeSessionId === null
    ? selectedProjectCwd
    : sessionMeta[state.activeSessionId]?.projectless === true
      ? null
      : snapshot.sessions.find((session) => session.sessionId === state.activeSessionId)?.cwd ?? null;
  const sidebar = (
      <Sidebar
        collapsed={railCollapsed}
        status={snapshot.status}
        sessions={visibleSessions}
        activeSessionId={view === "main" ? state.activeSessionId : null}
        personName={settings.personName}
        appUpdate={appUpdate.state}
        appUpdateBusy={appUpdate.busy}
        hasActiveWork={hasActiveWork}
        onOpenUpdates={openUpdatesSettings}
        onRelaunchToUpdate={relaunchToUpdate}
        onOpenUpdateDownloadPage={openUpdateDownloadPage}
        onOpenSettings={openSidebarSettings}
        avatarImage={avatarSrc(avatarChoice)}
        sessionMeta={sessionMeta}
        runningSessions={runningSessionMap}
        attentionSessions={attentionSessions}
        knownWorkspaces={sidebarWorkspaces}
        archivedSessions={archivedSessions}
        archiveNotice={railCollapsed ? null : archiveNotice}
        onMetaChange={changeFromMenu}
        onForkSession={forkSession}
        projectCwd={activeProjectCwd}
        pluginsActive={view === "plugins"}
        routinesActive={view === "routines"}
        onOpenRoutines={openRoutinesView}
        onOpenPlugins={openPluginsView}
        marketActive={view === "market"}
        marketWaiting={waitingCount(marketApprovals, Date.now())}
        onOpenMarket={openMarketView}
        onSelectSession={selectSidebarSession}
        onTerminateSession={terminateSession}
        onNewSession={newSidebarSession}
        onNewSessionIn={newSessionIn}
        onProjectFocused={focusSidebarProject}
        onToggleSidebar={toggleSidebar}
        showWindowNavigation={!sidebarHidden}
        canGoBack={canNavigateBack}
        canGoForward={canNavigateForward}
        onGoBack={goBackChat}
        onGoForward={goForwardChat}
        searchActive={searchOpen}
        onOpenSearch={openSearch}
        onReconnect={retryConnection}
      />
  );
  return (
    <ModifiedSend.Provider value={settings.modifiedSend}>
    <MarketChatCardsContext.Provider value={marketChatCards}>
    <div className={`app ${railCollapsed ? "sidebar-hidden" : ""}`}>
      {!chatTabOrder && sidebar}
      {/* The chat header menu can archive while the rail is inert. */}
      {railCollapsed && archiveNotice}
      {noticesOpen && <OpenSourceNoticesDialog onClose={closeNotices} />}
      {searchOpen && (
        <SearchPalette
          sessions={navigableSessions}
          {...(searchModels ? { models: gpModels, onPickModel: activeChips.onPickModel } : {})}
          sessionMeta={sessionMeta}
          onPick={(session) => {
            setView("main");
            visitSession(session);
          }}
          onClose={() => setSearchOpen(false)}
        />
      )}
      <AppShortcuts settings={settings} />
      {globalPicker && !(activeSession && sessionMeta[activeSession.sessionId]?.routineId) && (
        <ModelPickerDialog
          providerName={activeChips.providerName}
          providerId={activeChips.providerId}
          providers={activeChips.providerOptions.map((option) => ({
            id: option.value,
            name: option.label,
            ...(option.kind !== undefined ? { kind: option.kind } : {}),
          }))}
          onPickProvider={activeChips.onPickProvider}
          models={gpModels}
          allowCustom={
            !providerHasAuthoritativeModelDiscovery(activeChips.providerId)
          }
          current={activeChips.modelValue}
          refreshing={gpProbing}
          {...(gpUrl !== null && activeChips.providerId !== undefined
            ? {
                onRefresh: () => {
                  const id = activeChips.providerId;
                  if (id !== undefined) void gpProbeFor(id);
                },
              }
            : {})}
          onPick={activeChips.onPickModel}
          pinned={activeChips.modelOptions.map((option) => option.value)}
          pinLimit={PINNED_MODEL_LIMIT}
          onTogglePin={(model) => {
            const provider = activeChips.providerId ?? effectiveProvider;
            changeSettings(
              togglePinnedModel(
                settings,
                provider,
                model,
                catalogFor(provider),
              ),
            );
          }}
          onClose={() => setGlobalPicker(false)}
        />
      )}
      <main className="main">
        <div className="main-column">
        {showShellSidebarReveal && !usesIntegratedTopbar && (
          <>
            <SidebarReveal className="sidebar-reveal" onClick={toggleSidebar} attention={sidebarRevealAttention} />
            <ChatNavigationControls
              className="topbar-chat-navigation"
              canGoBack={canNavigateBack}
              canGoForward={canNavigateForward}
              onGoBack={() => navigateChatHistory("back")}
              onGoForward={() => navigateChatHistory("forward")}
            />
          </>
        )}
        {/* Shared application navigation. Linux and Windows are frameless and
            add renderer-owned window controls at the end of this row. */}
        {usesIntegratedTopbar && (
          <div
            className={`topbar${showsSessionHeader ? " session-topbar" : ""}`}
          >
            {showShellSidebarReveal && (
              <>
                <SidebarReveal
                  className="sidebar-reveal"
                  onClick={toggleSidebar}
                  attention={sidebarRevealAttention}
                />
                <ChatNavigationControls
                  className="topbar-chat-navigation"
                  canGoBack={canNavigateBack}
                  canGoForward={canNavigateForward}
                  onGoBack={() => navigateChatHistory("back")}
                  onGoForward={() => navigateChatHistory("forward")}
                />
              </>
            )}
            {view === "main" && (
              <div
                className="topbar-session-slot"
                ref={setSessionHeaderHost}
              />
            )}
            {view === "main" && paneToggleButtons}
            {usesRendererWindowControls(window.agenc.platform) && !paneHeaderHostsWindowControls && <WindowControls />}
          </div>
        )}
        {view === "plugins" ? (
          <section className="panel plugin-workspace-panel" aria-label="Plugins workspace">
            <div className="plugin-workspace-scroll">
              <PluginsSurface key={String(managePlugins)} initialManagerTab={managePlugins ? "mcps" : null} homeDir={snapshot?.homeDir ?? ""} />
            </div>
          </section>
        ) : view === "routines" ? (
          <section className="panel routines-workspace-panel" aria-label="Routines workspace">
            <RoutinesPane
              cwd={settings.defaultCwd}
              models={routineModels}
              defaultModel={routineDefaultModel}
              outsideDefault={settings.defaultAgent !== "agenc"}
              onChooseModel={() => setModelChoiceRequest("routine")}
              initialEditor={routineEditorRef.current}
              onEditorChange={preserveRoutineEditor}
              listRequest={routinesListRequest}
              notificationsEnabled={settings.notifications}
              onOpenSession={openRoutineSession}
            />
          </section>
        ) : view === "market" ? (
          <section className="panel market-workspace-panel" aria-label="Market workspace">
            <MarketBoundary what="Market">
              <MarketPane projects={knownWorkspaces.map((cwd) => ({ name: workspaceName(cwd), path: cwd }))} />
            </MarketBoundary>
          </section>
        ) : (
        <DiffReviewProvider sessionId={gitPanelCwd ? activeSession?.sessionId : undefined}
          onSend={message => !!activeSession && (activeSession.outsideAgent !== undefined || !daemonOffline)
            && activeSession.outsideChat?.openInCli !== true && !state.sessions[activeSession.sessionId]?.notContinuable
            && state.sessions[activeSession.sessionId]?.closedByCore !== true
            && submitOrQueue(activeSession.sessionId, message)}
          onReview={() => showGitPanel(true)}>
        <div
          className={`work-row${
            sessionContextMode === "docked" ? " context-docked" : ""
          }`}
        >
        <section className="panel">
          {activeSession && groupChats.length > 1 && groupChats.includes(activeSession.sessionId) &&
            <div className="agent-chat-heading"><RecipientMarks agent={primaryAgent} />
              {primaryAgent === "agenc" ? "AgenC" : agentLabel(primaryAgent)}</div>}
          {!usesIntegratedTopbar && (
            <div className="panel-tools">
              {paneToggleButtons}
            </div>
          )}
          {updateInstalling !== null ? (
            <div className="offline-banner update-installing-banner" role="status">
              {updateInstalling}
            </div>
          ) : daemonOffline && (!timelineEnabled() || needsDaemon) && (
            <div className="offline-banner">
              Daemon offline: sessions keep their transcript; reconnect to
              continue.
              <button className="retry" onClick={retryConnection}>
                Reconnect
              </button>
            </div>
          )}
          {activeSession === null && pendingStart !== null ? (
            /* The session is being created: the message is already on
               screen and the agent reads as thinking. Real events take
               over within a couple of seconds.

               The composer keeps its chips through that gap. Without them
               the model name, the effort dial and the permission chip blink
               out for a second or two the moment the first message is sent
               — the input looks like it lost its settings at the exact
               moment the user is watching it. The session does not exist
               yet, so these are the same chips the welcome screen was
               already showing. */
            <SessionView
              {...(timelineEnabled() ? { askActions: { permission: respondPermission, question: respondElicitation } } : {})}
              linkPreviews={settings.linkPreviews && linkPreviewsReady}
              showCostInGoals={settings.showCostInGoals}
              headerHost={usesIntegratedTopbar ? sessionHeaderHost : undefined}
              onOpenModelPicker={timelineEnabled() ? openGlobalModelPicker : () => setGlobalPicker(true)}
              {...(timelineEnabled() ? { onReloadChat: (id: string) => { void hydrateSessionRef.current?.(id, true); } } : {})}
              session={{ sessionId: pendingStart.id, cwd: pendingStart.cwd }}
              items={transcriptForSession(state, pendingStart.id)}
              running
              composerChips={activeChips}
              composerModes={composerModeKeys}
              composerRuntimeModes={composerRuntimeModeKeys}
              onComposerModesChange={setComposerModeKeys}
              model={activeModelName}
              turnStartedAt={Date.now()}
              daemonOffline={false}
              queued={[]}
              onQueueSteer={() => {}}
              onQueueEdit={() => {}}
              onQueueRemove={() => {}}
              onQueueSideChat={() => {}}
              onQueueDisable={() => {}}
              onQueueReorder={() => {}}
              onSend={() => false}
              onContinue={() => false}
              onRetry={() => false}
              onStop={() => {}}
            />
          ) : showingLocalModelChat ? (
            <SessionView
              {...(timelineEnabled() ? { askActions: { permission: respondPermission, question: respondElicitation } } : {})}
              linkPreviews={settings.linkPreviews && linkPreviewsReady}
              showCostInGoals={settings.showCostInGoals}
              headerHost={null}
              session={{ sessionId: localModelChat.id }}
              items={localModelChat.items}
              running={localModelStep !== null}
              model={null}
              {...(localModelStartedAt !== null ? { turnStartedAt: localModelStartedAt } : {})}
              {...(localModelStep !== null ? { ticker: { label: localModelStep, tokens: 0, asVerb: true } } : {})}
              daemonOffline={false}
              recoverEmptyTurns={false}
              composerDisabledReason={modelChoiceBusy === "local"
                ? "setting up your local model ..."
                : "choose a local model to start chatting"}
              composerAccessory={modelChoiceBusy === null ? (
                <div className="session-notice info" aria-label="Local model setup actions">
                  <button className="btn-secondary" onClick={() => {
                    void startLocalModelSetup().then(completed => { if (completed) settleModelChoice(); });
                  }}>Retry setup</button>
                  <button className="btn-secondary" onClick={() => setLocalModelChat(null)}>Back to setup</button>
                </div>
              ) : undefined}
              queued={[]}
              onQueueSteer={() => {}}
              onQueueEdit={() => {}}
              onQueueRemove={() => {}}
              onQueueSideChat={() => {}}
              onQueueDisable={() => {}}
              onQueueReorder={() => {}}
              onSend={() => false}
              onContinue={() => false}
              onRetry={() => false}
              onStop={() => cancelLocalModelSetupRef.current?.()}
            />
          ) : activeSession === null ? (
            <>
              <EmptyState
                {...(showingModelChoice
                  ? {
                      // The cycling line takes the tagline's place rather than
                      // sitting under the cards: one headline per screen.
                      tagline: <CyclingDescription paused={modelChoiceBusy !== null} />,
                    }
                  : { personName: settings.personName })}
                below={
                  showingModelChoice ? (
                    <>
                      <WelcomeCards
                        busyCard={modelChoiceBusy}
                        onChoose={(id) => {
                          if (id === "key") {
                            // Straight to where a key is entered.
                            settleModelChoice();
                            setSettingsSection("providers");
                            setView("settings");
                            return;
                          }
                          void startLocalModelSetup().then((completed) => {
                            if (completed) settleModelChoice();
                          });
                        }}
                      />
                    </>
                  ) : undefined
                }
              />
              <WhisperRecovery />
              <WhisperModelNote welcome onStartListening={toggleComposerWhisper} />
              {/* A session that died drops the user back here, so the
                  reason has to be readable here too. */}
              {visibleSessionNotice !== null && (
                <div className={`session-notice welcome-notice ${visibleSessionNotice.tone}`}>
                  <span className="session-notice-text" role={headerIcons ? visibleSessionNotice.tone === "error" ? "alert" : "status" : undefined}>{visibleSessionNotice.text}</span>
                  <button
                    className="btn-secondary"
                    onClick={() => setSessionNotice(null)}
                  >
                    Dismiss
                  </button>
                </div>
              )}
              {signInHarness !== undefined && <AgentSignInLine harness={signInHarness} welcome />}
              <Composer
                workspaceAccessory={timelineEnabled() && (
                  <WorktreeStartToggle cwd={settings.defaultProjectMode === "none" ? "" : settings.defaultCwd} on={worktreeNext} onChange={setWorktreeNext} />
                )}
                running={creating || whisperPreparing}
                whisperAvailable={isWhisperAvailable()}
                whisperPreparing={whisperPreparing}
                onToggleWhisper={toggleComposerWhisper}
                onDraftChange={rememberWelcomeDraft}
                {...(welcomeDraftKept !== null ? { draftTransfer: { id: welcomeDraftKept, draft: welcomeDraftRef.current } } : {})}
                onFocus={prepareNewChat}
                disabled={daemonOffline && welcomeAgent === "agenc" && !groupOutsideOnly}
                {...offlineComposerMessage}
                clearOnSend={false}
                chips={composerChips}
                modelSeesImages={catalogVision(
                  effectiveModel,
                  effectiveProvider,
                )}
                modes={homeModes}
                onModesChange={setHomeModes}
                {...(browserContext !== null ? { inject: browserContext } : {})}
                onInjectConsumed={() => setBrowserContext(null)}
                workspace={workspaceConfig}
                {...(settings.defaultProjectMode === "project" && !selectedProjectCwd
                  ? { messageHint: "Choose a project to start." } : {})}
                // The person's own agents are offered with or without a project: with none ("" here), an agent's chat
                // works in a private folder Desktop makes for it.
                agentPicker={{
                  cwd: selectedProjectCwd, active: welcomeAgent, hasMessages: false, ...(recipients ? { recipients } : {}),
                  onPick: (agent: ChatAgent) => pickChatAgent(agent, selectedProjectCwd),
                }}
                onSend={(content, imageAttachments) => {
                  if (whisperPreparationRef.current !== null) return false;
                  if (group.addressed) return group.sendGroup(content, imageAttachments);
                  void quickStart(content, imageAttachments);
                  return welcomeModelUsable && (settings.defaultProjectMode === "none" || !!selectedProjectCwd);
                }}
                onStop={cancelWhisperPreparation}
              />
              {createError !== null && (
                <QuickStartError
                  error={createError}
                  onDismiss={() => setCreateError(null)}
                />
              )}
            </>
          ) : (
            <SessionView
              {...(timelineEnabled() ? { askActions: { permission: respondPermission, question: respondElicitation } } : {})}
              linkPreviews={settings.linkPreviews && linkPreviewsReady}
              showCostInGoals={settings.showCostInGoals}
              headerHost={usesIntegratedTopbar ? sessionHeaderHost : undefined}
              readOnly={!!sessionMeta[activeSession.sessionId]?.routineId}
              {...(state.sessions[activeSession.sessionId]?.notContinuable === true
                || state.sessions[activeSession.sessionId]?.closedByCore === true
                ? { composerDisabledReason: CHAT_NOT_CONTINUABLE }
                : daemonOffline && updateInstalling !== null ? { composerDisabledReason: updateInstalling } : {})}
              {...(agentSignInLine !== null ? { composerAccessory: agentSignInLine } : {})}
              {...(activeSession.outsideAgent !== undefined && activeSession.outsideChat?.openInCli === true ? {
                composerDisabledReason: activeSession.outsideChat.signingIn ? "Signing in" : outsideCliOpenText(activeSession.outsideAgent),
                ...(activeSession.outsideChat.signingIn ? {} : { composerAccessory: <OutsideCliBanner sessionId={activeSession.sessionId} harness={activeSession.outsideAgent} /> }),
              } : {})}
              {...(activeSession.outsideAgent !== undefined ? { outsideControls: {
                ...(activeSession.outsideChat?.openInCli === true ? { paused: activeSession.outsideChat.signingIn ? "Signing in" : outsideCliOpenText(activeSession.outsideAgent) } : {}),
                // The mark of the agent's own commands for the composer's "/" (the chat look); absent until it listed them.
                ...(timelineEnabled() ? { commandsSeq: activeSession.outsideChat?.commandsSeq } : {}),
                // The chat look: the composer draws what this agent's permissions can be (OutsidePermissionChoices).
                ...(timelineEnabled() ? { permission: { harness: activeSession.outsideAgent,
                  ...(activeSession.permissionMode !== undefined ? { mode: activeSession.permissionMode } : {}),
                  onPick: (mode: PermissionMode) => switchSessionPermission(activeSession.sessionId, mode),
                  onAgentMode: (label: string) => setSessionNotice({ tone: "info", text: agentModeNotice(label) }) } } : {}),
                // The chat look keeps the composer clean (product decision, 2026-11-18): opening the chat in the CLI lives in the chat's menu.
                lead: timelineEnabled() ? null : <><OpenInCliButton sessionId={activeSession.sessionId} harness={activeSession.outsideAgent}
                  state={activeSession.outsideChat} running={running} /></>,
                trail: <OutsideModelPill key={activeSession.sessionId} sessionId={activeSession.sessionId} harness={activeSession.outsideAgent}
                  state={activeSession.outsideChat} running={running} disabled={activeSession.outsideChat?.openInCli === true}
                  {...(activeSession.cwd !== undefined && activeSession.cwd.length > 0 ? { agent: {
                    mark: <RecipientMarks agent={activeSession.outsideAgent} recipients={recipients} />,
                    label: group.selected.map(id => id === "agenc" ? "AgenC" : agentLabel(id)).join(" + "),
                    rows: AGENT_LIST_ROWS,
                    list: (close: () => void) => <AgentList recipients={recipients} active={activeSession.outsideAgent ?? "agenc"} cwd={activeSession.cwd}
                      onPick={(agent: ChatAgent) => pickChatAgent(agent, activeSession.cwd ?? "")} onDone={close} />,
                  } } : {})} />,
              } } : {})}
              whisperAvailable={isWhisperAvailable()}
              whisperPreparing={whisperPreparing}
              onToggleWhisper={toggleComposerWhisper}
              {...(whisperDraftTransfer?.sessionId === activeSession.sessionId
                ? { draftTransfer: whisperDraftTransfer } : {})}
              onDraftTransferConsumed={id => setWhisperDraftTransfer(current => current?.id === id ? null : current)}
              onOpenRoutines={() => setView("routines")}
              {...(activeSession.outsideAgent === undefined || timelineEnabled() ? { onOpenModelPicker: timelineEnabled() ? openGlobalModelPicker : () => setGlobalPicker(true) } : {})}
              {...(timelineEnabled() ? { chatContext: activeSession.outsideAgent
                ? activeSession.outsideChat?.contextUsage ?? null
                : coreChatContext(activeModelName, activeProviderName, activeUsage, state.liveContext[activeSession.sessionId],
                  state.sessions[activeSession.sessionId]?.turn) } : {})}
              onOpenSessionContext={openSessionContext}
              session={activeSession}
              snapshotTruncated={state.sessions[activeSession.sessionId]?.snapshotTruncated === true}
              sourceProjectCwd={sessionMeta[activeSession.sessionId]?.sourceProjectCwd}
              group={sessionMeta[activeSession.sessionId]?.group}
              {...(timelineEnabled() ? { chatTitle: chatHeaderTitle(activeSession, sessionMeta[activeSession.sessionId]) } : {})}
              projectTaskCount={activeProjectTaskCount}
              projectActiveCount={activeProjectActiveCount}
              sessionMenuOpen={sessionMenuAt !== null}
              onCloseSessionMenu={() => setSessionMenuAt(null)}
              onOpenSessionMenu={(trigger) => {
                const rect = trigger.getBoundingClientRect();
                setSessionMenuAt((current) =>
                  current === null
                    ? {
                        top: rect.bottom + 6,
                        left: rect.left,
                        trigger,
                      }
                    : null,
                );
              }}
              {...(state.sessions[activeSession.sessionId]?.hydration.status === "failed"
                && state.sessions[activeSession.sessionId]?.closedByCore !== true
                ? { onRetryChatOpen: () => retryChatOpen(activeSession.sessionId) } : {})}
              opening={activeTranscript.length === 0 &&
                !["ready", "failed"].includes(state.sessions[activeSession.sessionId]?.hydration.status ?? "unloaded")}
              continuedChat={sessionMeta[activeSession.sessionId]?.continuedChat === true}
              items={activeTranscript}
              running={running}
              activeWork={{
                ...(state.sessions[activeSession.sessionId]?.turn.turnId !== undefined
                  ? { turnId: state.sessions[activeSession.sessionId]?.turn.turnId }
                  : {}),
                ...(state.sessions[activeSession.sessionId]?.turn.operationId !== undefined
                  ? {
                      operationId:
                        state.sessions[activeSession.sessionId]?.turn.operationId,
                    }
                  : {}),
              }}
              {...(state.sessions[activeSession.sessionId]?.streamFailure !==
              undefined
                ? {
                    streamFailure:
                      state.sessions[activeSession.sessionId]?.streamFailure,
                  }
                : {})}
              {...(snapshot.goalContinuationAvailable === true ? { onContinueGoal: (target: GoalApplyTarget, draft: GoalContinuationDraft) => continueGoalRun(activeSession.sessionId, target, draft) } : {})}
              model={activeModelName}
              {...(state.sessions[activeSession.sessionId]?.turn.startedAt !== undefined
                ? { turnStartedAt: state.sessions[activeSession.sessionId]?.turn.startedAt }
                : goalRunning && goalStartedAt !== null
                  ? // A goal run has no daemon turn, so the ticker was stuck
                    // at 0s: it counts from the moment the run was launched.
                    { turnStartedAt: goalStartedAt }
                  : localModelStartedAt !== null
                    ? { turnStartedAt: localModelStartedAt }
                    : {})}
              {...(goalRunning && !sessionIsBusy(state, activeSession.sessionId)
                ? {
                    ticker: {
                      // A step that asked makes no progress until answered:
                      // say so rather than rotate through the stage's work.
                      label: goalStopped ? "Goal stopped. Its final status could not be saved."
                        : goalPaused ? "Goal paused"
                        : (goalRun?.pendingApprovals ?? 0) > 0
                        ? "waiting for your approval"
                        // A step waiting out a provider outage or rate limit
                        // makes no progress either: say why, not the stage.
                        : goalStatusWarning ?? goalRun?.providerWait?.message ?? goalThought ?? "starting the run",
                      tokens: goalRun?.tokens ?? 0,
                    },
                  }
                : localModelStep !== null
                  ? // The local-model flow has no daemon turn either, so its
                    // step rides the same ticker and leaves nothing behind.
                    // asVerb: this label IS the ticker's phrase, carrying the
                    // same moving light every other working verb has. A goal
                    // run wants the opposite, its thought above a "thinking"
                    // ticker, which is why this is a flag and not a rewrite.
                    { ticker: { label: localModelStep, tokens: 0, asVerb: true } }
                  : {})}
              daemonOffline={daemonOffline === true && needsDaemon}
              authorityWait={(queued[activeSession.sessionId]?.length ?? 0) > 0
                && !effortReady(activeSession.sessionId, state.connectionGeneration) ? {
                  failed: authorityFailures[activeSession.sessionId] === true,
                  retry: () => {
                    cancelAuthorityRead(activeSession.sessionId);
                    void hydrateSession(activeSession.sessionId, true);
                  },
                  cancel: () => {
                    cancelAuthorityRead(activeSession.sessionId);
                    setQueued(current => ({ ...current, [activeSession.sessionId]: [] }));
                  },
                } : undefined}
              queued={queued[activeSession.sessionId] ?? []}
              {...(queueState.paused[activeSession.sessionId] !== undefined
                ? { queueHold: queueState.paused[activeSession.sessionId] }
                : {})}
              queueUnsaved={unsavedQueues.has(activeSession.sessionId)
                && ((queued[activeSession.sessionId]?.length ?? 0) > 0
                  || queueState.sending[activeSession.sessionId] !== undefined)}
              onQueueResume={() => resumeQueue(activeSession.sessionId)}
              onQueueSteer={(id) => sendQueuedNow(activeSession.sessionId, id)}
              onQueueEdit={(id, text) =>
                editQueued(activeSession.sessionId, id, text)
              }
              onQueueRemove={(id) => removeQueued(activeSession.sessionId, id)}
              onQueueSideChat={(id) => openQueuedInSideChat(activeSession.sessionId, id)}
              onQueueDisable={() => disableQueueing(activeSession.sessionId)}
              onQueueReorder={(id, toIndex) =>
                reorderQueued(activeSession.sessionId, id, toIndex)
              }
              onSend={(content, imageAttachments, textAttachments) =>
                // One message to several agents is text only: the group refuses attachments.
                group.addressed ? group.sendGroup(content, [...(imageAttachments ?? []), ...(textAttachments?.length ? ["file"] : [])]) : divertToGoal(
                  content,
                  activeSession.cwd ?? settings.defaultCwd,
                  activeSession.sessionId,
                ) ??
                submitOrQueue(
                  activeSession.sessionId,
                  content,
                  imageAttachments, undefined, undefined, textAttachments,
                )
              }
              onContinue={(content) => submitOrQueue(activeSession.sessionId, content)}
              onResolve={(command) =>
                resolveToolCall(activeSession.sessionId, command)
              }
              onRetry={(item) =>
                submitOrQueue(
                  activeSession.sessionId,
                  item.text,
                  timelineEnabled() && activeSession.outsideAgent ? item.imageAttachments ?? imageAttachmentPathsFromContent(item.text) : imageAttachmentPathsFromContent(item.text),
                  failedAdmissionRetryItem(item), undefined, item.textAttachments,
                )
              }
              {...(timelineEnabled() && snapshot.compactAvailable === true && activeSession.outsideAgent === undefined ? {
                onCompact: () => compactChat(activeSession.sessionId),
                onCompactCommand: () => { void compactChatFromCommand(activeSession.sessionId); },
              } : {})}
              onAttachSelection={(text) =>
                pushToComposer({
                  text: `${text
                    .split("\n")
                    .map((line) => `> ${line}`)
                    .join("\n")}\n\n`,
                  replace: false,
                })
              }
              {...(activeSession.cwd !== undefined && activeSession.cwd.length > 0 ? { agentPicker: {
                cwd: activeSession.cwd,
                active: activeSession.outsideAgent ?? "agenc",
                hasMessages: activeTranscript.length > 0, ...(recipients ? { recipients } : {}),
                onPick: (agent: ChatAgent) => pickChatAgent(agent, activeSession.cwd ?? ""),
              } } : {})}
              {...(activeSession.outsideAgent === undefined ? { composerChips: sessionChips } : {})}
              modelSeesImages={activeSession.outsideAgent !== undefined ? outsideImages : nativeImageCapability(
                catalogVision(
                  activeModelName ?? effectiveModel,
                  activeProviderName,
                ),
                modelSwitchesInFlightRef.current.has(activeSession.sessionId),
              )}
              {...(activeSession.outsideAgent === undefined ? {
                composerModes: composerModeKeys,
                composerRuntimeModes: composerRuntimeModeKeys,
                onComposerModesChange: setComposerModeKeys,
              } : {})}
              {...(browserContext !== null ? { compose: browserContext } : {})}
              onComposeConsumed={() => setBrowserContext(null)}
              {...(visibleSessionNotice !== null
                ? { notice: visibleSessionNotice, onDismissNotice: () => setSessionNotice(null) }
                : activeSession.outsideChat?.note !== undefined && activeSession.outsideChat.openInCli !== true
                  ? { notice: { tone: "info" as const, text: activeSession.outsideChat.note } }
                : unreachableModelNotice !== null
                  ? { notice: unreachableModelNotice }
                  : {})}
              {...(timelineEnabled() && !goalRunning && !activeSession.outsideAgent ? {
                onStopForRecovery: () => stopAndHoldQueue(activeSession.sessionId),
              } : {})}
              onStop={() => {
                if (goalRunning && !goalStopped && !goalPaused && !sessionIsBusy(stateRef.current, activeSession.sessionId)) cancelGoalRun();
                else stopAndHoldQueue(activeSession.sessionId);
              }}
            />
          )}
        </section>
        {choiceOpen && <ModelChoice
          agents={availableCodingAgents(outsideAgents)}
          agentsLoading={outsideAgents === null}
          localModels={localModelInventory}
          onRefreshLocal={() => setLocalModelsRevision(value => value + 1)}
          status={routineStatus ?? []}
          connectedModels={routineModels.filter(row => !LOCAL_MODEL_PROVIDERS.some(provider => provider.id === row.provider) &&
            row.model === (row.provider === routineDefaultModel?.provider ? routineDefaultModel.model : modelForProviderSwitch(row.provider)))}
          onPick={pickChosenModel}
          onCloudModel={chooseCloudModel}
          onClose={closeModelChoice}
          routine={modelChoiceRequest === "routine"}
          session={choosingSessionModel}
          needsModel={modelChoiceRequest === "send"}
        />}
        {activeSession && groupChats.includes(activeSession.sessionId) && groupChats.map(id => {
          if (id === activeSession.sessionId) return null;
          const session = snapshot?.sessions.find(row => row.sessionId === id);
          return session ? <AgentChatPane key={id} session={session} items={transcriptForSession(state, id)}
            running={sessionIsBusy(state, id)} open={() => visitSession(session)}
            close={() => setGroupChats(current => current.filter(chat => chat !== id))}
            askActions={{ permission: respondPermission, question: respondElicitation }} /> : null;
        })}
        {sessionContextMode === "docked" && sessionContextPanel !== null && (
          <section className="session-context-dock" data-focus-panel="" tabIndex={-1} aria-label="Session context">
            {sessionContextPanel}
          </section>
        )}
        {lineageOpen && lineageSource !== null && (
          <section className="lineage-dock" data-focus-panel="" tabIndex={-1} aria-label="Lineage">
            <LineageDock source={lineageSource} onOpen={openLineage} onClose={() => setLineageOpen(false)} />
          </section>
        )}
        {gitPanelOpen && gitPanelCwd !== "" && (
          <section className="git-panel-dock" data-focus-panel="" tabIndex={-1} aria-label="Workspace and git">
            <GitPanel
              key={activeSession?.sessionId + gitPanelCwd}
              chat={activeSession ? { sessionId: activeSession.sessionId, items: activeTranscript, outside: !!activeSession.outsideAgent } : undefined}
              cwd={gitPanelCwd}
              keepFolders={[gitPanelCwd, ...(snapshot?.sessions ?? [])
                .filter((session) => session.status !== "closed" && typeof session.cwd === "string" && session.cwd.length > 0)
                .map((session) => session.cwd!)]}
              running={running}
              onClose={() => { setGitPanelOpen(false); document.querySelector<HTMLButtonElement>('[aria-controls="chat-git-pane"]')?.focus(); }}
              onOpenUrl={(url) => {
                void window.agenc.browserShow(true).catch(() => {});
                void window.agenc.browserNewTab(url).catch(() => {});
              }}
            />
          </section>
        )}
        </div>
        </DiffReviewProvider>
        )}
        </div>
        {view !== "plugins" && view !== "routines" && view !== "market" && sideMounted && (
          <section
            className={`side-stack ${sideShown ? "shown" : ""} ${sideWide ? "wide" : ""}`}
            data-focus-panel={sideOpen && sideShown ? "" : undefined}
            aria-label="Side panel"
            tabIndex={-1}
            ref={stackRef}
            onTransitionEnd={(event) => {
              // Only the column's own width settling ends the move.
              if (
                event.target !== stackRef.current ||
                event.propertyName !== "width"
              ) {
                return;
              }
              setSidePulse((value) => value + 1);
              if (!sideOpen) setSideMounted(false);
            }}
          >
            {sideOrder.map((pane, index) => (
              <Fragment key={pane}>
                {index === 1 && (
                  <div
                    className="side-divider"
                    title="Drag to resize"
                    {...(headerIcons ? {
                      role: "separator", tabIndex: 0, "aria-label": "Pane heights", "aria-orientation": "horizontal" as const,
                      "aria-valuemin": 15, "aria-valuemax": 85, "aria-valuenow": Math.round(splitPct),
                      onKeyDown: (event: React.KeyboardEvent) => {
                        if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
                        event.preventDefault();
                        setSplitPct(value => event.key === "Home" ? 15 : event.key === "End" ? 85
                          : Math.max(15, Math.min(85, value + (event.key === "ArrowUp" ? -5 : 5))));
                      },
                    } : {})}
                    onPointerDown={startSplitDrag}
                  />
                )}
                <div
                  className="side-slot"
                  style={
                    sideOrder.length === 2
                      ? {
                          flex: `0 0 calc(${index === 0 ? splitPct : 100 - splitPct}% - 3px)`,
                        }
                      : { flex: "1 1 auto" }
                  }
                >
                  {pane === "browser" ? (
                    <BrowserPane
                      windowStrip={index === 0}
                      trailing={index === 0 && paneHeaderHostsWindowControls && usesRendererWindowControls(window.agenc.platform) ? <WindowControls /> : null}
                      state={browserState}
                      wide={sideWide}
                      pulse={sidePulse}
                      onToggleWide={() => setSideWide((value) => !value)}
                      onClose={() => {
                        void window.agenc.browserShow(false);
                        if (headerIcons) document.querySelector<HTMLButtonElement>('[aria-controls="chat-browser-pane"]')?.focus();
                      }}
                    />
                  ) : pane === "terminal" ? (
                    <TerminalPane
                      windowStrip={index === 0}
                      trailing={index === 0 && paneHeaderHostsWindowControls && usesRendererWindowControls(window.agenc.platform) ? <WindowControls /> : null}
                      cwd={activeSession?.cwd ?? settings.defaultCwd}
                      wide={sideWide}
                      onToggleWide={() => setSideWide((value) => !value)}
                      onClose={() => {
                        setTerminalOpen(false);
                        if (headerIcons) document.querySelector<HTMLButtonElement>('[aria-controls="chat-terminal-pane"]')?.focus();
                      }}
                    />
                  ) : (
                    <AgentsPane
                      windowStrip={index === 0}
                      trailing={index === 0 && paneHeaderHostsWindowControls && usesRendererWindowControls(window.agenc.platform) ? <WindowControls /> : null}
                      items={activeTranscript}
                      turnActive={
                        activeSession !== null &&
                        sessionIsBusy(state, activeSession.sessionId)
                      }
                      permissions={activeSubAgentPermissions}
                      onRespondPermission={respondPermission}
                      wide={sideWide}
                      onToggleWide={() => setSideWide((value) => !value)}
                      onClose={() => setAgentsOpen(false)}
                    />
                  )}
                </div>
              </Fragment>
            ))}
          </section>
        )}
      </main>
      {chatTabOrder && sidebar}

      {view !== "market" && (
        <MarketBoundary what="A card of Market" of={marketApprovals.approvals}>
        <MarketApprovalToast
          approvals={marketApprovals.approvals}
          workerSetup={marketApprovals.workerSetup}
          workAsks={marketApprovals.workAsks}
          onDecide={marketApprovals.decide}
          offerAsks={marketApprovals.offerAsks}
          onDecideOffer={marketApprovals.decideOffer}
          onOpenMarket={openMarketNotifications}
          chats={marketApprovals.chats}
          visibleChat={view === "main" ? activeSession?.sessionId ?? null : null}
          chatTitle={(id) => {
            const chat = snapshot?.sessions.find((entry) => entry.sessionId === id);
            return chat === undefined ? undefined : chatHeaderTitle(chat, sessionMeta[id]);
          }}
          onOpenChat={(id, cardId) => {
            const chat = snapshot?.sessions.find((entry) => entry.sessionId === id);
            if (chat === undefined) { openMarketNotifications(); return; }
            selectSidebarSession(chat);
            focusChatCard(cardId);
          }}
        />
        </MarketBoundary>
      )}
      {view === "main" && sessionContextMode === "floating" && sessionContextPanel}

      {view === "main" && sessionMenuAt !== null && activeSession !== null && (
        <SessionMenu
          session={activeSession}
          running={runningSessionMap[activeSession.sessionId] === true}
          meta={sessionMeta[activeSession.sessionId]}
          anchor={sessionMenuAt}
          trigger={sessionMenuAt.trigger}
          onMetaChange={changeFromMenu}
          onForkSession={forkSession}
          onTerminateSession={terminateSession}
          onClose={() => setSessionMenuAt(null)}
        />
      )}

      {/* Only in the chat the run narrates into — never dragged along to
          whatever session the user opens next. */}
      {/* A step's approval card rises off the composer where this line
          sits; the card is what needs the user, so it takes the place. */}
      {view === "main" && goalRunning && activePermission === undefined && <GoalStageLine runtimeFailure={goalRun?.runtimeFailure} recovery={goalRun?.recovery} control={goalRun?.control} controlBusy={goalControlPending === goalRun?.runId} cancelPending={goalCancelledByUserRef.current === goalRun?.runId}
        {...(goalRun?.controlsAvailable === true ? { onPause: () => { void changeGoalControl("pause"); }, onResume: () => { void changeGoalControl("resume"); } } : {})}
        {...(!goalStopped ? { onCancel: cancelGoalRun } : {})} statusMessage={goalStatusWarning} showCostInGoals={settings.showCostInGoals} stage={goalStage} costUsd={goalRun?.costUsd} costEstimated={goalRun?.costEstimated} costUnknown={goalRun?.costUnknown} />}
      {/* Scoped to the session on screen: a question from another chat
          must never pop over this one (or over home) — its sidebar row
          raises the alarm instead. */}
      {view === "main" && activePermission !== undefined && !timelineEnabled() && (
        activePermission.kind === "cross_provider_spawn"
          ? <CrossProviderConsentDialog permission={activePermission} position={1} total={activeConsentQueue.length} onRespond={respondPermission} />
          : <PermissionDialog permission={activePermission} onRespond={respondPermission} />
      )}
      {/* Raised locally by the first-run local-model flow. It answers a
          promise rather than a daemon, so it does not go through the
          permission pipeline. */}
      {view === "main" && showingLocalModelChat && localModelChoice !== null && (
        <LocalModelSheet
          candidates={localModelChoice.candidates}
          onChoose={(candidate) => {
            const { resolve } = localModelChoice;
            setLocalModelChoice(null);
            resolve(candidate);
          }}
        />
      )}
      {view === "main" && showingLocalModelChat && runtimeChoice !== null && (
        <RuntimeSheet
          options={runtimeChoice.options}
          modelLabel={runtimeChoice.modelLabel}
          onChoose={(option) => {
            const { resolve } = runtimeChoice;
            setRuntimeChoice(null);
            resolve(option);
          }}
        />
      )}
      {view === "main" &&
        activePermission === undefined &&
        activeElicitation !== undefined && !timelineEnabled() && (
        <ElicitationDialog
          elicitation={activeElicitation}
          onRespond={respondElicitation}
        />
      )}
      {view === "main" && state.reviewsOpen && (
        <ReviewsPanel
          jobs={state.csvJobs}
          onClose={() => dispatch({ type: "toggleReviews" })}
        />
      )}
    </div>
    </MarketChatCardsContext.Provider>
    </ModifiedSend.Provider>
  );
}
