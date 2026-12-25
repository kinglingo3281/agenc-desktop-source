/**
 * IPC contract shared by the Electron main process, the preload bridge and
 * the React renderer. Every type crossing the contextIsolation boundary is
 * defined here so all three tiers drift together.
 *
 * Protocol shapes mirror `@tetsuo-ai/agenc-sdk` (which hand-mirrors the
 * daemon's JSON-RPC surface); we redeclare the small subset the renderer
 * needs instead of importing the SDK into the browser context.
 */

import type { GoalCostUnknown } from "./goalCostDisplay.js";
import type { AgencPluginInventoryProvenance } from "../vendor/agenc-sdk/plugin-inventory.js";
export type { PluginSettingsParams, PluginSettingsSetParams, PluginSettingOption, PluginSettingsResult } from "../vendor/agenc-sdk/protocol.js";

export type ReasoningEffort = "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

/** Core's per-session response verbosity. Independent of reasoning effort. */
export type ModelVerbosity = "low" | "medium" | "high";

export type DaemonStatus = "disconnected" | "connecting" | "connected";

export const DAEMON_STOPPED_TURN_NOTICE =
  "The daemon stopped during this turn.";

export type PermissionMode = "default" | "plan" | "acceptEdits" | "bypassPermissions";

export interface SessionInfo {
  readonly title?: string;
  readonly reasoningEffort?: string;
  /**
   * Core's per-session response verbosity: `null` when the session inherits
   * its configuration, absent when Core has not said (an older Core).
   */
  readonly modelVerbosity?: ModelVerbosity | null;
  readonly sessionId: string;
  /** Canonical spawn parent. User-created forks are independent conversations. */
  readonly parentThreadId?: string;
  /** Present only when obtained from Core's actual session runtime settings. */
  readonly permissionMode?: PermissionMode;
  /** Frozen prompt/tool profile reported by Core or confirmed at creation. */
  readonly lightMode?: boolean;
  readonly agentId?: string;
  readonly cwd?: string;
  readonly status?: string;
  readonly createdAt?: string;
  readonly lastActiveAt?: string;
  readonly objective?: string;
  /** Model answering this session, from the daemon's own record. */
  readonly model?: string;
  readonly provider?: string;
  /** A session Core keeps for a Goal run (the run, a step, its reviewer): not a chat. */
  readonly goalRunSession?: true;
  /**
   * Set only by Desktop's outside-agent host: this chat's agent is the
   * person's own Claude Code or Codex, not Core. The daemon never sets it.
   */
  readonly outsideAgent?: import("./outsideAgents.js").OutsideAgentId;
  /** Set only by the outside-agent host: the model the CLI reported, the person's pick, and whether it is open in the CLI. */
  readonly outsideChat?: import("./outsideAgents.js").OutsideChatState;
  /**
   * Set only by Desktop's main process: the chat works in the private folder Desktop made for a chat with no
   * project (outsideAgents/privateChats.ts), so it says "private folder", never the folder's own name.
   */
  readonly privateFolder?: true;
}

export interface AgentInfo {
  readonly agentId: string;
  readonly objective?: string;
  readonly status: string;
  readonly createdAt: string;
  readonly lastActiveAt?: string;
  readonly cwd?: string;
}

/**
 * What a provider's live listing knows about a model that a bare id cannot
 * express. For a local model server: three rows that look like duplicate
 * aliases are usually three different quantizations of the same weights, and
 * only one of them is resident in VRAM. For a cloud provider whose listing
 * says it: what the model takes and costs, so that one Core has no row for
 * yet can be chosen (renderer/src/liveModels.ts). A field that is not there
 * was not said.
 */
export interface LocalModelDetail {
  /** e.g. IQ1_S, Q4_K_M — the size/quality trade-off actually on disk. */
  readonly quantization?: string;
  /** loaded | loading | not-loaded. */
  readonly state?: string;
  readonly contextWindow?: number;
  readonly publisher?: string;
  readonly vision?: boolean;
  /** The provider's own name for the model, for a row the catalog does not carry. */
  readonly label?: string;
  /** Whether the model takes tools. An AgenC chat sends its tools on every turn. */
  readonly tools?: boolean;
  /** The model reasons before it answers. */
  readonly thinking?: boolean;
  /** The effort levels it takes. Empty when it has none. */
  readonly efforts?: readonly string[];
  readonly defaultEffort?: string;
  /** The listing names what it costs, which Core counts with. */
  readonly priced?: boolean;
  /** Every price the provider lists for it is zero. */
  readonly free?: boolean;
  /** The provider's announced end, YYYY-MM-DD. */
  readonly retiresOn?: string;
  /** False when the provider serves it only outside chat (OpenRouter's batch API). */
  readonly chat?: boolean;
  /**
   * False when the person's requests ask for zero data retention and no
   * zero-retention endpoint serves the model, so the provider refuses it.
   * Absent when that is not checked.
   */
  readonly zeroRetention?: boolean;
}

/** One model of a provider's live listing, and what the listing says about it. */
export interface ListedModel {
  readonly model: string;
  readonly detail: LocalModelDetail;
}

export interface UsageInfo {
  /** Every priced call in this row used the native DeepSeek API. */
  readonly deepSeekNative?: true;
  /** Core's time-adjusted estimate for native DeepSeek. Keep costUsd for budgets. */
  readonly deepSeekBilledEstimateUsd?: number;
  readonly reasoningEffort?: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly totalTokens: number;
  readonly costUsd: number;
  readonly costEstimated?: boolean;
  /** True only for explicitly attested cost accounting; absent means unknown. */
  readonly costKnown?: boolean;
  /**
   * Model calls served by a plan sign-in (ChatGPT), cumulative, when Core
   * reports them (0.19.37 and later). Their `costUsd` is $0 billed.
   */
  readonly planCalls?: number;
  /** Daemon history-length estimate; not an exact count of completed turns. */
  readonly turnCount?: number;
  /** Provenance of contextBreakdown, never attribution for cumulative usage. */
  readonly contextProvider?: string;
  readonly contextModel?: string;
  /** Share of input tokens served from the provider's cache, 0..1. */
  readonly cacheHitRate?: number;
  /**
   * What occupies the context window, measured by the daemon from the
   * live tool registry, MCP catalog, memory files and history. Absent
   * when the daemon could not measure it — never fabricate a substitute.
   */
  readonly contextBreakdown?: {
    readonly provider?: string;
    readonly model?: string;
    readonly estimated?: boolean;
    readonly windowTokens: number;
    /** The window Core enforces for this model in its environment, when it reports one. */
    readonly effectiveWindowTokens?: number;
    readonly messageTokens: number;
    readonly systemPromptTokens: number;
    readonly systemToolTokens: number;
    readonly systemToolCount: number;
    readonly mcpToolTokens: number;
    readonly mcpToolCount: number;
    readonly deferredToolTokens: number;
    readonly deferredToolCount: number;
    readonly memoryFileTokens: number;
    readonly memoryFileCount: number;
  };
}

/** One command the run must pass before a change can be accepted. */
export interface GoalVerification {
  readonly label: string;
  readonly script: string;
}

/** What the app hands the daemon to open a verified-change run. */
export interface GoalRunRequest {
  readonly continuation?: { readonly sourceRunId: string; readonly requestId: string };
  readonly goal: string;
  /** Absent: Core's default, which is Light, or for a continuation the mode of the Goal it continues. */
  readonly lightMode?: boolean;
  /** A directory inside the target git repository. */
  readonly cwd?: string;
  readonly model?: string;
  /** Named with the model: a model alone resolves against whatever provider
   *  the daemon defaults to, which is not the one the user is looking at. */
  readonly provider?: string;
  /** Pinned reviewer, kept apart from the implementer on purpose. */
  readonly reviewerModel?: string;
  readonly maxCostUsd?: number;
  /** ISO instant after which the daemon cancels the run (`deadline_expired`). */
  readonly deadlineAt?: string;
  readonly permissionMode?: PermissionMode;
  readonly verification: readonly GoalVerification[];
}

export interface GoalRunStep {
  readonly stepId: string;
  readonly stage: string;
  readonly status: string;
  readonly attempts: number;
  readonly verdict?: string;
}

/**
 * The running step is waiting on its provider (Core's run.status, on the
 * running step): an outage or a rate limit. `message` is plain words, such
 * as "The provider is limiting requests. Retrying in 30 s."
 */
export interface GoalProviderWait {
  readonly cause: string;
  readonly message: string;
  readonly retryAt?: string;
}

export interface GoalRunRecovery {
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly evidencePath?: string;
}

export interface GoalRunControl {
  readonly runId: string;
  readonly state: "running" | "pause_requested" | "paused" | "terminal";
  readonly requestId?: string;
  readonly suspensionId?: string;
  readonly requestedAt?: string;
  readonly pausedAt?: string;
  readonly afterStage?: string;
}

/** A stopped worker whose terminal record could not be persisted. */
export interface GoalRunRuntimeFailure {
  readonly state: "stopped";
  readonly reason: "terminal_persistence_failed";
  readonly observedAt: string;
  readonly message: string;
}

export interface GoalRunStatus {
  readonly completedResult?: { readonly headCommit: string; readonly specDigest: string; readonly baseCommit: string; readonly cumulativeCostUsd: number | null; readonly cumulativeCostEstimated?: boolean };
  readonly continuationOf?: { readonly sourceRunId: string; readonly sourceHeadCommit: string; readonly previousCostUsd: number | null; readonly previousCostEstimated?: boolean };
  readonly runtimeFailure?: GoalRunRuntimeFailure;
  readonly control?: GoalRunControl;
  readonly controlsAvailable?: boolean;
  readonly startedAt?: string;
  readonly recovery?: GoalRunRecovery;
  readonly finalMessage?: string;
  readonly runId: string;
  /** The command this run must pass, shown so the choice is never silent. */
  readonly check?: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly goal?: string;
  readonly costUsd?: number;
  readonly costUnknown?: GoalCostUnknown;
  readonly costEstimated?: boolean;
  readonly tokens: number;
  readonly steps: readonly GoalRunStep[];
  readonly stopReason?: string;
  /** Set while the running step waits on its provider; older Core never sets it. */
  readonly providerWait?: GoalProviderWait;
  /**
   * Requests the run's children are waiting on. Each one is a card in the
   * chat the run narrates into; until it is answered the run makes no
   * progress.
   */
  readonly pendingApprovals?: number;
}

export interface ProviderInfo {
  readonly name: string;
  readonly defaultModel: string | null;
}

export interface StateSnapshot {
  readonly negotiatedProtocolVersion?: string | null;
  readonly goalContinuationAvailable?: boolean;
  /** Core accepts a per-session response verbosity through session.applyConfig. */
  readonly responseDetailAvailable?: boolean;
  /** The chat look is on and Core advertised `session.compact`: Core chats offer Compact. */
  readonly compactAvailable?: boolean;
  readonly status: DaemonStatus;
  readonly statusDetail: string | null;
  readonly agencHome: string;
  readonly homeDir: string;
  readonly socketPath: string;
  readonly appVersion: string;
  readonly sessions: readonly SessionInfo[];
  readonly agents: readonly AgentInfo[];
  readonly uptimeMs: number | null;
  /** Providers declared in the daemon's config.toml. */
  readonly providers: readonly ProviderInfo[];
  /** Top-level daemon defaults (model_provider / model). */
  readonly defaultProvider: string | null;
  readonly defaultModel: string | null;
  /** Locally-owned turns that survived a renderer reload. */
  readonly activeTurns: readonly ActiveTurnInfo[];
  /** Unanswered dialogs required to resume locally-owned turns after reload. */
  readonly pendingPermissions: readonly PendingPermission[];
  readonly pendingElicitations: readonly PendingElicitation[];
}

export interface CreateSessionOptions {
  readonly cwd: string;
  /** Compact prompt and on-demand tools; independent of permissions. */
  readonly lightMode?: boolean;
  /** Only a new conversation using the settings default may fall back on older Core. */
  readonly origin?: "settings-default" | "continuation" | "fork";
  /** A dead-session continuation reuses its frozen Git workspace, never allocates another. */
  readonly continueGitSessionId?: string;
  /** Asked for when the chat starts (git panel): run it in a new worktree on a new branch. */
  readonly worktree?: import("./gitPanel").WorktreeRequest;
  readonly model?: string;
  readonly provider?: string;
  readonly permissionMode?: PermissionMode;
  /**
   * The name the person gave in Settings > Profile. The chat's first message
   * tells the AI, in one sentence; absent or empty sends nothing.
   */
  readonly personName?: string;
}

export type ActiveTurnPhase =
  | "submitting"
  | "streaming"
  | "awaiting_user"
  | "stopping";

/** Identity and presentation state for one locally-owned session turn. */
export interface ActiveTurnInfo {
  readonly sessionId: string;
  readonly operationId: string;
  readonly clientMessageId: string;
  readonly turnId?: string;
  readonly phase: ActiveTurnPhase;
  readonly startedAt: string;
  readonly permissionRequestIds: readonly string[];
  readonly elicitationRequestIds: readonly string[];
}

export interface PromptRequest {
  readonly includePreviousChat?: boolean;
  readonly sessionId: string;
  /** Core run whose authoritative evidence should accompany this chat follow-up. */
  readonly goalRunId?: string;
  /** Compatibility hint only; Core remains authoritative for the saved profile. */
  readonly expectedLightMode?: boolean;
  readonly content: string;
  /** Native effort captured at submission, applied before the next local turn. */
  readonly reasoningEffort?: ReasoningEffort;
  /**
   * Response detail the user picked for this session and Core has not yet
   * confirmed, captured at submission. `null` returns the session to its
   * inherited default. Absent leaves Core's setting untouched.
   */
  readonly modelVerbosity?: ModelVerbosity | null;
  /**
   * Canonical image paths approved by the main process through `fileInfo`.
   * They remain paths across IPC; only the trusted main process may read and
   * turn them into native multimodal message blocks for Core.
   */
  readonly imageAttachments?: readonly string[];
  readonly textAttachments?: readonly string[];
  /** Renderer-generated attempt identity. */
  readonly operationId: string;
  /** Renderer-generated daemon message identity. */
  readonly clientMessageId: string;
}

/** A user-authored, evidence-bearing resolution for one uncertain tool effect. */
/**
 * Either the user's own attestation of the outcome (Core records it as the
 * operator evidence) or an evidence reference with its SHA-256.
 */
export type ResolveToolCallRequest =
  | {
      readonly sessionId: string;
      readonly toolCallId: string;
      readonly disposition: ResolveToolCallDisposition;
      readonly attestation: "operator";
      readonly attempt?: EffectReviewAttempt;
    }
  | {
      readonly sessionId: string;
      readonly toolCallId: string;
      readonly disposition: ResolveToolCallDisposition;
      readonly evidenceRef: string;
      readonly evidenceSha256: string;
      readonly attempt?: EffectReviewAttempt;
    };

/**
 * The exact recorded attempt a review answers: the effect's run and step and
 * Core's `effect_unknown_outcome` event with its journal sequence. Core
 * (protocol 1.20) settles only this record and refuses a stale one.
 */
export interface EffectReviewAttempt {
  readonly runId: string;
  readonly stepId: string;
  readonly unknownEventId: string;
  readonly unknownSequence: number;
}

export type ResolveToolCallDisposition =
  | "confirmed_committed"
  | "confirmed_no_effect"
  | "remains_unknown";

/** Desktop never guesses a resolution: these fields echo Core's verdict. */
export type ResolveToolCallResponse =
  | {
      readonly ok: true;
      readonly sessionId: string;
      readonly resolved: readonly {
        readonly toolCallId: string;
        readonly toolName: string;
        readonly eventId?: string;
      }[];
      readonly remaining: number;
    }
  | {
      readonly ok: false;
      readonly code:
        | "INVALID_REQUEST"
        | "DAEMON_OFFLINE"
        | "RESOLUTION_FAILED"
        | "STALE_REVIEW";
      readonly message: string;
    };

/** Audio bytes handed to Core for provider-aware speech recognition. */
export interface AudioTranscriptionInput {
  /** Base64-encoded bytes. Credentials never cross into the renderer. */
  readonly data: string;
  readonly mimeType: string;
  readonly fileName: string;
}

export type AudioTranscriptionProvider = "openai" | "gemini" | "local";

export interface AudioTranscriptionResult {
  readonly text: string;
  readonly model: string;
  readonly provider: AudioTranscriptionProvider;
}

export interface SaveRecordingRequest {
  readonly base64: string;
  readonly mimeType: string;
}

export interface SavedRecording {
  readonly path: string;
  /** Normalized media type matching the extension on {@link path}. */
  readonly mimeType: string;
}

export interface TranscribeRecordingRequest {
  readonly path: string;
  readonly preferredProvider: AudioTranscriptionProvider;
}

export interface AttachmentFileInfo {
  readonly exists: boolean;
  readonly size: number;
  /** Main-process canonical path registered for later bounded reads. A folder's ends in a separator (isFolderPath). */
  readonly approvedPath?: string;
  readonly mimeType?: string;
}

export type PromptAdmission =
  | {
      readonly accepted: true;
      readonly operationId: string;
      readonly clientMessageId: string;
      readonly acceptedAt: string;
    }
  | {
      readonly accepted: false;
      readonly operationId: string;
      readonly clientMessageId: string;
      readonly code:
        | "TURN_IN_PROGRESS"
        | "DAEMON_OFFLINE"
        | "INVALID_REQUEST";
      readonly message: string;
      readonly activeOperationId?: string;
    };

export interface CancelTurnRequest {
  readonly sessionId: string;
  readonly operationId: string;
}

export type CancelTurnResult =
  | {
      readonly accepted: true;
      readonly sessionId: string;
      readonly operationId: string;
    }
  | {
      readonly accepted: false;
      readonly sessionId: string;
      readonly operationId: string;
      readonly code:
        | "NO_ACTIVE_TURN"
        | "STALE_OPERATION"
        | "CANCEL_UNSUPPORTED"
        | "CANCEL_FAILED";
      readonly message: string;
    };

/** A site the browser panel has loaded, and whether the user blocked it. */
export interface BrowserSite {
  readonly origin: string;
  readonly blocked: boolean;
}

export interface BrowserPrefs {
  /** Cookies and storage survive a restart instead of dying with the view. */
  readonly persistSession: boolean;
  /** Links clicked in the chat open in the panel, not the system browser. */
  readonly openLinksInPanel: boolean;
}

export interface SetSessionPermissionRequest {
  readonly sessionId: string;
  readonly mode: PermissionMode;
}

export interface SetSessionModelRequest {
  readonly sessionId: string;
  /** Compatibility hint only; never changes an existing session's profile. */
  readonly expectedLightMode?: boolean;
  readonly model: string;
  readonly provider?: string;
}

/**
 * The daemon stages the switch and the turn loop applies it: a live turn is
 * aborted and re-entered on the new model, an idle session picks it up on the
 * next turn. `applied: false` can mean a refusal or an already-current pair;
 * only the returned authoritative pair/cursor distinguishes a confirmed no-op.
 * `unsupported` identifies daemons without the RPC.
 */
/**
 * Core's `session.compact` for a Core chat (the chat look). `ok: false` changed
 * nothing; `code` is Core's (`ACTIVE_TURN`, `MESSAGE_NOT_FOUND`, ...) or
 * Desktop's own `TURN_IN_PROGRESS`, `UNSUPPORTED` and `FAILED`.
 */
export type CompactSessionResult =
  | { readonly ok: true; readonly tokensBefore?: number; readonly tokensAfter?: number }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface SetSessionModelResult {
  readonly applied: boolean;
  readonly summary: string;
  readonly unsupported?: boolean;
  /** Authoritative pair and settings cursor returned by a current Core. */
  readonly provider?: string;
  readonly model?: string;
  readonly runtimeSettingsEventId?: string;
}

/** Durable identity retained from a daemon turn event when available. */
export interface UiTurnEventIdentity {
  readonly eventId?: string;
  readonly sequence?: number;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly turnId?: string;
  readonly messageId?: string;
  readonly streamId?: string;
  readonly clientMessageId?: string;
}

/** A prompt-turn event as forwarded to the renderer. */
export interface DisplayAttachment {
  readonly id: string;
  readonly kind: "chart" | "table" | "image" | "file";
  readonly title: string;
  readonly mimeType: string;
  readonly size: number;
  readonly digest: string;
  readonly data?: unknown;
}

/** A completion with attachments in a snapshot. Core names no turn on these events. */
export interface TranscriptDisplayCall {
  readonly eventId: string;
  readonly committedSequence: number;
  readonly callId: string;
  readonly toolName: string;
  readonly displayAttachments: readonly DisplayAttachment[];
}

export type UiTurnEvent = UiTurnEventIdentity &
  (
    | { readonly type: "text"; readonly delta: string }
    | { readonly type: "text_delta"; readonly delta: string }
    | { readonly type: "user_message_committed"; readonly text: string }
    | { readonly type: "message_committed"; readonly text: string }
    | {
        readonly type: "tool_call";
        readonly requestId: string;
        readonly toolName: string;
        readonly input?: unknown;
      }
    | {
        readonly type: "tool_result";
        readonly requestId: string;
        /** Present on Core completions even when the call began before Desktop attached. */
        readonly toolName?: string;
        /** Bounded text of what the tool returned, for the activity rows. */
        readonly exitCode?: number;
        readonly output?: string;
        readonly pictures?: readonly string[];
        readonly displayAttachments?: readonly DisplayAttachment[];
        readonly isError?: boolean;
        /** The user denied this call on its permission card. */
        readonly approvalDenied?: boolean;
        /**
         * `sandbox_escalation`: the call ran once inside the sandbox and the
         * user denied running it again without it. Otherwise it never ran.
         */
        readonly approvalDeniedStage?: ApprovalDeniedStage;
        /** Timeline (AGENC_DESKTOP_TIMELINE=1): Core's wall time for the call. */
        readonly durationMs?: number;
      }
    /*
     * Timeline only (AGENC_DESKTOP_TIMELINE=1). The main process sends these
     * only with the switch on, and the store hands them to the turn extras,
     * never to the projection.
     */
    | {
        /** Core's thinking: a streamed piece, or a whole block. */
        readonly type: "reasoning";
        readonly delta?: string;
        readonly text?: string;
        readonly index?: number;
        readonly redacted?: boolean;
      }
    | {
        /** Core's plan_started, plan_delta and plan_item_completed. */
        readonly type: "plan_update";
        readonly planItemId: string;
        readonly title?: string;
        readonly delta?: string;
        readonly finalText?: string;
        readonly done: boolean;
      }
    | {
        /** A running tool's live output (Core's tool_progress). */
        readonly type: "tool_output";
        readonly requestId: string;
        readonly chunk: string;
        readonly stream?: "stdout" | "stderr" | "status";
        /** Core stopped this call's live output at its cap (C6). */
        readonly dropped?: true;
      }
    | {
        /** Core's own count for this turn (C1, turn.usage.v1). */
        readonly type: "turn_usage";
        readonly usage: TurnUsageReport;
      }
    | {
        /** Core's workspace snapshot of this turn (C3, turn.changes.v1). */
        readonly type: "turn_changes";
        readonly changes: TurnChangesInfo;
      }
    | {
        /** Core's advice on a failed turn (C5, turn.failure.v1). */
        readonly type: "turn_advice";
        readonly code?: string;
        readonly retryable: boolean;
        readonly sessionUsable: boolean;
      }
    | {
        /** Live telemetry for a spawned agent, keyed by its spawn call. */
        readonly type: "agent_status";
        readonly requestId: string;
        /** The spawned agent's own session, to match its approval requests. */
        readonly threadId?: string;
        readonly status?: string;
        readonly toolUses?: number;
        readonly tokens?: number;
        /** The runtime's display name for the teammate (e.g. "Juanita"). */
        readonly nickname?: string;
        /** Role display name (e.g. "Netrunner"). */
        readonly roleName?: string;
        /** The full task prompt the teammate was spawned with. */
        readonly prompt?: string;
        readonly provider?: string;
        readonly model?: string;
        readonly terminalReason?: string;
        /** Bounded final or partial text produced by this child. */
        readonly result?: string;
        readonly consentOutcome?: "consent_denied" | "consent_unavailable";
      }
    | {
        /**
         * The provider's own count for the latest model call: what the
         * session's history actually weighs. The chars/4 estimate cannot
         * see tool output, which is where most context really goes.
         */
        readonly type: "context_usage";
        readonly promptTokens: number;
        readonly totalTokens: number;
        readonly completionTokens?: number;
        readonly cachedInputTokens?: number;
        readonly cacheCreationInputTokens?: number;
        readonly reasoningOutputTokens?: number;
        readonly webSearchRequests?: number;
        readonly provider?: string;
        readonly model?: string;
      }
    /** The daemon's live plan state, independent of the composer permission
     *  default persisted by the desktop app. */
    | { readonly type: "plan_mode_changed"; readonly active: boolean }
    | { readonly type: "provider_wait"; readonly wait: import("./providerWait.js").ProviderWait }
    | { readonly type: "status"; readonly text: string | null }
    /** The model phase threw. Carries the provider's own words, which is
     *  the only accurate thing to show when a turn ends with no answer. */
    | {
        readonly type: "stream_failed";
        readonly reason: string;
        /** Core's turn_failed code (the chat look only), such as compact_failed. */
        readonly code?: string;
      }
    | {
        readonly type: "history_reset";
        readonly reason:
          | "cleared"
          | "partial_compact"
          | "rewind"
          | "compaction_rollback";
      }
    /**
     * The chat look: Core summarized older messages by itself to make room
     * (`context_compacted`, an automatic compaction). Unlike a reset, the
     * transcript keeps every turn; the chat says it with a line where it happened.
     */
    | { readonly type: "context_compacted" }
    | {
        readonly type: "gap";
        readonly reason: "retention";
        readonly runId?: string;
        readonly afterSequence?: number;
        readonly firstAvailableSequence?: number;
        readonly retiredCount: number;
      }
    /** Media files produced during the turn (Imagine output dir watch). */
    | { readonly type: "media"; readonly paths: readonly string[] }
  );

export interface TurnResultInfo {
  readonly stopReason: "completed" | "errored" | "stopped";
  readonly exitCode: number;
  readonly finalMessage: string;
  /** Cumulative session snapshot at the IPC boundary, not this turn's delta. */
  readonly usage?: UsageInfo;
}

export interface PendingPermission {
  readonly pendingId: string;
  readonly sessionId: string;
  readonly requestId: string;
  /** "market_delegate": Desktop's own ask for a delegation above the paying agent's budget (timeline switch on). */
  readonly kind?: "cross_provider_spawn" | "market_delegate";
  readonly jobWorktree?: string;
  readonly delegation?: import("./delegation.js").DelegationAskDetail;
  readonly crossProvider?: import("../vendor/agenc-sdk/protocol.js").CrossProviderSpawnDisclosure;
  readonly callId?: string;
  readonly operationId?: string;
  readonly clientMessageId?: string;
  readonly turnId?: string;
  readonly toolName?: string;
  readonly permissions: readonly string[];
  readonly input?: unknown;
  readonly reason?: string;
  /**
   * ExitPlanMode: Core's copy of the plan and where it saved it. The plan
   * Core executes is `input.plan`; read both through `planApprovalOf`,
   * which only checks this copy against it.
   */
  readonly planContent?: string;
  readonly planFilePath?: string;
  /** An outside engine offers a native session-scoped answer for this request. */
  readonly allowsChatScope?: true;
  /**
   * An agent's words to other people. A yes counts for this one call: no answer for the whole chat or run is offered,
   * or passed on. `reason` holds the words: it stands whole on every card, and nothing is read out of it.
   */
  readonly onceOnly?: true;
  /** Nothing can say yes to this: `reason` says why, and the card offers only Deny. */
  readonly cannotAllow?: true;
  /** An outside Write targets an existing file whose content the agent did not supply. */
  readonly existingWriteTarget?: true;
  /**
   * Write or Edit: what the write would overwrite, if Core sent one.
   * Mirrors Core's own `FileWriteApprovalPreview`
   * (runtime/src/session/event-log.ts): never a plain string.
   */
  readonly fileWritePreview?:
    | { readonly kind: "present" } // Desktop checked the target without reading its contents.
    | { readonly kind: "existing"; readonly content: string }
    | { readonly kind: "missing" }
    | { readonly kind: "unavailable"; readonly reason: string };
  /**
   * The spawned sub-agent (or nested one) that asked. Core forwards its
   * request on this, its owner's, session; the answer goes back the same way.
   */
  readonly subAgent?: SubAgentIdentity;
  /**
   * A request from a child of a Goal run. `sessionId` is then the chat the
   * run narrates into, which is where the card shows; the answer goes to the
   * run itself, which holds the request.
   */
  readonly goalRun?: GoalRunApprovalSource;
  /**
   * Rebuilt from Core's pending listing (after a reconnect, or pending before
   * this app attached), or asked by a turn this app did not start (one Core
   * continued after a restart). It belongs to no local turn and must still show.
   */
  readonly restored?: boolean;
  /** Last attempt to answer Core failed; keep the request available to retry. */
  readonly responseError?: string;
}

export interface SubAgentIdentity {
  /** The sub-agent's own session (Core's child thread id). */
  readonly sessionId: string;
  readonly nickname?: string;
  readonly agentPath?: string;
}

/** The Goal run a request came from, and the step of it that asked. */
export interface GoalRunApprovalSource {
  readonly runId: string;
  /** "plan", "implement" or "verify", when the step can be named. */
  readonly step?: string;
}

export type PermissionDecisionPayload =
  | {
      readonly behavior: "allow";
      readonly scope?: "once" | "session" | "agent";
      readonly approvalKind?: "cross_provider_spawn";
      /**
       * AskUserQuestion carries the user's answers back inside the tool's
       * own input: approving without it makes the tool report "User did
       * not provide answers" after a visibly successful approval.
       */
      readonly askUserQuestionInput?: unknown;
      /** ExitPlanMode: implement the plan, or stay in plan mode. */
      readonly exitPlan?: { readonly action: "approve" } | { readonly action: "revise"; readonly feedback?: string };
    }
  | { readonly behavior: "deny"; readonly reason?: string };

/** One question of a `request_user_input` elicitation. */
export interface UserInputQuestion {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly isSecret?: boolean;
  readonly isOther?: boolean;
  readonly options?: readonly { readonly label: string; readonly description?: string }[];
}

/** Pending elicitation, normalized for the renderer. */
export interface PendingElicitation {
  readonly pendingId: string;
  readonly sessionId: string;
  readonly kind: "request_user_input" | "mcp";
  readonly operationId?: string;
  readonly clientMessageId?: string;
  readonly turnId?: string;
  /** For `request_user_input`. */
  readonly questions?: readonly UserInputQuestion[];
  /** For `mcp`. */
  readonly serverName?: string;
  readonly mcpMode?: "form" | "url";
  readonly mcpMessage?: string;
  readonly mcpUrl?: string;
  /** JSON-schema property names the MCP form requires. */
  readonly mcpFields?: readonly {
    readonly name: string;
    readonly type: string;
    readonly required: boolean;
    readonly description?: string;
    /** A JSON-schema `enum` on this property: fixed choices, not free text. */
    readonly choices?: readonly { readonly value: string; readonly label: string }[];
  }[];
}

/** Response for a pending elicitation; `null` leaves it unanswered. */
export type ElicitationResponsePayload =
  | null
  | { readonly kind: "request_user_input"; readonly answers: Record<string, string> }
  | {
      readonly kind: "mcp";
      readonly action: "accept" | "decline" | "cancel";
      readonly content?: Record<string, string | number | boolean>;
    };

/** Envelope pushed over the `agenc:event` channel. */
export type IpcEvent =
  /** Every delegation job, whole (timeline switch on). The renderer replaces its list. */
  | { readonly kind: "delegation-jobs"; readonly jobs: readonly import("./delegation.js").DelegationJobView[] }
  /**
   * An outside agent's turn (timeline switch on): the turn's head, the order
   * of its parts, and the parts that changed, each whole. The renderer
   * replaces parts by id; it never merges text.
   */
  | {
      readonly kind: "outside-turn";
      readonly sessionId: string;
      readonly turn: Omit<import("./chatTurn.js").WireChatTurn, "parts">;
      readonly order: readonly string[];
      readonly parts: readonly import("./chatTurn.js").WirePart[];
    }
  | { readonly kind: "session-effort-applied"; readonly sessionId: string; readonly operationId: string }
  | ({ readonly kind: "routine-updated" } & import("./routines.js").RoutineUpdatedEvent)
  | {
      readonly kind: "runtime-readiness";
      readonly readiness: import("./firstRun.js").RuntimeReadiness;
    }
  | {
      readonly kind: "daemon-status";
      readonly negotiatedProtocolVersion?: string | null;
      readonly goalContinuationAvailable?: boolean;
      readonly responseDetailAvailable?: boolean;
      readonly compactAvailable?: boolean;
      readonly status: DaemonStatus;
      readonly detail: string | null;
      readonly uptimeMs: number | null;
    }
  | {
      readonly kind: "providers-updated";
      readonly providers: readonly ProviderInfo[];
      readonly defaultProvider: string | null;
      readonly defaultModel: string | null;
    }
  | { readonly kind: "sessions-updated"; readonly sessions: readonly SessionInfo[] }
  | { readonly kind: "transcript-updated"; readonly snapshot: TranscriptSnapshot }
  | { readonly kind: "remote-turn-idle"; readonly sessionId: string; readonly operationId: string }
  | { readonly kind: "agents-updated"; readonly agents: readonly AgentInfo[] }
  | { readonly kind: "session-observer-invalidated"; readonly sessionId: string }
  | { readonly kind: "turn-state"; readonly turn: ActiveTurnInfo }
  | {
      readonly kind: "turn-event";
      readonly sessionId: string;
      readonly operationId?: string;
      readonly clientMessageId?: string;
      readonly turnId?: string;
      readonly event: UiTurnEvent;
    }
  | {
      readonly kind: "turn-result";
      readonly sessionId: string;
      readonly operationId?: string;
      readonly clientMessageId?: string;
      readonly turnId?: string;
      readonly result: TurnResultInfo;
    }
  | {
      readonly kind: "turn-error";
      readonly sessionId: string;
      readonly operationId?: string;
      readonly clientMessageId?: string;
      readonly turnId?: string;
      /** Core event identity when this error came from a live turn_aborted. */
      readonly eventId?: string;
      readonly code?: string;
      readonly retryable?: boolean;
      readonly message: string;
    }
  | { readonly kind: "permission-request"; readonly permission: PendingPermission }
  | { readonly kind: "permission-resolved"; readonly pendingId: string; readonly decision: PermissionDecisionPayload }
  | { readonly kind: "permission-response-error"; readonly pendingId: string; readonly message: string }
  | { readonly kind: "elicitation-request"; readonly elicitation: PendingElicitation }
  | { readonly kind: "elicitation-resolved"; readonly pendingId: string }
  | { readonly kind: "csv-jobs-updated"; readonly jobs: readonly CsvJobRef[] }
  /** Trusting `cwd` trusted the project that holds it, at `projectRoot`. */
  | { readonly kind: "project-trusted"; readonly cwd: string; readonly projectRoot: string };

export interface TranscriptEntry {
  readonly id: string;
  readonly role: string;
  readonly text: string;
  readonly textArtifact?: { readonly id: string; readonly digest: string; readonly size: number; readonly mimeType: "text/plain" };
  /** Desktop could not read or use textArtifact; text is Core's bounded preview and a notice. */
  readonly textPreview?: true;
  readonly commitEventId?: string;
  readonly eventId?: string;
  readonly sequence?: number;
  readonly turnId?: string;
  readonly clientMessageId?: string;
}

/**
 * Closed-turn outcome the daemon rebuilt from its durable rollout, so a
 * restored session keeps the duration/token rows a live one showed.
 */
export interface TranscriptTurnResult {
  readonly turnId: string;
  /** Durable sequence of the turn's terminal event; anchors placement. */
  readonly committedSequence: number;
  readonly outcome: "completed" | "aborted" | "errored";
  readonly durationMs?: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly totalTokens?: number;
  readonly model?: string;
  readonly provider?: string;
}

/** Public detail from a canonical turn_failed event, never its debug payload. */
export interface TranscriptTurnFailure {
  readonly turnId: string;
  readonly eventId: string;
  readonly committedSequence: number;
  readonly reason: string;
  /**
   * Set only from a canonical turn_aborted event with this reason: the daemon
   * stopped during the turn. The interruption notice comes from this field,
   * never from text that happens to read the same.
   */
  readonly abortReason?: "process_killed" | "daemon_shutdown";
  /** The recovered daemon already resumed this same turn. */
  readonly continued?: boolean;
  /** Core's turn_failed code, kept with the chat look on (compact_failed offers Compact). */
  readonly code?: string;
}

export type ApprovalDeniedStage = "before_execution" | "sandbox_escalation";

/** A call the user denied, rebuilt from the durable transcript on reopen. */
export interface TranscriptApprovalDenial {
  readonly eventId: string;
  readonly committedSequence: number;
  readonly turnId?: string;
  readonly callId?: string;
  readonly toolName: string;
  /** Only the fields that name the call's target (command, path, URL...). */
  readonly input?: Readonly<Record<string, string>>;
  readonly stage: ApprovalDeniedStage;
}

export interface TranscriptSnapshot {
  readonly schemaVersion: 1 | 2;
  readonly sessionId: string;
  readonly runId?: string;
  readonly historyEpoch?: string;
  readonly asOfSequence?: number;
  /** Latest authoritative runtime plan state at or before `asOfSequence`. */
  readonly planModeActive?: boolean;
  /** Canonical sequence of the runtime-settings event that supplied the state. */
  readonly planModeSequence?: number;
  readonly entries: readonly TranscriptEntry[];
  /** Core omitted older rows to keep the snapshot within transport limits. */
  readonly truncated?: boolean;
  /**
   * The chat opens for reading only and takes no new message: Core could not
   * reopen it and it holds no messages, or it is a finished routine run.
   */
  readonly notContinuable?: true;
  readonly displayCalls?: readonly TranscriptDisplayCall[];
  /** Desktop-owned media discovered during Imagine turns. */
  readonly generatedMedia?: readonly { readonly origin?: "made" | "opened"; readonly turnId: string; readonly paths: readonly string[] }[];
  readonly activeTurn?: {
    readonly turnId: string;
    readonly clientMessageId?: string;
  };
  /** Absent on daemons that predate turn-result reconstruction. */
  readonly turnResults?: readonly TranscriptTurnResult[];
  /** Absent on daemons that do not include canonical terminal events. */
  readonly turnFailures?: readonly TranscriptTurnFailure[];
  /** Calls the user denied; absent when there were none. */
  readonly approvalDenials?: readonly TranscriptApprovalDenial[];
  /**
   * Timeline (switch on, Core with transcript.tools.v3): each turn's steps,
   * plan and to-dos, so a reopened chat still folds. Absent otherwise.
   */
  readonly timelineTurns?: readonly TranscriptTimelineTurn[];
  /** Finished work observed in this Desktop, for turns missing from Core’s timeline. */
  readonly keptTurnWork?: readonly import("./coreTurnWork.js").KeptTurnWork[];
  /** Core dropped older turns from `timelineTurns`. */
  readonly timelineTurnsTruncated?: true;
  /**
   * The chat look: the rows Desktop kept when Core compacted this chat, from
   * Desktop's own store, for the epoch they lead into. The renderer checks
   * every row before it draws one (earlierRows.ts).
   */
  readonly earlierTurns?: EarlierTurnsRecord;
}

/** What Desktop keeps of a compacted chat's earlier rows (main/earlierTurns.ts). */
export interface EarlierTurnsRecord {
  /** Core's history epoch the rows lead into. */
  readonly epoch: string;
  readonly items: readonly unknown[];
  /** False after a rewind: the epoch's restated rows are its own conversation (EarlierRows.hideRestated). */
  readonly hideRestated?: boolean;
}

/** One turn of a schema 3 transcript (Core's timeline contract, C2 and C4). */
export interface TranscriptTimelineTurn {
  readonly turnId: string;
  readonly toolCalls: readonly {
    readonly callId: string;
    readonly toolName: string;
    /** Target fields only (command, path, url, pattern, query, description). */
    readonly inputDigest: Readonly<Record<string, string>>;
    readonly isError?: boolean;
    readonly durationMs?: number;
  }[];
  readonly plan?: {
    readonly planItemId: string;
    readonly title: string;
    readonly text: string;
    readonly state: "running" | "done";
    readonly truncated?: true;
  };
  readonly todos?: readonly { readonly text: string; readonly state: "pending" | "running" | "done" }[];
  readonly todosTruncated?: true;
  /** What Core recorded for the turn when it ended (`mark: "reported"` only). */
  readonly usage?: TurnUsageReport;
  /** Core's workspace comparison of the turn, without its diff. */
  readonly changes?: TurnChangesInfo;
}

/** Timeline (switch on, Core with turn.changes.v1): one turn's changed files. */
export interface TurnChangesInfo {
  readonly from: "checkpoint";
  readonly files: readonly {
    readonly path: string;
    readonly op: "created" | "modified" | "deleted";
    readonly added: number;
    readonly removed: number;
    readonly binary?: true;
  }[];
  /** Core could not compare this turn: unavailable, not "no changes". */
  readonly skipped?: true;
  readonly note?: string;
  /** Core kept the diff and the main process holds it; ask per file. */
  readonly hasDiff?: boolean;
  readonly diffTruncated?: true;
}

/** Timeline (switch on, Core with turn.usage.v1): what Core counted for one turn. */
export interface TurnUsageReport {
  readonly input?: number;
  readonly output?: number;
  readonly cached?: number;
  readonly reasoning?: number;
  readonly costUsd?: number;
  readonly billedEstimateUsd?: number;
  readonly planCalls?: number;
}

export type PluginCategory =
  | "featured"
  | "productivity"
  | "creativity"
  | "development"
  | "security"
  | "hardware"
  | "finance"
  | "personal"
  | (string & {});

export interface PluginComponentRowInfo {
  /** Stable component identifier; never derive paths or action IDs from displayName. */
  readonly name: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly argumentHint?: string;
}

export interface PluginComponentSummary {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  /** Skill directory on disk, when the skill is a SKILL.md folder. */
  readonly path?: string;
  readonly whenToUse?: string;
  readonly argumentHint?: string;
  /** Absent for standalone skills (built-in, personal, project). */
  readonly pluginId?: string;
  readonly source: string;
  readonly installed: boolean;
  readonly enabled: boolean;
}

export interface PluginComponentCounts {
  readonly apps: number;
  readonly skills: number;
  readonly mcpServers: number;
}

export type PluginInstallScope = "user" | "project" | "local";

/** One installed plugin. Catalog entries use the same display contract. */
export interface PluginInfo extends AgencPluginInventoryProvenance {
  readonly id: string;
  /** Exact Core installation identity for update, uninstall, and enable actions. */
  readonly installedId?: string;
  readonly name: string;
  readonly displayName: string;
  readonly description: string;
  /** Short status copy retained for the composer Add menu. */
  readonly detail: string;
  readonly version?: string;
  readonly developerName?: string;
  readonly source: string;
  readonly marketplace?: string;
  readonly scope?: PluginInstallScope;
  readonly category: PluginCategory;
  readonly capabilities: readonly string[];
  readonly components: PluginComponentCounts;
  readonly brandColor?: string;
  /** Local media path only. Remote artwork is never loaded in the renderer. */
  readonly logo?: string;
  readonly longDescription?: string;
  readonly websiteUrl?: string;
  readonly privacyPolicyUrl?: string;
  readonly termsOfServiceUrl?: string;
  /** Example prompts the plugin ships for its detail page. */
  readonly prompts?: readonly string[];
  readonly skills?: readonly PluginComponentRowInfo[];
  readonly commands?: readonly PluginComponentRowInfo[];
  readonly installed: boolean;
  readonly enabled: boolean;
  readonly updateAvailable?: boolean;
  readonly needsSetup?: readonly string[];
}

export interface PluginCatalogEntry extends PluginInfo {
  readonly installation: "available" | "not-available";
  readonly authentication: "on-install" | "on-use" | "none";
  readonly personal: boolean;
}

export interface PluginMarketplaceInfo {
  readonly name: string;
  readonly displayName: string;
  readonly source: string;
  readonly sourceType: "github" | "git" | "url" | "local" | "unknown";
  readonly gitRef?: string;
  readonly sparsePath?: string;
  readonly installedPath?: string;
  readonly pluginCount: number;
  readonly updateAvailable: boolean;
}

export interface PluginMcpEnvironmentEntry {
  readonly name: string;
  /** A value exists in Core/keychain without exposing it to the renderer. */
  readonly configured: boolean;
  readonly value?: string;
  readonly sensitive?: boolean;
}

export interface PluginMcpServerInfo {
  readonly name: string;
  readonly source: string;
  readonly pluginId?: string;
  readonly transport: "stdio" | "http" | "sse" | "unknown";
  readonly command?: string;
  readonly args: readonly string[];
  readonly url?: string;
  readonly env: readonly PluginMcpEnvironmentEntry[];
  readonly envPassthrough: readonly string[];
  readonly cwd?: string;
  readonly enabled: boolean;
  readonly authenticated: boolean;
  readonly needsAuthentication: boolean;
  readonly authenticationSupported?: boolean;
  readonly oauth?: PluginMcpOAuthConfig;
  readonly editable: boolean;
  /** Optimistic-concurrency token for lossless PATCH updates. */
  readonly revision?: string;
}

/** Public OAuth settings only. Tokens and client secrets stay in Core. */
export interface PluginMcpOAuthConfig {
  readonly clientId?: string;
  readonly scopes?: readonly string[];
  readonly authServerMetadataUrl?: string;
  readonly callbackPort?: number;
}

export interface PluginMcpCapabilities {
  readonly inventory: boolean;
  readonly upsert: boolean;
  readonly setEnabled: boolean;
  readonly authenticate: boolean;
  readonly logout: boolean;
  readonly oauth: boolean;
}

export interface PluginCapabilities {
  readonly catalog: boolean;
  readonly marketplaceInstall: boolean;
  readonly structuredMcp: boolean;
  readonly settings: boolean;
  readonly mcp?: PluginMcpCapabilities;
  readonly reason?: string;
}

/** Versioned snapshot consumed by the unified Plugins settings surface. */
export interface PluginStatusInfo {
  readonly schemaVersion: 1;
  readonly capabilities: PluginCapabilities;
  readonly plugins: readonly PluginInfo[];
  readonly catalog: readonly PluginCatalogEntry[];
  readonly marketplaces: readonly PluginMarketplaceInfo[];
  readonly mcpServers: readonly PluginMcpServerInfo[];
  readonly apps: readonly PluginComponentSummary[];
  readonly skills: readonly PluginComponentSummary[];
  readonly errors: readonly string[];
  /**
   * Why Core skipped or degraded a skill (a folder with no SKILL.md, a name
   * another skill already took, a missing description), one line each, as
   * `agenc skills list --json` reports them. Absent when there are none.
   */
  readonly skillProblems?: readonly string[];
}

export interface SavePluginMcpServerRequest {
  readonly revision?: string;
  readonly originalName?: string;
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse";
  readonly command?: string;
  readonly args: readonly string[];
  readonly url?: string;
  readonly env: readonly PluginMcpEnvironmentEntry[];
  readonly envPassthrough: readonly string[];
  readonly cwd?: string;
  /** Omitted preserves existing auth; null explicitly disables OAuth. */
  readonly oauth?: PluginMcpOAuthConfig | null;
}

/** One row of `agenc providers --json`. */
export interface ProviderStatusEntry {
  readonly provider: string;
  readonly model?: string;
  readonly status: string;
  readonly usable: boolean;
  readonly keyStatus?: string;
  readonly keyEnvVar?: string;
  readonly detail?: string;
}

/** Safe, renderer-visible subset of Core's Grok OAuth progress stream. */
export interface GrokOauthProgress {
  readonly stage:
    | "authorize"
    | "callback_received"
    | "exchanging_code"
    | "device_fallback"
    | "device_authorize";
  readonly flow?: "browser" | "device";
  readonly url?: string;
  readonly userCode?: string;
}

/** A CSV agent job observed in a tool call, for the review queue. */
export interface CsvJobRef {
  readonly jobId: string;
  readonly sessionId: string;
  readonly cwd: string | null;
  readonly toolName: string;
  readonly seenAt: string;
}

export type CsvDisposition =
  | "confirmed_committed"
  | "confirmed_no_effect"
  | "remains_unknown";

export interface CsvReviewSummaryInfo {
  readonly itemId: string;
  readonly rowIndex: number;
  readonly status: string;
  readonly reviewStatus?: string;
  readonly attemptCount: number;
  readonly resultAvailability: string;
  readonly lastError?: string;
}

export interface CsvReviewDetailInfo {
  readonly itemId: string;
  readonly rowIndex: number;
  readonly status: string;
  readonly reviewStatus: string;
  readonly attemptCount: number;
  readonly resultPreviewJson?: string;
  readonly lastError?: string;
  readonly reviewReason?: string;
  readonly evidenceSha256: string | null;
  readonly disposition?: string;
  readonly domainAction?: string;
}

/** State of the in-app browser pane, pushed to the renderer on change. */
export interface BrowserTabInfo {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly loading: boolean;
}

export type BrowserViewport = "responsive" | "mobile" | "tablet";

/** What the browser panel hands to the composer: prose, or a file to attach. */
export interface BrowserContextPayload {
  readonly text?: string;
  readonly image?: string;
}

export interface BrowserPaneState {
  readonly tabs: readonly BrowserTabInfo[];
  readonly activeTabId: string;
  readonly viewport: BrowserViewport;
  /** Element picker armed: the next click sends that element to the chat. */
  readonly inspecting: boolean;
  /** Drawing overlay armed, with its own toolbar inside the page. */
  readonly annotating: boolean;
  readonly visible: boolean;
  readonly url: string;
  readonly title: string;
  readonly loading: boolean;
  readonly canGoBack: boolean;
  readonly canGoForward: boolean;
  /** True while an agent MCP tool call is driving the page. */
  readonly agentDriving: boolean;
}

/** Canonical journal evidence displayed for explicit human effect review. */
export interface EffectReview {
  readonly attempt: EffectReviewAttempt;
  /** When Core recorded the unknown outcome (ISO 8601), when the journal says. */
  readonly recordedAt?: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly arguments: string;
  readonly output: string;
  readonly reason: string;
  readonly evidenceRef: string;
  readonly evidenceSha256: string;
  readonly evidence: string;
}

/**
 * The effect review read with the chat look on: the pending reviews, and how
 * much of the chat's action record Core read. Core before agenc-core #3609
 * could split a chat's record across two project databases when a restart
 * found the chat's folder in another project. "split": this Core refuses such
 * a record (RUN_ID_AMBIGUOUS), and no read can work. "partial": Core read it
 * from the project of the chat's rollout and said that it left records out.
 */
export interface EffectReviewRecord {
  readonly reviews: EffectReview[];
  readonly record: "whole" | "partial" | "split";
  /**
   * "split" only: why Core refused the record (RUN_ID_AMBIGUOUS `data.reason`,
   * agenc-core #3616). Absent from older Core, and for a reason this app does
   * not know.
   */
  readonly reason?: EffectRecordRefusal;
}

/** The reasons Core gives for refusing a chat's action record (RUN_ID_AMBIGUOUS). */
export type EffectRecordRefusal =
  | "project_split"
  | "duplicate_run_id"
  | "admission_owner_unproved"
  | "admission_record_limit";
