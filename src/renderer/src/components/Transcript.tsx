import { attachFind } from "./chatFind.js";
import "./chatFind.css";
import { TurnAnnouncements } from "./timeline/TurnAnnouncements.js";
import { ProviderWaitNotice, providerWaitReason } from "./timeline/ProviderWaitNotice.js";
import { turnExtraFor } from "../turnExtras.js";
import { activityVerb, isToolDiscovery } from "../activityWords.js";
export { activityVerb } from "../activityWords.js";
import { AskCard } from "./timeline/AskCard.js";
import { useDelegationJobs } from "../delegationJobs.js";
import { EMPTY_ASKS, type AskHistory, type AskActions } from "./timeline/askHistory.js";
/**
 * Session transcript: user messages on the right, assistant on the left,
 * a live elapsed/tokens ticker while a turn streams, and a duration +
 * copy row when it finishes. Stick-to-bottom scrolling releases the
 * moment the user scrolls up.
 */

import { ownValue } from "../../../shared/ownValue.js";

import {
  Fragment,
  memo,
  useCallback,
  useMemo,
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { SentText } from "./SentText.js";
import { settingsCache } from "../settingsData.js";
import { useBrowserSuspension } from "../useBrowserSuspension.js";

import type { TranscriptItem } from "../store.js";
import type { CompactSessionResult } from "../../../shared/types.js";
import { compactCanHelp, compactThenRetry } from "../compactChat.js";
import { formatCount } from "../store.js";
import { HISTORY_UNAVAILABLE_ID, isAutoCompactionLine, isTurnInterruption } from "../sessionProjection.js";
import { imageAttachmentPathsFromContent, isAudioPath, parseVoiceTranscript } from "../audioNotes.js";
import { isFolderPath } from "../../../shared/promptAttachments.js";
import { FolderIcon } from "./ActionIcons.js";
import { AgencLogo } from "./AgencLogo.js";
import { Markdown, TimelineAnswerContext } from "./Markdown.js";
import { goalNarrationDisplayText } from "../goalNarration.js";
import { GoalContinue, type ContinueGoal } from "./GoalContinue.js";
import { GoalApply } from "./GoalApply.js";
import { activateMessagePath, candidatePathsFromText, type ResolvedMessagePath } from "../filePathLinks.js";
import { LinkCard, linkTargetKey } from "./LinkCard.js";
import { DisplayAttachment } from "./DisplayAttachment.js";
import {
  ChatPromptNavigationRail,
  PromptNavigationRail,
  usePromptRailViewport,
  type PromptNavigationBehavior,
  type PromptNavigationItem,
} from "./PromptNavigationRail.js";
import { stripModePrefixes } from "./composerModes.js";
import { agentLanesFrom } from "./SwarmCard.js";
import { latestTodos } from "./TodoCard.js";
import { visibleToolCallEchoText } from "../toolCallEcho.js";
import { deniedActionText, deniedActionWords } from "../deniedAction.js";
import { crossProviderSpawnOutcome } from "./SwarmCard.js";
import { discoveryProseFrom, transformDiscoveryProse } from "../protectedRichText.js";
import { timelinePlan, type TimelineGroup, type TimelinePlan } from "../timeline.js";
import { withSnapshotSteps } from "../turnModel.js";
import { MediaImage, mediaSrc } from "./MediaImage.js";
import { PictureViewer } from "./timeline/PictureViewer.js";
import { PictureStrip } from "./timeline/PictureStrip.js";
import { AnswerActions, PersonActions, useAnswerRowPeek } from "./timeline/TurnActions.js";
import { useSendAnchor } from "./timeline/sendAnchor.js";
import { TurnTime, turnTimes } from "./timeline/TurnTime.js";
import { NoAnswerLine, type TurnLoginAction } from "./timeline/TurnEndNotice.js";
import { AgencTraceMark } from "./timeline/AgencTraceMark.js";
import { LiveWorkButton, ReasoningRows, StepList, TurnCards, type TurnPicturePaths, WorkFold, WorkGroup, liveWorkSummary, timelineStepTitle } from "./TimelineWork.js";
import { OpenChildView } from "./timeline/ChildView.js";
import { openChild } from "../childView.js";
import { openFileInDesktop } from "../chatLinks.js";
import type { ChildPart } from "../turnModel.js";
import { createTurnModelCache, type ChatTurn } from "../turnModel.js";
import type { SessionExtras } from "../turnExtras.js";
import { motionEnabled, useFollowScroll } from "../motion.js";

export /**
 * Sent mentions render as the capability's display name in the mention
 * blue, not the raw @/-token the composer used. Unknown tokens stay
 * verbatim — this never invents capabilities.
 */
function renderUserTextWithMentions(text: string): ReactNode {
  const status = settingsCache.plugins;
  if (status === null) return text;
  const labels = new Map<string, string>();
  for (const plugin of status.plugins) {
    labels.set(plugin.id.split("@")[0] ?? plugin.id, plugin.displayName);
  }
  for (const skill of status.skills) {
    const slug = skill.id.split(":skill:").pop();
    if (slug !== undefined && !labels.has(slug)) labels.set(slug, skill.name);
  }
  if (labels.size === 0) return text;
  const nodes: ReactNode[] = [];
  const pattern = /([@/])([a-z0-9][a-z0-9:_-]*)/giu;
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const index = match.index ?? 0;
    const previous = index === 0 ? "" : text[index - 1];
    const boundary = previous === "" || /\s|\(/u.test(previous ?? "");
    const label = labels.get(match[2] ?? "");
    if (!boundary || label === undefined) continue;
    if (index > cursor) nodes.push(text.slice(cursor, index));
    nodes.push(
      <span className="composer-mention" key={index}>
        {label}
      </span>,
    );
    cursor = index + match[0].length;
  }
  if (cursor === 0) return text;
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function formatWorkDuration(ms: number): string {
  return ms < 1000 ? "<1s" : formatDuration(ms);
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/** Extra absolute offset that keeps the control 12px above a portalled
 * bottom sheet. CSS supplies the final 2px; this supplies the remaining
 * 10px while avoiding a second lift when normal-flow cards already moved
 * the transcript zone above the sheet. */
export function jumpLiftForSheet(zoneBottom: number, sheetTop: number): number {
  return Number.isFinite(sheetTop)
    ? Math.max(0, zoneBottom - sheetTop + 10)
    : 0;
}

/**
 * Local media referenced in a message (grok Imagine output, attached
 * images, voice notes) renders inline. Served by the main process over
 * the agenc-media:// scheme; anything that fails to load hides itself.
 */
const MEDIA_PATTERN =
  /(?<![\w.])\/[^\s`"'()[\]{}<>]+?\.(?:png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|m4v|mp3|wav|ogg|oga|opus|m4a|flac)\b/gi;

export function mediaKind(path: string): "image" | "video" | "audio" {
  if (isAudioPath(path)) return "audio";
  if (/\.(mp4|webm|mov|m4v)$/i.test(path)) return "video";
  return "image";
}

const MEDIA_EXTENSIONS =
  "png|jpe?g|gif|webp|svg|avif|mp4|webm|mov|m4v|mp3|wav|ogg|oga|opus|m4a|flac";

/**
 * Markdown image and link targets, which is where a path containing
 * spaces can still be read unambiguously: the closing paren delimits it.
 * A bare path in prose cannot, so MEDIA_PATTERN stops at whitespace.
 */
const MEDIA_MARKDOWN = new RegExp(
  String.raw`!?\[[^\]]*\]\(\s*<?([^)>]+?\.(?:${MEDIA_EXTENSIONS}))>?\s*\)`,
  "gi",
);

/** Markdown images whose target is media: the strip renders them instead. */
const MEDIA_IMAGE_MARKDOWN = new RegExp(
  String.raw`!\[[^\]]*\]\(\s*<?[^)>]+?\.(?:${MEDIA_EXTENSIONS})>?\s*\)`,
  "gi",
);

export function mediaPathsFrom(text: string): readonly string[] {
  return [...new Set(discoveryProseFrom(text).flatMap(mediaPathsFromProse))].slice(0, 12);
}

function mediaPathsFromProse(text: string): readonly string[] {
  const linked: string[] = [];
  for (const match of text.matchAll(MEDIA_MARKDOWN)) {
    const target = match[1]?.trim();
    if (target !== undefined && target.length > 0) linked.push(target);
  }
  // A spaced path also matches MEDIA_PATTERN from just after the space,
  // which is a real-looking path to a file that does not exist. Anything
  // that is the tail of a linked target is that artefact.
  const bare = (text.match(MEDIA_PATTERN) ?? []).filter(
    (path) => !linked.some((target) => target.endsWith(path)),
  );
  return [...new Set([...linked, ...bare])].slice(0, 12);
}

/**
 * Small local models often emit their tool call as plain text instead of
 * a structured call — the whole reply arrives as
 * `{"name": "Brief", "arguments": {"message": "..."}}` (sometimes inside
 * code fences or a <tool_call> wrapper) and the transcript showed the
 * JSON instead of the words. When the entire message is such an echo,
 * show the human text it carries; anything else passes through intact.
 */
export function unwrapToolCallEcho(text: string): string {
  let body = text.trim();
  const fence = body.match(/^```[a-z]*\n([\s\S]*?)\n?```$/);
  if (fence?.[1] !== undefined) body = fence[1].trim();
  const wrapped = body.match(/^<tool_call>\s*([\s\S]*?)\s*<\/tool_call>$/);
  if (wrapped?.[1] !== undefined) body = wrapped[1].trim();
  if (!body.startsWith("{") || !body.endsWith("}")) return text;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return text;
    const call = parsed as { name?: unknown; arguments?: unknown };
    if (typeof call.name !== "string") return text;
    if (typeof call.arguments !== "object" || call.arguments === null)
      return text;
    const args = call.arguments as Record<string, unknown>;
    for (const key of ["message", "content", "text", "reply", "response", "answer"]) {
      const value = args[key];
      if (typeof value === "string" && value.trim().length > 0) return value;
    }
    return text;
  } catch {
    return text;
  }
}

/**
 * An image the strip already shows must not also print its own source.
 * Agents write these with absolute paths, so leaving them in reads as a
 * wall of `![alt](/home/...jpg)` under the answer.
 */
export function stripMediaMarkdown(text: string): string {
  return transformDiscoveryProse(text, (prose) => prose
    .replace(MEDIA_IMAGE_MARKDOWN, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n"));
}

export interface VisibleUserMessage {
  readonly text: string;
}

export function visibleUserMessageFrom(text: string): VisibleUserMessage {
  return {
    // The transcript is model-facing context. Parse it out of the user-facing
    // copy, but never echo it into the conversation bubble.
    text: parseVoiceTranscript(
      stripAttachedLines(stripModePrefixes(stripMediaMarkdown(text))),
    ).text,
  };
}

/** Non-media attachments ride the message as named path lines for the
 * agent; the transcript turns them into file cards and keeps the bubble
 * to the user's words. */
const ATTACHED_LINE = /^Attached (?:file|folder): (\/.+)$/gm;

export function attachedFilesFrom(text: string): readonly string[] {
  return [...text.matchAll(ATTACHED_LINE)].map((match) => match[1] ?? "").filter((path) => path.length > 0);
}

export function stripAttachedLines(text: string): string {
  return text.replace(ATTACHED_LINE, "").replace(/\n{3,}/g, "\n\n").trim();
}

function fileCardExtLabel(path: string): string {
  const ext = (path.split(".").pop() ?? "").toLowerCase();
  return (ext.length > 4 ? ext.slice(0, 4) : ext) || "file";
}

function FileCards({ paths, inDesktop = false }: {
  readonly paths: readonly string[];
  /** The chat look: every file opens in Desktop's own pane (chatLinks.ts), never the system's folder. */
  readonly inDesktop?: boolean;
}): ReactNode {
  if (paths.length === 0) return null;
  return (
    <div className="file-cards">
      {paths.map((path) => (
        <button
          key={path}
          className="file-card"
          title={path}
          onClick={() => {
            if (/\.x?html?$/i.test(path)) {
              // A page opens where pages open: the app's own browser.
              void window.agenc.browserShow(true).catch(() => {});
              void window.agenc.browserNewTab(path).catch(() => {});
            } else if (inDesktop && !isFolderPath(path)) {
              openFileInDesktop(path);
            } else {
              void window.agenc.revealFolder(path).catch(() => {});
            }
          }}
        >
          <span className="file-badge">{isFolderPath(path) ? <FolderIcon /> : fileCardExtLabel(path)}</span>
          <span className="file-card-name">
            {path.split("/").filter(Boolean).pop() ?? path}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Pages and references worth a card of their own: a web address the agent
 * pointed at, or an HTML file it just wrote. Ordinary prose paths are left
 * alone; this is for the thing at the end of a job that the user is meant
 * to open.
 */
const LINK_URL = /\bhttps?:\/\/[^\s<>()\[\]"'`]+/gi;
const LINK_LOCAL_MARKDOWN = /\[[^\]]*\]\(\s*<?((?:file:\/\/)?\/[^)>]+?\.x?html?)>?\s*\)/gi;
// The lookbehind keeps "./dist/x.html" whole for the relative matcher
// instead of reading its tail as an absolute path.
const LINK_LOCAL_BARE = /(?<![.\w])(?:file:\/\/)?\/[^\s<>()"']+?\.x?html?\b/gi;
/* "Abre `index.html` en el navegador": a relative page name still deserves
   the card — the app has the browser, the user should never hunt for the
   file by hand. Resolved against the session's working directory. */
const LINK_RELATIVE = /(?:^|[\s`("'])((?:\.\/)?(?:[\w.-]+\/)*[\w-][\w.-]*\.x?html?)\b/gi;

export function linkTargetsFrom(
  text: string,
  cwd?: string,
  /** Timeline: false leaves web addresses in the prose and finds pages on this computer only. */
  web = true,
): readonly string[] {
  const targets = new Map<string, string>();
  for (const prose of discoveryProseFrom(text)) {
    for (const target of linkTargetsFromProse(prose, cwd)) {
      if (!web && /^https?:\/\//i.test(target)) continue;
      const key = linkTargetKey(target);
      if (!targets.has(key)) targets.set(key, target);
    }
  }
  return [...targets.values()].slice(0, 3);
}

function linkTargetsFromProse(text: string, cwd?: string): readonly string[] {
  const found: string[] = [];
  for (const match of text.matchAll(LINK_URL)) {
    // Trailing punctuation belongs to the sentence, not the address.
    const candidate = match[0].replace(/[.,;:!?`]+$/, "");
    /*
     * Prose about URLs is not a URL: the plan saying "use real-looking
     * `https://` URLs" produced a card for the bare scheme. Only an
     * address with an actual host earns one — a dotted name, localhost,
     * or anything with an explicit port (dev servers).
     */
    try {
      const parsed = new URL(candidate);
      if (
        !parsed.hostname.includes(".") &&
        parsed.hostname !== "localhost" &&
        parsed.port === ""
      ) {
        continue;
      }
      found.push(candidate);
    } catch {
      continue;
    }
  }
  for (const match of text.matchAll(LINK_LOCAL_MARKDOWN)) {
    const target = match[1]?.trim();
    if (target !== undefined) found.push(target);
  }
  for (const match of text.matchAll(LINK_LOCAL_BARE)) {
    const target = match[0];
    if (!found.some((entry) => entry.endsWith(target))) found.push(target);
  }
  if (cwd !== undefined && cwd.length > 0) {
    for (const match of text.matchAll(LINK_RELATIVE)) {
      const relative = match[1]?.replace(/^\.\//, "");
      if (relative === undefined || relative.includes("://")) continue;
      const absolute = `${cwd.replace(/\/+$/, "")}/${relative}`;
      if (!found.some((entry) => entry.endsWith(`/${relative}`))) {
        found.push(absolute);
      }
    }
  }
  return found;
}

/** Media referenced anywhere in a tool call's input (FileRead paths etc). */
/**
 * Tools whose picture is FOR the reader.
 *
 * Any other tool that merely touches an image file is doing its job, not
 * showing you something: reading a PNG to look at it, writing one, taking
 * a screenshot to check its own work. Those were all rendered inline,
 * because the rule was "this tool's arguments mention a .png" — so a page
 * the agent was building appeared half a dozen times, in thumbnails, while
 * it worked.
 *
 * A generated image still arrives on its own `media` item and is
 * unaffected. So does anything the user attached, which rides in their
 * own message.
 */
const MEDIA_DELIVERING_TOOLS = /^(imagineimage|imaginevideo)$/i;

function mediaPathsFromTool(input: unknown): readonly string[] {
  if (input === undefined || input === null) return [];
  try {
    // Tool arguments are structured data, not Markdown. A prompt containing
    // TeX must not conceal a separate image-path field in the same payload.
    return mediaPathsFromProse(
      typeof input === "string" ? input : JSON.stringify(input),
    );
  } catch {
    return [];
  }
}

function hideOnError(event: { readonly currentTarget: Element }): void {
  // Hide the whole tile, not just the element: an empty bordered frame
  // otherwise lingers where the broken video sat. Audio keeps its custom
  // fallback visible so the user can still download the original recording.
  const tile = event.currentTarget.closest("figure, .media-thumb");
  if (tile instanceof HTMLElement) {
    tile.style.display = "none";
  } else if (event.currentTarget instanceof HTMLElement) {
    event.currentTarget.style.display = "none";
  }
}

/**
 * Reasons the runtime aborts a turn with. They reach the transcript as
 * plain text on assistant, status and error rows, so without this the chat
 * prints an internal token like `provider_overrun` as if the agent had said
 * it — several times over, once per event that carries it.
 */
const RUNTIME_ABORT_REASONS: Readonly<Record<string, string>> = {
  provider_overrun:
    "Stopped by the budget guardrail: this step used more than the run had reserved for it. Send the message again to continue.",
  unpriced_provider_response:
    "Stopped by the budget guardrail: the provider reported usage the runtime cannot price under a hard cost cap.",
  provider_switched:
    "Stopped because the model was switched while this turn was streaming.",
  user_interrupt: "Stopped at your request.",
  signal_received: "Stopped: the daemon received a shutdown signal.",
  stdin_lost: "Stopped: the daemon lost its input stream.",
};

/**
 * One abort reason arrives on several rows (the streamed text, the committed
 * message, the error, the failed turn result). These are the ids to drop so
 * the stop is explained once.
 */
export function repeatedAbortIds(
  items: readonly {
    readonly id: string;
    readonly kind?: string;
    readonly text?: string;
  }[],
): ReadonlySet<string> {
  const repeated = new Set<string>();
  // One explanation per reason per turn: the same abort arrives on the
  // streamed text, the committed message, an error row AND the turn
  // result — and other lines can interleave between them, so adjacency
  // is not enough.
  let seen = new Set<string>();
  for (const item of items) {
    if (item.kind === "user") {
      seen = new Set();
      continue;
    }
    if (typeof item.text !== "string") continue;
    const explained = runtimeAbortText(item.text);
    if (explained === null) continue;
    if (seen.has(explained)) repeated.add(item.id);
    seen.add(explained);
  }
  return repeated;
}

/** The human sentence for a bare runtime abort reason, if that is all it is. */
export function runtimeAbortText(text: string): string | null {
  const bare = bareRuntimeAbortReason(text);
  return ownValue(RUNTIME_ABORT_REASONS, bare) ?? null;
}

function bareRuntimeAbortReason(text: string): string {
  return text
    .trim()
    .replace(/^⨯\s*/, "")
    .replace(/^AdmissionDeniedError:\s*/i, "")
    .replace(/^execution admission cancelled:\s*/i, "")
    .trim();
}

/** A manual stop is reflected by the controls; it is not chat content. */
export function isSilentRuntimeAbort(text: string): boolean {
  return bareRuntimeAbortReason(text) === "user_interrupt";
}

/** Keep boundaries without repeating an intentional stop or an explained error. */
export function isSilentTurnResult(
  item: Extract<TranscriptItem, { kind: "turn-result" }>,
): boolean {
  return item.stopReason === "stopped" ||
    (!item.ok && item.text === "turn errored" && item.failureDetailShown === true);
}

function DownloadButton({ path }: { readonly path: string }): ReactNode {
  const [saved, setSaved] = useState(false);
  return (
    <button
      className="media-dl"
      title="Save a copy"
      aria-label="Save a copy"
      onClick={(event) => {
        event.stopPropagation();
        void window.agenc.downloadFile(path).then((target) => {
          if (target !== null) {
            setSaved(true);
            window.setTimeout(() => setSaved(false), 1500);
          }
        });
      }}
    >
      {saved ? (
        "✓"
      ) : (
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <path
            d="M8 2.5v7m0 0L5 6.7M8 9.5l3-2.8M3 12.5h10"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}


function formatMediaTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const whole = Math.floor(seconds);
  const minutes = Math.floor(whole / 60);
  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}

const AUDIO_WAVE_BARS = [
  7, 11, 16, 9, 18, 13, 8, 15, 20, 11, 17, 8, 13, 19, 10, 15, 7, 12,
  18, 9, 14, 20, 11, 16,
] as const;

function AudioWave(): ReactNode {
  return AUDIO_WAVE_BARS.map((height, index) => (
    <i key={index} style={{ height }} />
  ));
}

/** A compact app-native voice player; the hidden audio element only owns
 * decoding and playback. Progress is painted through refs so an animation
 * frame does not rerender the whole transcript. */
function AudioMessage({ path }: { readonly path: string }): ReactNode {
  const audioRef = useRef<HTMLAudioElement>(null);
  const seekRef = useRef<HTMLInputElement>(null);
  const elapsedRef = useRef<HTMLSpanElement>(null);
  const playedRef = useRef<HTMLSpanElement>(null);
  const frameRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [unavailable, setUnavailable] = useState(false);

  const syncProgress = useCallback(() => {
    const audio = audioRef.current;
    if (audio === null) return;
    const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
    const current = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const progress = duration > 0 ? Math.min(100, (current / duration) * 100) : 0;
    if (seekRef.current !== null) {
      seekRef.current.value = String(current);
    }
    if (elapsedRef.current !== null) {
      elapsedRef.current.textContent = `${formatMediaTime(current)} / ${
        duration > 0 ? formatMediaTime(duration) : "--:--"
      }`;
    }
    playedRef.current?.style.setProperty("--audio-played", `${progress}%`);
  }, []);

  const loadMetadata = useCallback(() => {
    const duration = audioRef.current?.duration ?? 0;
    setDurationSeconds(Number.isFinite(duration) && duration > 0 ? duration : 0);
    syncProgress();
  }, [syncProgress]);

  const stopProgress = useCallback(() => {
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = null;
    }
  }, []);

  const followProgress = useCallback(() => {
    syncProgress();
    const audio = audioRef.current;
    if (audio !== null && !audio.paused && !audio.ended) {
      frameRef.current = requestAnimationFrame(followProgress);
    } else {
      frameRef.current = null;
    }
  }, [syncProgress]);

  useEffect(() => {
    return () => {
      stopProgress();
      audioRef.current?.pause();
    };
  }, [stopProgress]);

  const togglePlayback = (): void => {
    const audio = audioRef.current;
    if (audio === null || unavailable) return;
    if (audio.paused) {
      void audio.play().catch(() => {
        setPlaying(false);
        setUnavailable(true);
      });
    } else {
      audio.pause();
    }
  };

  return (
    <figure className={`media-figure audio${unavailable ? " unavailable" : ""}`}>
      <audio
        ref={audioRef}
        className="audio-message-native"
        src={mediaSrc(path)}
        preload="metadata"
        title={path}
        onLoadedMetadata={loadMetadata}
        onDurationChange={loadMetadata}
        onTimeUpdate={syncProgress}
        onPlay={() => {
          setPlaying(true);
          stopProgress();
          followProgress();
        }}
        onPause={() => {
          setPlaying(false);
          stopProgress();
          syncProgress();
        }}
        onEnded={() => {
          setPlaying(false);
          stopProgress();
          syncProgress();
        }}
        onError={(event) => {
          setPlaying(false);
          setDurationSeconds(0);
          setUnavailable(true);
        }}
      />
      <button
        className="audio-message-play"
        type="button"
        aria-label={
          unavailable
            ? "Voice note unavailable"
            : playing
              ? "Pause voice note"
              : "Play voice note"
        }
        aria-pressed={playing}
        disabled={unavailable}
        onClick={togglePlayback}
      >
        {playing ? (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4.5 3.5h2.25v9H4.5zm4.75 0h2.25v9H9.25z" />
          </svg>
        ) : (
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M5 3.1v9.8L12.4 8z" />
          </svg>
        )}
      </button>
      <span
        className="audio-message-time"
        ref={elapsedRef}
        aria-live={unavailable ? "polite" : "off"}
      >
        {unavailable ? "unavailable" : "0:00 / --:--"}
      </span>
      <div className="audio-message-scrub">
        <span className="audio-message-wave" aria-hidden="true">
          <AudioWave />
        </span>
        <span
          className="audio-message-wave audio-message-wave-played"
          ref={playedRef}
          aria-hidden="true"
        >
          <AudioWave />
        </span>
        <input
          ref={seekRef}
          className="audio-message-seek"
          type="range"
          min="0"
          max={durationSeconds}
          step="0.01"
          defaultValue="0"
          aria-label="Seek voice note"
          disabled={durationSeconds <= 0 || unavailable}
          onInput={(event) => {
            const audio = audioRef.current;
            if (audio === null) return;
            audio.currentTime = Number(event.currentTarget.value);
            syncProgress();
          }}
        />
      </div>
      <DownloadButton path={path} />
    </figure>
  );
}

/**
 * Several images render as a viewer: the selected one large, the rest
 * as clickable thumbnails on the side. New images select themselves as
 * they arrive during generation.
 */
function MediaActions({ path, cwd }: { readonly path: string; readonly cwd?: string }): ReactNode {
  if (!cwd) return null;
  return <span className="media-file-actions">
    <button onClick={() => void window.agenc.messageFileAction(cwd, path, "reveal")}>{window.agenc.platform === "darwin" ? "Show in Finder" : "Show in folder"}</button>
    {/\.(?:png|jpe?g|gif|webp|avif|mp4|webm|mov|m4v)$/i.test(path) &&
      <button onClick={() => void window.agenc.messageFileAction(cwd, path, "open")}>Open</button>}
  </span>;
}

function MediaGallery({
  images,
  onOpen,
  cwd,
}: {
  readonly images: readonly string[];
  readonly onOpen: (path: string) => void;
  readonly cwd?: string;
}): ReactNode {
  const [selected, setSelected] = useState(0);
  // Broken lives in state, never as an inline style: an image that fails
  // must be able to come back, and the viewer must survive one that cannot.
  const [broken, setBroken] = useState<readonly string[]>([]);
  const markBroken = useCallback((path: string) => {
    setBroken((current) =>
      current.includes(path) ? current : [...current, path],
    );
  }, []);
  const live = images.filter((path) => !broken.includes(path));
  const countRef = useRef(live.length);
  useEffect(() => {
    if (live.length > countRef.current) {
      setSelected(live.length - 1);
    }
    countRef.current = live.length;
  }, [live.length]);
  const index = Math.min(selected, live.length - 1);
  const current = live[index] ?? live[0];
  if (current === undefined) return null;
  return (
    <div className="media-gallery">
      <figure className="media-figure main">
        <MediaImage
          key={current}
          path={current}
          onBroken={markBroken}
          onClick={() => onOpen(current)}
        />
        <DownloadButton path={current} />
        <MediaActions path={current} cwd={cwd} />
      </figure>
      <div className="media-thumbs">
        {live.map((path, position) => (
          <button
            key={path}
            className={`media-thumb ${position === index ? "on" : ""}`}
            title={path}
            onClick={() => setSelected(position)}
          >
            <MediaImage path={path} onBroken={markBroken} />
          </button>
        ))}
      </div>
    </div>
  );
}

function MediaStrip({
  paths,
  align,
  onOpen,
  cwd,
}: {
  readonly paths: readonly string[];
  readonly align?: "end";
  readonly onOpen: (path: string) => void;
  readonly cwd?: string;
}): ReactNode {
  const [broken, setBroken] = useState<readonly string[]>([]);
  const markBroken = useCallback((path: string) => {
    setBroken((current) =>
      current.includes(path) ? current : [...current, path],
    );
  }, []);
  if (paths.length === 0) return null;
  const images = paths.filter(
    (path) => mediaKind(path) === "image" && !broken.includes(path),
  );
  const av = paths.filter((path) => mediaKind(path) !== "image");
  return (
    <div className={`msg-media ${align === "end" ? "end" : ""}`}>
      {images.length > 1 ? (
        <MediaGallery images={images} onOpen={onOpen} cwd={cwd} />
      ) : (
        images.map((path) => (
          <figure className="media-figure" key={path}>
            <MediaImage
              path={path}
              onBroken={markBroken}
              onClick={() => onOpen(path)}
            />
            <DownloadButton path={path} />
            <MediaActions path={path} cwd={cwd} />
          </figure>
        ))
      )}
      {av.map((path) =>
        mediaKind(path) === "video" ? (
          <VideoFigure key={path} path={path} cwd={cwd} onOpen={onOpen} />
        ) : (
          <AudioMessage key={path} path={path} />
        ),
      )}
    </div>
  );
}

function VideoFigure({ path, cwd, onOpen }: {
  readonly path: string;
  readonly cwd?: string;
  readonly onOpen: (path: string) => void;
}): ReactNode {
  const [broken, setBroken] = useState(false);
  const [aspectRatio, setAspectRatio] = useState("16 / 9");
  if (broken) return null;
  return <figure className="media-figure video-figure">
    <video
      src={mediaSrc(path)}
      controls
      preload="metadata"
      muted
      playsInline
      title={path}
      style={{ aspectRatio }}
      onLoadedMetadata={(event) => {
        const { videoWidth, videoHeight } = event.currentTarget;
        if (videoWidth > 0 && videoHeight > 0) setAspectRatio(`${videoWidth} / ${videoHeight}`);
      }}
      onClick={(event) => {
        // Leave Chromium's native controls usable at the bottom of the video.
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientY < bounds.bottom - 48) onOpen(path);
      }}
      onError={() => setBroken(true)}
    />
    <DownloadButton path={path} />
    <MediaActions path={path} cwd={cwd} />
  </figure>;
}

/** Fullscreen image viewer: click anywhere or Esc to close. */
function Lightbox({
  path,
  onClose,
  cwd,
}: {
  readonly path: string;
  readonly onClose: () => void;
  readonly cwd?: string;
}): ReactNode {
  useBrowserSuspension(true);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="media-lightbox" onClick={onClose}>
      {mediaKind(path) === "video" ? <video src={mediaSrc(path)} controls autoPlay muted playsInline preload="metadata" onClick={(event) => event.stopPropagation()} /> : <img
        src={path.startsWith("blob:") ? path : mediaSrc(path)} alt="" onClick={(event) => event.stopPropagation()} />}
      <div className="media-lightbox-bar" onClick={(event) => event.stopPropagation()}>
        {!path.startsWith("blob:") ? <><DownloadButton path={path} /><MediaActions path={path} cwd={cwd} /></> : null}
        <button className="media-dl" title="Close (Esc)" onClick={onClose}>
          ✕
        </button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * The projection may append an empty assistant shell or a status row after a
 * tool starts. Find the latest still-running call inside the current turn,
 * but stop once actual assistant copy means the model is writing again.
 */
export function activeToolName(
  items: readonly TranscriptItem[],
  streaming: boolean,
): string | null {
  if (!streaming) return null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.kind === "user" || item.kind === "turn-result") return null;
    if (item.kind === "assistant" && item.text.trim().length > 0) return null;
    if (
      item.kind === "tool" &&
      item.toolName !== "TodoWrite" &&
      item.state === "running"
    ) {
      return item.toolName;
    }
  }
  return null;
}

/**
 * Whether the running turn has shown anything yet: a tool call or a word of
 * assistant text since the user's message. Before that the ticker is the
 * bare activity ring; from then on it is a verb, and the ring is gone.
 */
export function turnHasActivity(items: readonly TranscriptItem[]): boolean {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined) continue;
    if (item.kind === "user") return false;
    if (item.kind === "tool") return true;
    if (item.kind === "assistant" && item.text.trim().length > 0) return true;
  }
  return false;
}

/*
 * What the ticker says when no tool is running. Silence from the model is a
 * thinking phrase; text still arriving is a writing phrase. Each pool is
 * short, lowercase, and rotates on a slow clock so a long stretch does not
 * read as one frozen word.
 */
const THINKING_PHRASES: readonly string[] = [
  "thinking",
  "reasoning",
  "pondering",
  "weighing options",
  "connecting the dots",
  "working it out",
  "considering",
  "mulling it over",
];
const WRITING_PHRASES: readonly string[] = [
  "writing",
  "drafting",
  "composing",
  "putting it into words",
  "shaping the answer",
  "spelling it out",
];
/** How long one phrase holds before the pool hands over to the next. */
const PHRASE_HOLD_MS = 8000;
/** Text that grew this recently still counts as writing. */
const WRITING_RECENT_MS = 2500;

/** One phrase from a pool: held for PHRASE_HOLD_MS, then the next in line.
 *  The seed shifts the starting point so successive turns do not all open
 *  on the same word. */
export function rotatingPhrase(
  pool: readonly string[],
  phaseElapsedMs: number,
  seed: number,
): string {
  if (pool.length === 0) return "";
  const steps = Math.floor(Math.max(0, phaseElapsedMs) / PHRASE_HOLD_MS);
  return pool[(Math.abs(Math.trunc(seed)) + steps) % pool.length] ?? pool[0]!;
}

/** Live "verb · elapsed · tokens" line while the turn streams. The verb
 *  follows the action; before the first action there is only the ring. */
/**
 * The rotating line exists for the silence before the first result. The
 * moment real content is in the chat it bows out — softly, not by
 * vanishing between two frames.
 */
function GoalThoughtGate({
  text,
  show,
}: {
  readonly text: string;
  readonly show: boolean;
}): ReactNode {
  const [mounted, setMounted] = useState(show);
  useEffect(() => {
    if (show) {
      setMounted(true);
      return;
    }
    const timer = setTimeout(() => setMounted(false), 320);
    return () => clearTimeout(timer);
  }, [show]);
  if (!mounted) return null;
  return (
    <div className={show ? "" : "goal-thought-exit"}>
      <GoalThought text={text} />
    </div>
  );
}

/** The run's live line: sentences hand over with a soft cross-fade. */
function GoalThought({ text }: { readonly text: string }): ReactNode {
  const [shown, setShown] = useState(text);
  const [leaving, setLeaving] = useState<string | null>(null);
  useEffect(() => {
    if (text === shown) return;
    setLeaving(shown);
    setShown(text);
    const timer = setTimeout(() => setLeaving(null), 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  return (
    <div className="goal-thought">
      {leaving !== null && (
        <span className="goal-thought-line out" key={`out-${leaving}`}>
          {leaving}
        </span>
      )}
      <span
        className={`goal-thought-line ${leaving !== null ? "in" : ""}`}
        key={`in-${shown}`}
      >
        {shown}
      </span>
    </div>
  );
}

/**
 * One live label: a short lowercase action phrase ("writing", "reading
 * context", "running commands") whose replacement glides in and whose ink
 * carries the moving reflection. The phrase is the whole ticker; no streamed
 * text rides beside it, and no ring sits in front of it.
 */
export function TransientActivityLabel({ text, announce = true }: { readonly text: string; readonly announce?: boolean }): ReactNode {
  const [label, setLabel] = useState({ current: text, previous: null as string | null });
  useEffect(() => {
    setLabel(current => current.current === text ? current : { current: text, previous: current.current });
    const timer = setTimeout(() => setLabel(current => ({ ...current, previous: null })), 220);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <span
      className="ticker-activity tooling"
      {...(announce ? { role: "status", "aria-live": "polite" as const, "aria-atomic": true, "aria-label": text } : { "aria-hidden": true })}
    >
      {label.previous !== null && <span className="ticker-activity-line out" key={`out-${label.previous}`} aria-hidden="true">
        <span className="ticker-activity-ink">{label.previous}</span>
      </span>}
      <span className="ticker-activity-line in" key={label.current} aria-hidden="true">
        <span className="ticker-activity-ink">{label.current}</span>
      </span>
    </span>
  );
}

/**
 * After this long in one uninterrupted reasoning stretch the ticker says that
 * no text has arrived yet. A 45-minute grok turn showed twenty tokens and a
 * timer; the app was right, but it read as a hang (agenc-core #2200).
 */
export const QUIET_REASONING_HINT_MS = 120_000;

export function quietReasoningHint(
  phase: string,
  phaseForMs: number,
): string | null {
  if (phase !== "thinking" || phaseForMs < QUIET_REASONING_HINT_MS) return null;
  return "no text yet, the model is reasoning";
}

/**
 * Which phrase a turn's ticker opens on: the session and how many messages
 * the user has sent. Fixed for the whole turn, so moving between the inline
 * and the pinned ticker, or the turn's start time arriving, does not flip it.
 */
export function tickerPhraseSeed(sessionKey: string, items: readonly TranscriptItem[]): number {
  let seed = 0;
  for (const char of sessionKey) seed = (seed * 31 + char.charCodeAt(0)) | 0;
  for (const item of items) if (item.kind === "user") seed += 1;
  return seed;
}

/** Samples older than this leave the ticker's rate window. */
export const TICKER_RATE_WINDOW_MS = 8000;
/**
 * A rate over less time than this is one chunk arriving, not a speed: at the
 * start of a turn the window spans a few milliseconds and one delta read as
 * hundreds of tokens per second.
 */
export const TICKER_RATE_MIN_SPAN_MS = 2000;

/**
 * The writing speed the ticker shows: growth of the streamed-text estimate
 * over the window, or undefined while the window is too short to mean one.
 */
export function streamedTokenRate(
  samples: readonly { readonly t: number; readonly tokens: number }[],
  now: number,
  tokens: number,
): number | undefined {
  const first = samples[0];
  if (first === undefined || now - first.t < TICKER_RATE_MIN_SPAN_MS) return undefined;
  return Math.max(0, ((tokens - first.tokens) / (now - first.t)) * 1000);
}

/**
 * The ticker's one metric after the verb and the timer. A Goal run passes
 * its usage ledger (`runTokens`): every model call's whole prompt plus its
 * output, booked when the call ends. Its change per second is tokens billed,
 * not writing speed (one call booked inside the window read as 5,210 tok/s),
 * so a run shows its count and never a rate.
 */
/**
 * How much the running turn has written so far: the last assistant row with
 * words in it, inside that turn. The projection may append an empty shell
 * after a tool call; that shell is neither live text nor a token count. The
 * turn starts after the last message from the person or the last turn's end,
 * so a new turn that has not written yet counts nothing, not the previous
 * answer.
 */
export function liveAssistant(
  items: readonly TranscriptItem[],
  streaming: boolean,
): Extract<TranscriptItem, { kind: "assistant" }> | undefined {
  if (!streaming) return undefined;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!;
    if (item.kind === "user" || item.kind === "turn-result") return undefined;
    if (item.kind === "assistant" && item.text.trim().length > 0) return item;
  }
  return undefined;
}

export function liveStreamedChars(items: readonly TranscriptItem[], streaming: boolean): number {
  return liveAssistant(items, streaming)?.text.length ?? 0;
}

/** "1 token", "12 tokens", "1.2k tokens". */
export function tokenCountText(value: number): string {
  return `${formatCount(value)} ${value === 1 ? "token" : "tokens"}`;
}

export function tickerMetric(input: {
  readonly tokens: number;
  readonly rate: number | undefined;
  readonly runTokens: boolean;
}): { readonly kind: "rate"; readonly value: number } | { readonly kind: "count"; readonly value: number } | null {
  if (input.tokens <= 0) return null;
  if (!input.runTokens && input.rate !== undefined && input.rate >= 0.5) {
    return { kind: "rate", value: input.rate };
  }
  return { kind: "count", value: input.tokens };
}

function TurnTicker({
  seed,
  startedAt,
  streamedChars,
  runningTool,
  labelOverride,
  tokensOverride,
  agentsWorking,
  plain,
  work,
  workCwd,
  formatStep,
  onOpenChild,
}: {
  readonly plain?: boolean;
  /** The chat look: the running turn's latest work, said on this row (product decision, 2026-11-18, "one row"). */
  readonly work?: TimelineGroup;
  readonly workCwd?: string;
  readonly formatStep?: (ms: number) => string;
  /** Opens one of the agent's own sub-agents from the work's rows. */
  readonly onOpenChild?: ((part: ChildPart) => void) | undefined;
  readonly seed: number;
  readonly startedAt: number | undefined;
  readonly streamedChars: number;
  readonly runningTool: string | null;
  /** A goal run narrates through here: one line of what is happening now. */
  readonly labelOverride?: string;
  /** Real run usage, in place of the streamed-character estimate. */
  readonly tokensOverride?: number;
  /**
   * Live spawned-agent count. While the swarm works the ticker drops its
   * verb: the words become "N agents working" with a moving blue light,
   * and clicking them opens the agents tray.
   */
  readonly agentsWorking?: number;
}): ReactNode {
  const [, forceRender] = useState(0);
  const [workOpen, setWorkOpen] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => forceRender((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = startedAt !== undefined ? Date.now() - startedAt : 0;
  const tokens = tokensOverride ?? Math.round(streamedChars / 4);
  // The token count at each render over the last few seconds, for the rate.
  const samplesRef = useRef<{ t: number; tokens: number }[]>([]);
  const now = Date.now();
  const samples = samplesRef.current;
  samples.push({ t: now, tokens });
  while (samples.length > 0 && now - samples[0]!.t > TICKER_RATE_WINDOW_MS) samples.shift();
  const metric = tickerMetric({
    tokens,
    rate: streamedTokenRate(samples, now, tokens),
    runTokens: tokensOverride !== undefined,
  });
  // Text that stopped growing is not being written: the model is thinking
  // between tools or before its next sentence, and the word says so.
  const growthRef = useRef<{ chars: number; at: number }>({
    chars: streamedChars,
    at: 0,
  });
  if (streamedChars !== growthRef.current.chars) {
    growthRef.current = { chars: streamedChars, at: now };
  }
  const writingNow = tokens > 0 && now - growthRef.current.at < WRITING_RECENT_MS;
  let phase: "tool" | "override" | "writing" | "thinking";
  if (runningTool !== null) phase = "tool";
  else if (labelOverride !== undefined) phase = "override";
  else if (writingNow) phase = "writing";
  else phase = "thinking";
  const phaseRef = useRef<{ phase: string; since: number }>({ phase, since: now });
  if (phaseRef.current.phase !== phase) phaseRef.current = { phase, since: now };
  // The chat look keeps the lowercase smart verbs beside the AgenC mark (product decision, 2026-11-18); the plain
  // timeline without the look still says "Working".
  const look = plain === true && motionEnabled();
  let verb: string;
  if (phase === "tool") verb = activityVerb(runningTool as string);
  else if (phase === "override") verb = labelOverride as string;
  else if (plain && !look) verb = "Working";
  else if (phase === "writing") {
    verb = rotatingPhrase(WRITING_PHRASES, now - phaseRef.current.since, seed);
  } else {
    verb = rotatingPhrase(THINKING_PHRASES, now - phaseRef.current.since, seed);
  }
  const hint = plain ? null : quietReasoningHint(phase, now - phaseRef.current.since);
  if (agentsWorking !== undefined && agentsWorking > 0) {
    return (
      <div className="turn-ticker">
        <button
          type="button"
          className="agents-working"
          title="Open the agents panel"
          onClick={() =>
            window.dispatchEvent(new Event("agenc:agents-pane-open"))
          }
        >
          {agentsWorking} {agentsWorking === 1 ? "agent" : "agents"} working
        </button>
        {` · ${formatDuration(elapsed)}`}
      </div>
    );
  }
  // The verb speaks from the first second: before any token or tool call
  // the model is thinking, and a turn that shows only a timer reads as
  // stuck.
  // The chat look leads with the AgenC mark (owner pick, "Trace"), then the verb.
  const inline = look && work !== undefined ? liveWorkSummary(work, activityVerb) : null;
  return (
    <>
    <div className="turn-ticker">
      {look && <span className="ticker-mark" aria-hidden="true"><AgencTraceMark /></span>}
      <TransientActivityLabel text={verb} announce={!look} />
      {inline !== null && <>{" · "}<LiveWorkButton summary={inline} open={workOpen} onToggle={() => setWorkOpen((value) => !value)} /></>}
      {` · ${formatDuration(elapsed)}`}
      {/* One live metric, not a data strip: while the rate is readable
          it REPLACES the running token count (which already lives in
          the composer's token core). The number carries the emphasis,
          the unit stays quiet. */}
      {metric?.kind === "rate" ? (
        <span className="ticker-rate">
          {" · "}
          <span className="ticker-rate-num">
            {metric.value >= 10 ? Math.round(metric.value) : metric.value.toFixed(1)}
          </span>
          {" tok/s"}
        </span>
      ) : (
        metric?.kind === "count" && ` · ${tokenCountText(metric.value)}`
      )}
      {hint !== null ? ` · ${hint}` : null}
    </div>
    {inline !== null && workOpen && work !== undefined && (
      <div className="tl-live-work-steps">
        <StepList cwd={workCwd} steps={work.steps} onOpenChild={onOpenChild} {...(formatStep !== undefined ? { format: formatStep } : {})} />
      </div>
    )}
    </>
  );
}

function CopyButton({ text }: { readonly text: string }): ReactNode {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className={`msg-action ${copied ? "copied" : ""}`}
      title="Copy the response"
      onClick={() => {
        // Feedback first, transport second: the green tick is the click
        // indicator, and Electron's clipboard (unlike the renderer's
        // activation-gated navigator API) never quietly rejects.
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
        void window.agenc.clipboardWrite(text).catch(() => {});
      }}
    >
      {copied ? (
        "✓"
      ) : (
        <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
          <rect
            x="5.5"
            y="5.5"
            width="8"
            height="8"
            rx="1.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M10.5 3.5v-1a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </svg>
      )}
    </button>
  );
}

/**
 * The floating menu over a text selection: copy the exact selection, the
 * whole message (plain or as markdown), or hand the selection to the
 * composer as context — the reference pattern, in this chat.
 */
function SelectionMenu({
  containerRef,
  rawTextById,
  onAttach,
}: {
  readonly containerRef: React.RefObject<HTMLDivElement | null>;
  readonly rawTextById: ReadonlyMap<string, string>;
  readonly onAttach?: ((text: string) => void) | undefined;
}): ReactNode {
  const [menu, setMenu] = useState<{
    readonly top: number;
    readonly left: number;
    readonly text: string;
    readonly messagePlain: string;
    readonly messageRaw: string;
  } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);

  useEffect(() => {
    const onMouseUp = (): void => {
      window.setTimeout(() => {
        const selection = window.getSelection();
        const container = containerRef.current;
        const text = selection?.toString() ?? "";
        if (
          selection === null ||
          container === null ||
          selection.rangeCount === 0 ||
          text.trim().length === 0
        ) {
          return;
        }
        const range = selection.getRangeAt(0);
        if (!container.contains(range.commonAncestorContainer)) return;
        const anchor =
          range.commonAncestorContainer instanceof Element
            ? range.commonAncestorContainer
            : range.commonAncestorContainer.parentElement;
        const messageEl = anchor?.closest("[data-item-id]") ?? null;
        // The sent bubble also contains controls. Copy only its complete, unclipped text.
        const plain = messageEl?.querySelector(".msg-user-text")?.textContent ?? messageEl?.textContent ?? text;
        const itemId = messageEl?.getAttribute("data-item-id") ?? "";
        const rect = range.getBoundingClientRect();
        setMenu({
          top: Math.min(rect.bottom + 8, window.innerHeight - 200),
          left: Math.max(8, Math.min(rect.left, window.innerWidth - 250)),
          text,
          messagePlain: plain,
          messageRaw: rawTextById.get(itemId) ?? plain,
        });
      }, 0);
    };
    const onMouseDown = (event: MouseEvent): void => {
      if (
        !(event.target instanceof Element) ||
        event.target.closest(".sel-menu") === null
      ) {
        setMenu(null);
        setFlash(null);
      }
    };
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [containerRef, rawTextById]);

  if (menu === null) return null;
  const act = (label: string, run: () => void): void => {
    run();
    setFlash(label);
    window.setTimeout(() => {
      setMenu(null);
      setFlash(null);
      window.getSelection()?.removeAllRanges();
    }, 450);
  };
  const rows: readonly {
    readonly label: string;
    readonly run: () => void;
  }[] = [
    {
      label: "Copy",
      run: () => void window.agenc.clipboardWrite(menu.text).catch(() => {}),
    },
    {
      label: "Copy message",
      run: () =>
        void window.agenc.clipboardWrite(menu.messagePlain).catch(() => {}),
    },
    {
      label: "Copy as Markdown",
      run: () =>
        void window.agenc.clipboardWrite(menu.messageRaw).catch(() => {}),
    },
    ...(onAttach !== undefined
      ? [
          {
            label: "Attach as context",
            run: () => onAttach(menu.text),
          },
        ]
      : []),
  ];
  return createPortal(
    <div className="sel-menu" style={{ top: menu.top, left: menu.left }}>
      {rows.map((row) => (
        <button
          key={row.label}
          className={`sel-menu-item ${flash === row.label ? "done" : ""}`}
          onClick={() => act(row.label, row.run)}
        >
          {flash === row.label ? `${row.label} \u2713` : row.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** The last turn's end row, unless the person has written since: that answer is the newest. */
export function latestTurnResultId(items: readonly TranscriptItem[]): string | undefined {
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    if (item.kind === "user") return undefined;
    if (item.kind === "turn-result") return item.id;
  }
  return undefined;
}

/** Copy only the assistant text belonging to this footer's turn. */
export function assistantTextForTurn(
  items: readonly TranscriptItem[],
  index: number,
  showCostInGoals = false,
): string {
  const result = items[index];
  if (result?.kind !== "turn-result") return "";
  const text: string[] = [];
  for (let i = index - 1; i >= 0; i -= 1) {
    const item = items[i]!;
    // Older snapshots lack turn identity, so retain explicit row boundaries.
    if (item.kind === "user") break;
    if (item.kind === "turn-result") {
      if (result.turnId !== undefined && item.turnId === result.turnId) continue;
      break;
    }
    if ("turnId" in item && result.turnId !== undefined &&
      item.turnId !== undefined && item.turnId !== result.turnId) break;
    if (item.kind === "assistant" && item.text.trim().length > 0) text.push(transcriptDisplayText(item, showCostInGoals));
  }
  return text.reverse().join("\n\n");
}

/** The plan steps a TodoWrite/TaskUpdate call closed, and what stands next. */
export function stepClosedBy(
  items: readonly TranscriptItem[],
  index: number,
): { readonly done: readonly string[]; readonly next: string | undefined } | null {
  const item = items[index];
  if (item?.kind !== "tool") return null;
  if (item.toolName !== "TodoWrite" && item.toolName !== "TaskUpdate") {
    return null;
  }
  const before = latestTodos(items.slice(0, index));
  const after = latestTodos(items.slice(0, index + 1));
  const wasDone = new Set(
    before
      .filter((todo) => todo.status === "completed")
      .map((todo) => todo.content),
  );
  const done = after
    .filter((todo) => todo.status === "completed" && !wasDone.has(todo.content))
    .map((todo) => todo.content);
  if (done.length === 0) return null;
  const next =
    after.find((todo) => todo.status === "in_progress")?.content ??
    after.find((todo) => todo.status === "pending")?.content;
  return { done, next };
}

/** The line shown for a step the model closed without commenting. */
export function stepReportText(step: {
  readonly done: readonly string[];
  readonly next: string | undefined;
}): string {
  const done = step.done.join(", ");
  return step.next === undefined
    ? `Completed: ${done}. That was the last step.`
    : `Completed: ${done}. Next: ${step.next}.`;
}

/**
 * Which short assistant notes render as messages and which fold into the
 * ticker as activity narration.
 *
 * Between tool calls, a note of up to 200 characters is progress chatter and
 * only the turn's closing answer survives. That rule used to swallow the one
 * note people actually wait for on a long plan: the sentence the model writes
 * when it marks a step completed, saying what it finished and what comes
 * next. The transcript stayed empty until the whole plan was done. Now the
 * note right before or right after a TodoWrite/TaskUpdate that completes a
 * step always renders, whatever its length, and when the model closes a step
 * without a word the tool row carries a synthesized "Completed … Next …"
 * line instead, keyed by that tool call's id.
 */
export function planNarration(
  items: readonly TranscriptItem[],
  streaming: boolean,
): {
  readonly absorbedNoteIds: ReadonlySet<string>;
  readonly stepReportByToolId: ReadonlyMap<string, string>;
  /** Notes that report a closed plan step; they render as the progress trail. */
  readonly stepNoteIds: ReadonlySet<string>;
} {
  const NOTE_MAX_CHARS = 200;
  const absorbedNoteIds = new Set<string>();
  const stepReportByToolId = new Map<string, string>();
  const stepNoteIds = new Set<string>();
  let toolWorkOpen = false;
  let pendingNotes: { readonly id: string; readonly text: string }[] = [];
  // A step the model just closed and has not commented on yet.
  let openStep: { readonly toolId: string; readonly text: string } | null =
    null;
  const closeToolWork = (keepLastAsMessage: boolean): void => {
    const release = keepLastAsMessage ? pendingNotes.pop() : undefined;
    if (!toolWorkOpen) {
      for (const note of pendingNotes) absorbedNoteIds.delete(note.id);
    }
    if (release !== undefined) absorbedNoteIds.delete(release.id);
    pendingNotes = [];
    toolWorkOpen = false;
  };
  const settleOpenStep = (): void => {
    if (openStep === null) return;
    stepReportByToolId.set(openStep.toolId, openStep.text);
    openStep = null;
  };
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    if (item.kind === "assistant") {
      const text = item.text.trim();
      if (text.length === 0) continue;
      if (openStep !== null) {
        // The model's own report on the step it just closed: it renders
        // whatever its length, and the step needs no synthesized line.
        openStep = null;
        stepNoteIds.add(item.id);
        continue;
      }
      if (toolWorkOpen && text.length <= NOTE_MAX_CHARS) {
        pendingNotes.push({ id: item.id, text });
        absorbedNoteIds.add(item.id);
        continue;
      }
      closeToolWork(false);
      continue;
    }
    if (item.kind === "turn-result") {
      settleOpenStep();
      closeToolWork(true);
      continue;
    }
    if (item.kind === "user" || item.kind === "error") {
      settleOpenStep();
      closeToolWork(false);
      continue;
    }
    if (item.kind !== "tool") continue;
    const step = stepClosedBy(items, index);
    if (step !== null) {
      settleOpenStep();
      const preceding = pendingNotes.pop();
      if (preceding !== undefined) {
        // The model reported before it marked the step; that note is the
        // report.
        absorbedNoteIds.delete(preceding.id);
        stepNoteIds.add(preceding.id);
      } else {
        openStep = { toolId: item.id, text: stepReportText(step) };
      }
    }
    if (item.toolName === "TodoWrite") continue;
    // Any other call after a silent close means no report is coming.
    if (openStep !== null && openStep.toolId !== item.id) settleOpenStep();
    toolWorkOpen = true;
    // A following call proves every pending line was progress, not the
    // answer. The ids remain absorbed; only the pending list is reset.
    pendingNotes = [];
  }
  // Legacy snapshots may omit the terminal bookkeeping row. Once the
  // session is idle, its final short assistant message is still an answer,
  // and a step still waiting for its note gets the synthesized line.
  if (!streaming) {
    settleOpenStep();
    closeToolWork(true);
  }
  return { absorbedNoteIds, stepReportByToolId, stepNoteIds };
}

/** All derived UI uses the same safe projection, including links and previews. */
export function visibleTranscriptItemsFrom(
  items: readonly TranscriptItem[],
  streaming = false,
): readonly TranscriptItem[] {
  const nativeToolTurns = new Set<number>();
  let turn = 0;
  for (const item of items) {
    if (item.kind === "user") turn += 1;
    if (item.kind === "tool") nativeToolTurns.add(turn);
  }
  const lastTurn = turn;
  turn = 0;
  return items.map((item) => {
    if (item.kind === "user") turn += 1;
    if (item.kind !== "assistant") return item;
    const live = streaming && turn === lastTurn;
    const visible = visibleToolCallEchoText(item.text, live);
    if (!visible.hidden) return item;
    // Hiding an echo must not turn a tool-only, unexecuted reply into an
    // apparently successful empty answer. Tool status comes only from events.
    const text = !live && visible.text.trim() === "" && !nativeToolTurns.has(turn)
      ? "The model returned tool-call markup as text. No tool execution was recorded."
      : visible.text;
    return { ...item, text };
  });
}

// Presentation only: accounting and streamed token estimates use the original text.
function transcriptDisplayText(
  item: Extract<TranscriptItem, { kind: "assistant" | "user" }>,
  showCostInGoals: boolean,
): string {
  return item.kind === "assistant" && item.id.startsWith("goal-result:")
    ? goalNarrationDisplayText(item.text, showCostInGoals)
    : item.text;
}

type AssistantItem = Extract<TranscriptItem, { kind: "assistant" }>;

function assistantMarkdownText(item: AssistantItem, showCost: boolean): string {
  return stripMediaMarkdown(unwrapToolCallEcho(transcriptDisplayText(item, showCost)));
}

interface AssistantPresentation {
  readonly cwd?: string;
  readonly showCost: boolean;
  readonly markdown: string;
  readonly media: readonly string[];
  readonly links: readonly string[];
}

const presentationCache = new WeakMap<AssistantItem, AssistantPresentation>();
const mediaExtension = new RegExp(`\\.(?:${MEDIA_EXTENSIONS})\\b`, "i");

// The projection replaces edited items. The rail, message and link cards can
// share their scans for one revision without retaining old messages or deltas.
function timelinePresentation(item: AssistantItem, cwd: string | undefined, showCost: boolean): AssistantPresentation {
  const cached = presentationCache.get(item);
  if (cached && cached.cwd === cwd && cached.showCost === showCost) return cached;
  const result = {
    cwd, showCost, markdown: assistantMarkdownText(item, showCost),
    media: mediaExtension.test(item.text) ? mediaPathsFrom(item.text) : [],
    // A web link stays a link in the prose; only a page on this computer gets a card.
    links: /\.x?htm/i.test(item.text) ? linkTargetsFrom(item.text, cwd, false) : [],
  };
  presentationCache.set(item, result);
  return result;
}

export function promptNavigationItemsFrom(
  items: readonly TranscriptItem[],
  showCostInGoals = false,
  markdownOf = assistantMarkdownText,
): readonly PromptNavigationItem[] {
  const prompts: Array<{
    readonly id: string;
    readonly label: string;
    readonly preview?: string;
  }> = [];
  let promptIndex = -1;

  for (const item of items) {
    if (item.kind === "user") {
      const visible = visibleUserMessageFrom(item.text).text
        .replace(/\s+/g, " ")
        .trim();
      prompts.push({
        id: item.id,
        label: visible.length > 0 ? visible : "Attachment prompt",
      });
      promptIndex = prompts.length - 1;
      continue;
    }
    if (item.kind !== "assistant" || promptIndex < 0) continue;
    const preview = markdownOf(item, showCostInGoals).trim();
    if (preview.length === 0) continue;
    const prompt = prompts[promptIndex];
    if (prompt !== undefined) prompts[promptIndex] = { ...prompt, preview };
  }

  return prompts;
}

type UserItem = Extract<TranscriptItem, { kind: "user" }>;
const NO_MEDIA: readonly string[] = [];

const ChatUserMessage = memo(function ChatUserMessage({ item, mediaPaths, onRetry, streaming, openPicture, cwd, restore, textOnly, sendFailureHidden = false }: {
  readonly textOnly?: boolean;
  readonly item: UserItem;
  /** The turn's own Failed line already says why this send was refused. */
  readonly sendFailureHidden?: boolean;
  readonly mediaPaths: readonly string[];
  readonly onRetry?: (item: UserItem) => boolean;
  readonly streaming: boolean;
  readonly openPicture: (path: string, source?: HTMLElement) => void;
  readonly cwd?: string;
  readonly restore?: ReactNode;
}): ReactNode {
  const text = item.text.split("\n")
    .filter(line => !line.startsWith("![attachment](") || !imageAttachmentPathsFromContent(line).length)
    .join("\n");
  const presentation = visibleUserMessageFrom(text);
  const hasVisibleCopy = presentation.text.length > 0;
  const hasVoice = mediaPaths.some(path => mediaKind(path) === "audio");
  const pictures = mediaPaths.filter(path => mediaKind(path) === "image");
  return (
    <div
      className={`msg-user-wrap${hasVoice ? " has-voice" : ""}`}
      data-item-id={item.id}
      {...(hasVoice ? { "data-voice-message": "true" } : {})}
    >
      {pictures.length > 0 && <PictureStrip compact part={{ id: item.id, paths: pictures, origin: "attached" }} onOpen={openPicture} />}
      {!textOnly && <FileCards paths={attachedFilesFrom(item.text)} inDesktop />}
      <MediaStrip
        paths={mediaPaths.filter(path => mediaKind(path) !== "image")}
        align="end"
        onOpen={openPicture}
        cwd={cwd}
      />
      {hasVisibleCopy && (
        <div className={`msg-user${item.delivery === "failed" ? " failed" : ""}`}>
          <SentText>{renderUserTextWithMentions(presentation.text)}</SentText>
        </div>
      )}
      {item.delivery === "failed" && !sendFailureHidden && (
        <div className="msg-send-failed">
          <span>{item.failure ?? "Message was not sent."}</span>
          {onRetry && <button
            className="retry"
            disabled={streaming}
            onClick={() => void onRetry(item)}
          >
            Retry
          </button>}
        </div>
      )}
      <PersonActions text={presentation.text} restore={restore} />
    </div>
  );
});

const EMPTY_MESSAGE_PATHS: Readonly<Record<string, ResolvedMessagePath>> = Object.freeze(Object.create(null));
const messagePathCache = new Map<string, Readonly<Record<string, ResolvedMessagePath>>>();

type AssistantRunProps = Pick<ComponentProps<typeof Markdown>,
  "inertLinks" | "incremental" | "runTurnComplete" | "runSessionId" | "runMessageId" | "runPlatform" | "terminalAvailable" | "runShells">;

const AssistantMarkdown = memo(function AssistantMarkdown({ text, live, cwd, onMedia, inDesktop = false, ...run }: {
  readonly text: string;
  readonly live: boolean;
  readonly cwd?: string;
  readonly onMedia: (path: string) => void;
  /** The chat look: a file link opens in Desktop's own pane (chatLinks.ts) instead of the system's folder. */
  readonly inDesktop?: boolean;
} & AssistantRunProps): ReactNode {
  const cacheKey = `${cwd ?? ""}\0${text}`;
  const [resolved, setResolved] = useState<{ key: string; files: Readonly<Record<string, ResolvedMessagePath>> }>(() => ({ key: cacheKey, files: messagePathCache.get(cacheKey) ?? EMPTY_MESSAGE_PATHS }));
  useEffect(() => {
    if (!cwd || live) return;
    const cached = messagePathCache.get(cacheKey);
    if (cached) { setResolved(current => current.key === cacheKey && current.files === cached ? current : { key: cacheKey, files: cached }); return; }
    const candidates = candidatePathsFromText(text);
    if (!candidates.length) { messagePathCache.set(cacheKey, EMPTY_MESSAGE_PATHS); setResolved(current => current.key === cacheKey && current.files === EMPTY_MESSAGE_PATHS ? current : { key: cacheKey, files: EMPTY_MESSAGE_PATHS }); return; }
    if (typeof window.agenc?.resolveMessagePaths !== "function") return;
    let active = true;
    // A lookup that throws synchronously must not take the transcript down with it.
    void Promise.resolve().then(() => window.agenc.resolveMessagePaths(cwd, candidates)).then(resolved => {
      messagePathCache.set(cacheKey, resolved);
      if (messagePathCache.size > 512) messagePathCache.delete(messagePathCache.keys().next().value!);
      if (active) setResolved({ key: cacheKey, files: resolved });
    }).catch(() => {});
    return () => { active = false; };
  }, [cacheKey, cwd, live, text]);
  const onFileClick = useCallback((file: ResolvedMessagePath) => {
    if (cwd) activateMessagePath(file, cwd, onMedia, inDesktop
      ? async (root, path) => openFileInDesktop(path, root)
      : (root, path) => window.agenc.messageFileAction(root, path, "reveal"));
  }, [cwd, onMedia, inDesktop]);
  return <Markdown text={text} live={live} {...run}
    filePaths={resolved.key === cacheKey ? resolved.files : EMPTY_MESSAGE_PATHS} onFileClick={onFileClick} />;
});

/** Shares the transcript's slot, so readiness never moves the composer. */
function SessionOpening({ sessionKey }: { readonly sessionKey?: string }): ReactNode {
  const [visible, setVisible] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    setVisible(false);
    setElapsed(0);
    const start = Date.now();
    const delay = setTimeout(() => setVisible(true), 150);
    const rotation = setInterval(() => setElapsed(Date.now() - start), 8_000);
    return () => { clearTimeout(delay); clearInterval(rotation); };
  }, [sessionKey]);
  if (!visible) return null;
  return <div className="session-opening" aria-label="Opening chat">
    <AgencLogo className="session-opening-logo" />
    <TransientActivityLabel text={rotatingPhrase(["opening chat", "loading conversation", "reading context"], elapsed, 0)} />
  </div>;
}

export function Transcript({
  items: rawItems,
  textOnly = false,
  opening = false,
  announcedError,
  streaming,
  turnStartedAt,
  ticker,
  cwd,
  sessionKey,
  findInChat = false,
  sentMessage,
  onAttachSelection,
  onRetry,
  onRetryChatOpen,
  login,
  recoveryModel, onStopForRecovery, onChangeModel, onCompact,
  onContinue,
  onContinueGoal,
  linkPreviews = true,
  showCostInGoals = false,
  snapshotTruncated = false,
  timeline = false,
  timelineExtras,
  asks = EMPTY_ASKS,
  marketCards,
  marketCardsAt,
  askActions,
  timelineTurns,
  emptyLabel, history,
  userTools,
  unanswered,
}: {
  readonly items: readonly TranscriptItem[];
  /** A browser has no local media protocol, native file handler or browser pane. */
  readonly textOnly?: boolean;
  /** Timeline: controls under a person's message (the turn's restore). Absent: nothing is drawn. */
  readonly userTools?: (item: Extract<TranscriptItem, { kind: "user" }>) => ReactNode;
  readonly opening?: boolean;
  readonly announcedError?: string;
  readonly streaming: boolean;
  readonly turnStartedAt?: number;
  /**
   * Present while something without a daemon turn narrates through here: its
   * live line and real token count.
   *
   * `asVerb` picks which of the two shapes this is. A goal run puts its thought
   * on its own line above a ticker that says "thinking". The local-model flow
   * has no thought to show, only what it is doing, so its label becomes the
   * ticker's own phrase and picks up the moving light with it.
   */
  readonly ticker?: {
    readonly label: string;
    readonly tokens: number;
    readonly asVerb?: boolean;
  };
  /** Session working directory, for resolving page names the agent cites. */
  readonly cwd?: string;
  readonly linkPreviews?: boolean;
  readonly showCostInGoals?: boolean;
  readonly snapshotTruncated?: boolean;
  /**
   * Timeline basics (AGENC_DESKTOP_TIMELINE=1): a cleanly ended turn's work
   * folds under one "Worked for" line and a running turn's tool calls group.
   * Off, the transcript renders exactly as it always has.
   */
  readonly timeline?: boolean;
  /** Timeline: thinking, plans, live output and usage the projection does not keep. */
  readonly timelineExtras?: SessionExtras;
  readonly asks?: AskHistory;
  /** The Market cards this chat's agent asked for, drawn under its turn like an ask (`ChatMarketCard.tsx`). */
  readonly marketCards?: ReactNode;
  /** Each turn's Market cards, drawn after that turn: called with a user message's id, and last for the newest turn. */
  readonly marketCardsAt?: (userId: string | null, last: boolean) => ReactNode;
  readonly askActions?: AskActions;
  /** An outside agent's turns, built already (outsideTurns.ts). */
  readonly history?: ReactNode;
  readonly emptyLabel?: string;
  readonly timelineTurns?: readonly ChatTurn[];
  /** Changes when the user switches sessions: scroll state starts over. */
  readonly sessionKey?: string;
  /** Only the active session owns the Find shortcut. */
  readonly findInChat?: boolean;
  readonly sentMessage?: number;
  /** Hands a text selection to the composer as quoted context. */
  readonly onAttachSelection?: (text: string) => void;
  readonly onRetry?: (
    item: Extract<TranscriptItem, { kind: "user" }>,
  ) => boolean;
  readonly recoveryModel?: string | undefined;
  readonly onStopForRecovery?: (() => Promise<boolean>) | undefined;
  readonly onChangeModel?: (() => void) | undefined;
  /** A Core chat whose Core has session.compact (the chat look): compacts the chat. */
  readonly onCompact?: (() => Promise<CompactSessionResult>) | undefined;
  readonly onRetryChatOpen?: () => void;
  readonly login?: TurnLoginAction;
  readonly onContinue?: () => boolean;
  readonly onContinueGoal?: ContinueGoal;
  /** Timeline: the person's message whose turn ended with no answer; its end line offers Retry. */
  readonly unanswered?: string | undefined;
}): ReactNode {
  const items = useMemo(
    // sessionProjection closes each identified turn after its own content,
    // including late content. Goal continuations need no intervening user row.
    // Timeline: a reopened turn gets its steps back from Core's schema 3
    // transcript, so it folds as it did live. Off, nothing is added.
    () => {
      const visible = visibleTranscriptItemsFrom(rawItems, streaming);
      return timeline && timelineExtras !== undefined ? withSnapshotSteps(visible, timelineExtras) : visible;
    },
    [rawItems, streaming, timeline, timelineExtras],
  );
  // Work this chat handed to other agents (delegation): drawn on the turn that started it.
  const delegationJobs = useDelegationJobs(timeline && !textOnly);
  const continuedNoticesRef = useRef(new Set<string>());
  useEffect(() => {
    continuedNoticesRef.current.clear();
  }, [sessionKey]);
  const markdownOf = useCallback((item: AssistantItem, showCost: boolean) =>
    timeline ? timelinePresentation(item, cwd, showCost).markdown : assistantMarkdownText(item, showCost), [timeline, cwd]);
  const promptNavigationItems = useMemo<readonly PromptNavigationItem[]>(
    () => promptNavigationItemsFrom(items, showCostInGoals, markdownOf),
    [items, showCostInGoals, markdownOf],
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  // The legacy transcript also renders as static HTML. Only the mounted chat is a focus destination.
  useEffect(() => {
    const history = containerRef.current;
    if (!history) return;
    history.tabIndex = -1;
    history.setAttribute("role", "region");
    history.setAttribute("aria-label", "Chat history");
  }, []);
  const stickRef = useRef(true);
  const promptNavigationInFlightRef = useRef(false);
  const promptNavigationTimerRef = useRef<number | null>(null);
  const promptNavigationCorrectionRef = useRef<number | null>(null);
  const promptHighlightAnimationRef = useRef<Animation | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  // The motion system's follow-scroll: growth glides to the end, the reader's own scroll releases it.
  const followMotion = timeline && motionEnabled();
  const follow = useFollowScroll(containerRef, stickRef, followMotion, () => setAtBottom(false));
  // Timeline: an older answer's row shows while that answer is hovered or holds focus.
  useAnswerRowPeek(containerRef, timeline);
  // Timeline: a sent message moves near the top and the answer fills the view under it.
  const sendAnchor = useSendAnchor(containerRef, timeline, (distance) => setAtBottom(distance < 90));

  const findHost = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!findInChat || !findHost.current || !containerRef.current) return;
    return attachFind(containerRef.current, findHost.current, () => {
      sendAnchor.release();
      stickRef.current = false;
      setAtBottom(false);
    });
  }, [findInChat, sessionKey, sendAnchor]);

  const personMessages = timeline ? items.reduce((count, item) => count + (item.kind === "user" ? 1 : 0), 0) : 0;
  // The newest item is a message of the person's that nothing answers yet: a turn being started.
  const newestItem = timeline ? items[items.length - 1] : undefined;
  const awaitingAnswer = newestItem?.kind === "user" && newestItem.delivery !== "failed";
  const personMessagesRef = useRef(personMessages);
  // The chat on screen; null until the first one opens, so mounting is an opening, never a send.
  const sessionKeyRef = useRef<string | null | undefined>(null);
  // How many of the person's messages a send already held; whether this render opened the chat.
  const heldMessagesRef = useRef(0);
  const openedRef = useRef(true);
  const [terminalAvailable, setTerminalAvailable] = useState(false);
  const [runShells, setRunShells] = useState<Record<string, { available: boolean; reason?: string }>>({});
  useEffect(() => {
    if (!sessionKey || typeof window === "undefined" || !window.agenc?.terminalAvailable) return;
    let active = true;
    const api = window.agenc;
    // A probe that throws synchronously must not take the transcript down with it.
    void Promise.resolve().then(() => api.terminalAvailable()).then(value => { if (active) setTerminalAvailable(value); })
      .catch(() => { if (active) setTerminalAvailable(false); });
    if (typeof api.terminalRunShells === "function") {
      void Promise.resolve().then(() => api.terminalRunShells()).then(value => { if (active) setRunShells(value); })
        .catch(() => { if (active) setRunShells({}); });
    }
    return () => { active = false; };
  }, [sessionKey]);
  /** Pressed: the arrow plays its exit while the scroll glides down. */
  const [jumpGoing, setJumpGoing] = useState(false);
  /*
   * The pinned bands only need their backdrop when content actually
   * scrolls behind them; on a short chat the band chrome reads as a
   * mismatched stripe over the surface (worst on glass). Track overflow
   * and let the CSS decide.
   */
  const [overflowing, setOverflowing] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [chatPictures, setChatPictures] = useState<{ paths: string[]; index: number }>({ paths: [], index: 0 });
  // Finished Markdown shares this callback. Read the current gallery only on click.
  const openChatPicture = useCallback((path: string, source?: HTMLElement) => {
    if (mediaKind(path) === "image") {
      const clicked = source ?? document.activeElement;
      const sent = Boolean(clicked?.closest(".tl-sent-pictures"));
      const all = containerRef.current?.querySelectorAll<HTMLElement>("[data-chat-picture], .display-attachment-image img") ?? [];
      const tiles = Array.from(all).filter(tile => Boolean(tile.closest(".tl-sent-pictures")) === sent);
      const paths = tiles.map(tile => tile.dataset.chatPicture ?? (tile as HTMLImageElement).src);
      const index = tiles.findIndex(tile => tile === clicked || clicked?.contains(tile));
      const first = paths.indexOf(path);
      if (first === -1) paths.push(path);
      setChatPictures({ paths, index: index >= 0 && paths[index] === path ? index : first >= 0 ? first : paths.length - 1 });
    }
    setLightbox(path);
  }, []);
  const openPicture = timeline ? openChatPicture : (path: string) => setLightbox(path);
  useEffect(() => setLightbox(null), [sessionKey]);
  // Timeline: closed turns are built once (turnModel.ts).
  const turnCache = useRef(createTurnModelCache());

  // Inline media per item, deduped across the transcript (the same path
  // often appears in the text, a FileRead and an Imagine result).
  // Consecutive media-only tool items merge into one scrollable strip.
  const pictureReferences = new Map<string, string[]>();
  const mediaByItem = new Map<string, string[]>();
  if (!textOnly) {
    let seen = new Set<string>();
    let previousMediaTool: string | null = null;
    for (const item of items) {
      // Dedup is PER TURN: within one turn the same path echoes through
      // the text, a FileRead and a result, and must render once — but an
      // attachment repeated in a NEW message is a new attachment, not an
      // echo, and a transcript-wide set was swallowing it silently.
      if (item.kind === "user") seen = new Set();
      // An assistant message's paths come from its cached presentation (streaming reuses it).
      const messageMedia = item.kind === "assistant" && timeline ? timelinePresentation(item, cwd, showCostInGoals).media
        : item.kind === "assistant" || item.kind === "user" ? mediaPathsFrom(item.text) : [];
      if (timeline && item.kind === "assistant" && cwd) {
        const references = messageMedia.filter(path => mediaKind(path) === "image" && !/^[a-z]+:/i.test(path));
        if (references.length) pictureReferences.set(item.id, references);
      }
      const paths =
        item.kind === "assistant" || item.kind === "user"
          ? (item.kind === "assistant"
              ? messageMedia.filter(path => cwd !== undefined && path.startsWith(`${cwd}/`) && (!timeline || mediaKind(path) !== "image"))
              : timeline ? [...new Set([...imageAttachmentPathsFromContent(item.text), ...messageMedia])] : messageMedia)
          : item.kind === "tool"
            ? (MEDIA_DELIVERING_TOOLS.test(item.toolName)
                ? mediaPathsFromTool(item.input)
                : [])
            : item.kind === "media"
              ? item.paths
              : [];
      const fresh = paths.filter((path) => !seen.has(path));
      for (const path of fresh) seen.add(path);
      const isMediaTool = item.kind === "tool" || item.kind === "media";
      if (fresh.length > 0) {
        if (isMediaTool && previousMediaTool !== null) {
          // Everything a turn generates joins ONE gallery, anchored where
          // the first image appeared; narration text between images does
          // not split it into stacked strips.
          mediaByItem.get(previousMediaTool)?.push(...fresh);
        } else {
          mediaByItem.set(item.id, [...fresh]);
          if (isMediaTool) previousMediaTool = item.id;
        }
      }
      // Only a new user message or the turn's end closes the gallery.
      if (item.kind === "user" || item.kind === "turn-result") {
        previousMediaTool = null;
      }
    }
  }

  /* Every path already on screen as a picture. A message whose whole text
     is one of them says nothing the picture above it does not — a
     generated image followed by its own filename in a code span, which is
     the file manager's job, not the conversation's. */
  const shownMediaPaths = new Set<string>();
  for (const paths of mediaByItem.values()) {
    for (const path of paths) shownMediaPaths.add(path);
  }

  /* Tool events stay in the projection for correctness and media discovery,
     but never render as transcript logs. Short assistant crumbs between
     calls are activity narration too; keep only the last one when it is the
     turn's actual closing answer. A plan step closing is the exception: the
     note around it is the progress report the user follows, and a silent
     close gets a synthesized line. See planNarration. */
  const { absorbedNoteIds, stepReportByToolId } = planNarration(
    items,
    streaming,
  );

  /* One card per link, at its first mention: agents repeat the same path
     in their closing summary, and a second card says nothing new. */
  const linksByItem = new Map<string, string[]>();
  const localPages: string[] = [];
  if (!textOnly) {
    const seen = new Set<string>();
    for (const item of items) {
      if (item.kind !== "assistant") continue;
      const targets = timeline ? timelinePresentation(item, cwd, showCostInGoals).links : linkTargetsFrom(item.text, cwd);
      const fresh = targets.filter(
        (target) => !seen.has(linkTargetKey(target)),
      );
      for (const target of fresh) seen.add(linkTargetKey(target));
      if (fresh.length > 0) linksByItem.set(item.id, fresh);
      if (timeline) localPages.push(...fresh.filter(target => !/^https?:\/\//i.test(target)));
    }
  }

  // Only the host can confirm that a mentioned page exists inside this project.
  const pageKey = JSON.stringify(localPages);
  const [verified, setVerified] = useState<{ cwd: string; pages: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!cwd || pageKey === "[]" || !window.agenc?.resolveMessagePaths) return;
    let active = true;
    async function resolvePages(project: string) {
      const targets: string[] = JSON.parse(pageKey);
      const pages = new Map<string, string>();
      for (let i = 0; active && i < targets.length; i += 24) {
        const batch = targets.slice(i, i + 24);
        const paths = batch.map(target => target.replace(/^file:\/\//i, ""));
        const files = await window.agenc.resolveMessagePaths(project, paths);
        batch.forEach((target, index) => {
          const file = ownValue(files, paths[index]!);
          if (file) pages.set(target, file.path);
        });
      }
      if (active) setVerified({ cwd: project, pages });
    }
    void resolvePages(cwd).catch(() => { if (active) setVerified(null); });
    return () => { active = false; };
  }, [cwd, pageKey, streaming]);
  if (localPages.length) {
    for (const [id, targets] of linksByItem) {
      linksByItem.set(id, targets.flatMap(target => {
        if (/^https?:\/\//i.test(target)) return [target];
        const path = verified && verified.cwd === cwd ? verified.pages.get(target) : undefined;
        return path ? [path] : [];
      }));
    }
  }

  // Market cards stay under the turn that asked for them: each user message closes the turn before it.
  const userIds = items.filter(item => item.kind === "user").map(item => item.id);
  const lastUserId = userIds.at(-1) ?? null;
  const cardsBeforeUser = (item: TranscriptItem, node: ReactNode | ReactNode[]): ReactNode[] => {
    if (Array.isArray(node)) {
      // Timeline: a turn the plan placed has its cards in the turn already.
      if (marketCardsAt === undefined || item.kind !== "user") return node;
      const before = userIds.indexOf(item.id) - 1;
      const at = before >= 0 ? userIds[before]! : null;
      if (marketPlaced.has(at)) return node;
      const cards = marketCardsAt(at, false);
      return cards === null ? node : [<Fragment key={`cards-${item.id}`}>{cards}</Fragment>, ...node];
    }
    if (marketCardsAt === undefined || item.kind !== "user") return [node];
    const before = userIds.indexOf(item.id) - 1;
    const cards = marketCardsAt(before >= 0 ? userIds[before]! : null, false);
    return [cards === null ? node : <Fragment key={`cards-${item.id}`}>{cards}{node}</Fragment>];
  };

  /* Timeline basics: what folds or groups. Anything the plain renderer
     shows as an outcome (pictures, attachments, link cards, a denied call,
     a plan step's report) stays in the chat. */
  const plan: TimelinePlan | null = timeline
    ? timelinePlan(items, streaming, {
        absorbed: absorbedNoteIds,
        asks,
        ...(sessionKey !== undefined && delegationJobs.length > 0 ? { jobs: { sessionId: sessionKey, list: delegationJobs } } : {}),
        ...(timelineExtras !== undefined ? { extras: timelineExtras } : {}),
        ...(timelineTurns !== undefined ? { turns: timelineTurns } : {}),
        cache: turnCache.current,
        title: timelineStepTitle,
        ...(cwd !== undefined ? { cwd } : {}),
        hasPictures: item => pictureReferences.has(item.id) ||
          (item.kind !== "user" && mediaByItem.get(item.id)?.some(path => mediaKind(path) === "image") === true) ||
          (item.kind === "tool" && item.displayAttachments?.some(a => a.kind === "image") === true),
        keep: (item) => {
          if ((mediaByItem.get(item.id)?.length ?? 0) > 0) return true;
          // An automatic compaction's line says the agent's memory changed: never folded away.
          if (isAutoCompactionLine(item)) return true;
          if (item.kind === "assistant") return (linksByItem.get(item.id)?.length ?? 0) > 0 || item.goalApply !== undefined;
          if (item.kind !== "tool") return false;
          // A plan step's synthesized report ("Completed: ... Next: ...") folds with its call: the
          // turn's plan card shows the plan.
          return item.approvalDenied === true ||
            crossProviderSpawnOutcome(item) !== null ||
            (item.displayAttachments?.length ?? 0) > 0;
        },
      })
    : null;
  /*
   * Timeline: each turn's Market cards under its work and above its answer (real test 12 B: after the yes the
   * agent's reply landed above the card). The cards of the turns from one message of the person's to the next
   * go where the last of those turns puts them, keyed by that message, so a card keeps its state as the turn
   * grows around it. Off, the cards stay after each turn as before.
   */
  const marketBefore = new Map<string, ReactNode[]>();
  const marketAfter = new Map<string, ReactNode[]>();
  const marketPlaced = new Set<string | null>();
  if (plan !== null && marketCardsAt !== undefined) {
    const places = new Map<string | null, { readonly id: string; readonly before: boolean }>();
    let segment: string | null = null;
    for (const turn of plan.turns) {
      if (turn.user !== undefined && userIds.includes(turn.user.id)) segment = turn.user.id;
      const place = plan.marketAt.get(turn.id);
      if (place !== undefined) places.set(segment, place);
    }
    for (const [at, place] of places) {
      marketPlaced.add(at);
      const cards = marketCardsAt(at, at === lastUserId);
      if (cards === null) continue;
      const into = place.before ? marketBefore : marketAfter;
      into.set(place.id, [...into.get(place.id) ?? [], <Fragment key={`market-${at ?? ""}`}>{cards}</Fragment>]);
    }
  }
  // Timeline: a time line over the chat's first message and after a long pause.
  const times = plan !== null
    ? turnTimes(plan.turns, { live: streaming ? turnStartedAt : undefined, continued: Array.isArray(history) ? history.length > 0 : Boolean(history) })
    : undefined;
  const turnPictures = new Map<string, TurnPicturePaths>();
  const groupedTools = new Set<string>();
  for (const turn of plan?.turns ?? []) {
    const extra: TurnPicturePaths = { local: [], references: [] };
    for (const item of turn.span) {
      if (item.kind === "user") continue;
      if (item.kind === "tool") groupedTools.add(item.id);
      extra.references.push(...pictureReferences.get(item.id) ?? []);
      const paths = mediaByItem.get(item.id);
      if (paths) {
        extra.local.push(...paths.filter(path => mediaKind(path) === "image"));
        mediaByItem.set(item.id, paths.filter(path => mediaKind(path) !== "image"));
      }
    }
    if (extra.local.length || extra.references.length) turnPictures.set(turn.id, extra);
  }

  /*
   * Anything that rises off the composer (goal stage tab, permission
   * sheet, question card) overlays the bottom of this scroller. The
   * pinned bands climb by the tallest mounted sheet so the thinking line
   * keeps the same breathing room over the tab that it has over the bare
   * input — whatever the sheet's height, whatever the window size.
   */
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const sheetSelector = ".goal-stage-line, .perm-sheet";
    // Inline cards take space in the layout; only floating sheets lift the ticker.
    const floatingSheetSelector = timeline ? ".goal-stage-line, .perm-sheet:not(.tl-ask .perm-sheet)" : sheetSelector;
    const jumpSheetSelector = timeline ? floatingSheetSelector : `${floatingSheetSelector}, .git-rail-sheet`;
    const observed = new Set<Element>();
    const measure = (): void => {
      let lift = 0;
      for (const sheet of document.querySelectorAll(floatingSheetSelector)) {
        const rect = sheet.getBoundingClientRect();
        lift = Math.max(lift, rect.height);
      }
      // On the zone, not the scroller: the ticker overlay is a SIBLING of
      // the scroller now and needs the variable too.
      const zone = container.closest(".transcript-zone");
      const target = zone instanceof HTMLElement ? zone : container;
      target.style.setProperty("--sheet-lift", `${Math.round(lift)}px`);
      // Queue, TODO and notices live in normal flow after the zone, so its
      // own bottom edge already rises above them. Portalled sheets do not;
      // lift the jump control only by the part that actually overlaps the
      // zone, rather than adding the whole sheet height a second time.
      const jumpSheets = [...document.querySelectorAll(jumpSheetSelector)];
      let sheetTop = Number.POSITIVE_INFINITY;
      for (const sheet of jumpSheets) {
        const rect = sheet.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          sheetTop = Math.min(sheetTop, rect.top);
        }
      }
      const zoneBottom = target.getBoundingClientRect().bottom;
      const jumpLift = jumpLiftForSheet(zoneBottom, sheetTop);
      target.style.setProperty(
        "--jump-lift",
        `${Math.round(jumpLift)}px`,
      );
      // Reserve the measured overlap even when no turn is streaming, so the
      // last message can scroll above a fixed composer sheet.
      const sheetOverlap = Number.isFinite(sheetTop)
        ? Math.max(0, zoneBottom - sheetTop)
        : 0;
      target.style.setProperty("--sheet-overlap", `${Math.round(sheetOverlap)}px`);

      const nextObserved = new Set<Element>([target, ...jumpSheets]);
      for (const element of observed) {
        if (!nextObserved.has(element)) {
          resizeObserver.unobserve(element);
          observed.delete(element);
        }
      }
      for (const element of nextObserved) {
        if (!observed.has(element)) {
          resizeObserver.observe(element);
          observed.add(element);
        }
      }
    };

    const resizeObserver = new ResizeObserver(measure);
    let settleFrame: number | null = null;
    let settleUntil = 0;
    const settle = (): void => {
      measure();
      if (performance.now() < settleUntil) {
        settleFrame = window.requestAnimationFrame(settle);
      } else {
        settleFrame = null;
      }
    };
    const followSheetAnimation = (event: AnimationEvent): void => {
      const animated = event.target;
      if (
        !(animated instanceof Element) ||
        (!animated.matches(jumpSheetSelector) &&
          animated.closest(jumpSheetSelector) === null)
      ) {
        return;
      }
      settleUntil = performance.now() + 280;
      if (settleFrame === null) {
        settleFrame = window.requestAnimationFrame(settle);
      }
    };

    // Streaming commits mutate inside the scroller; they cannot move a sheet,
    // and the zone's own size is already observed. Mutations elsewhere (a
    // sheet mounting or unmounting, portalled to the body) measure once per
    // frame rather than once per record, since each measure forces layout.
    let measureFrame: number | null = null;
    const scheduleMeasure = (): void => {
      if (measureFrame !== null) return;
      measureFrame = window.requestAnimationFrame(() => {
        measureFrame = null;
        measure();
      });
    };
    const observer = new MutationObserver((records) => {
      if (records.every((record) => container.contains(record.target))) return;
      scheduleMeasure();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("animationstart", followSheetAnimation);
    measure();
    // Sheets change height without DOM churn (typing an answer, paging
    // questions); ResizeObserver follows those transitions and a slow
    // tick remains as a fallback for position-only layout changes.
    const timer = window.setInterval(measure, 2000);
    return () => {
      observer.disconnect();
      resizeObserver.disconnect();
      document.removeEventListener("animationstart", followSheetAnimation);
      if (settleFrame !== null) window.cancelAnimationFrame(settleFrame);
      if (measureFrame !== null) window.cancelAnimationFrame(measureFrame);
      window.clearInterval(timer);
    };
  }, []);

  const navigateToPrompt = useCallback(
    (id: string, behavior: PromptNavigationBehavior): boolean => {
      const container = containerRef.current;
      if (container === null) return false;
      const target = Array.from(
        container.querySelectorAll<HTMLElement>(
          ".msg-user-wrap[data-item-id]",
        ),
      ).find((element) => element.dataset.itemId === id);
      if (target === undefined) return false;

      sendAnchor.release();
      stickRef.current = false;
      promptNavigationInFlightRef.current = true;
      setAtBottom(false);
      target.scrollIntoView({
        behavior: behavior === "smooth" ? "smooth" : "auto",
        block: "start",
        inline: "nearest",
      });

      const reducedMotion = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      // The words first: with the timeline on, attachments sit above them.
      const highlightTarget =
        target.querySelector<HTMLElement>(".msg-user") ??
        target.querySelector<HTMLElement>(".file-card, .media-figure") ??
        target;
      promptHighlightAnimationRef.current?.cancel();
      promptHighlightAnimationRef.current = highlightTarget.animate(
        [
          {
            backgroundColor:
              "color-mix(in srgb, var(--text) 14%, transparent)",
            offset: 0,
          },
          {
            backgroundColor:
              "color-mix(in srgb, var(--text) 14%, transparent)",
            offset: 0.35,
          },
          {
            backgroundColor:
              "color-mix(in srgb, var(--text) 5%, transparent)",
            offset: 1,
          },
        ],
        {
          duration: reducedMotion ? 0 : 1400,
          easing: "cubic-bezier(0.23, 1, 0.32, 1)",
        },
      );

      if (promptNavigationCorrectionRef.current !== null) {
        window.clearTimeout(promptNavigationCorrectionRef.current);
      }
      if (behavior === "smooth") {
        promptNavigationCorrectionRef.current = window.setTimeout(() => {
          // A message's scroll margin (the time over it, in the chat look) stays in view.
          const delta =
            target.getBoundingClientRect().top -
            container.getBoundingClientRect().top -
            (Number.parseFloat(getComputedStyle(target).scrollMarginTop) || 0);
          if (Math.abs(delta) > 24) {
            // Let Chromium align the chat marker in its own scroll coordinates at any zoom.
            if (timeline) target.scrollIntoView({ behavior: "smooth", block: "start", inline: "nearest" });
            else container.scrollTo({ top: Math.max(0, container.scrollTop + delta), behavior: "smooth" });
          }
        }, 350);
      }

      if (promptNavigationTimerRef.current !== null) {
        window.clearTimeout(promptNavigationTimerRef.current);
      }
      promptNavigationTimerRef.current = window.setTimeout(
        () => {
          promptNavigationInFlightRef.current = false;
          const nearBottom =
            container.scrollHeight -
              container.scrollTop -
              container.clientHeight <
            90;
          stickRef.current = nearBottom;
          setAtBottom(nearBottom);
        },
        behavior === "smooth" ? 700 : 80,
      );
      return true;
    },
    [timeline],
  );

  const legacyRail = usePromptRailViewport(timeline ? null : containerRef, promptNavigationItems, sessionKey, navigateToPrompt);

  useEffect(
    () => () => {
      if (promptNavigationTimerRef.current !== null) {
        window.clearTimeout(promptNavigationTimerRef.current);
      }
      if (promptNavigationCorrectionRef.current !== null) {
        window.clearTimeout(promptNavigationCorrectionRef.current);
      }
      promptHighlightAnimationRef.current?.cancel();
    },
    [],
  );

  // Timeline: the newest of `count` messages of the person's moves near the top
  // and stays there, followed again only once the person scrolls to the end.
  const holdNewestMessage = (count: number): void => {
    stickRef.current = false;
    setAtBottom(true);
    setJumpGoing(false);
    sendAnchor.send(count);
  };

  // Entering a session starts at its latest message with a fresh scroll
  // state: the arrow from another chat must not linger here, least of all
  // in one too short to scroll at all.
  useEffect(() => {
    promptNavigationInFlightRef.current = false;
    if (promptNavigationTimerRef.current !== null) {
      window.clearTimeout(promptNavigationTimerRef.current);
    }
    if (promptNavigationCorrectionRef.current !== null) {
      window.clearTimeout(promptNavigationCorrectionRef.current);
    }
    promptHighlightAnimationRef.current?.cancel();
    const opened = sessionKeyRef.current !== sessionKey;
    sessionKeyRef.current = sessionKey;
    if (timeline && !opened && (sentMessage ?? 0) > 0) {
      // Timeline: the message just sent moves near the top; the answer fills the view under it
      // and nothing follows it until the person scrolls to the end.
      heldMessagesRef.current = personMessagesRef.current + 1;
      holdNewestMessage(heldMessagesRef.current);
      return;
    }
    // The messages a chat opens with are not sends.
    openedRef.current = true;
    heldMessagesRef.current = 0;
    sendAnchor.reset();
    stickRef.current = true;
    setAtBottom(true);
    setJumpGoing(false);
    const container = containerRef.current;
    if (container !== null) container.scrollTop = container.scrollHeight;
    if (timeline && streaming && personMessages === 1 && awaitingAnswer) {
      // A chat just started (from the welcome screen): its first message is a send.
      heldMessagesRef.current = 1;
      holdNewestMessage(1);
    }
  }, [sessionKey, sentMessage]);
  // After the effect above. A message of the person's that arrives without a send from this
  // composer (sent from the queue, a retry, a new chat's first message once the chat exists)
  // is held the same way, when the view was following the chat or held at the last one.
  useEffect(() => {
    const previous = personMessagesRef.current;
    personMessagesRef.current = personMessages;
    if (personMessages < previous) heldMessagesRef.current = Math.min(heldMessagesRef.current, personMessages);
    if (openedRef.current) {
      openedRef.current = false;
      return;
    }
    if (!timeline || personMessages !== previous + 1 || heldMessagesRef.current >= personMessages || !awaitingAnswer) return;
    if (!stickRef.current && !sendAnchor.holding()) return;
    heldMessagesRef.current = personMessages;
    holdNewestMessage(personMessages);
  });

  const askLayoutKey = timeline ? asks.map(ask => `${ask.id}:${ask.state}:${ask.sending === true}:${ask.error ?? ""}`).join("|") : "";
  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    if (stickRef.current) {
      if (followMotion) follow.glide();
      else container.scrollTop = container.scrollHeight;
    }
    setOverflowing(container.scrollHeight - container.clientHeight > 8);
  }, [items, askLayoutKey]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null) return;
    const observer = new ResizeObserver(() => {
      setOverflowing(container.scrollHeight - container.clientHeight > 8);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const jumpToBottom = (): void => {
    const container = containerRef.current;
    if (container === null) return;
    // The press plays the button's exit while the scroll glides down;
    // arrival (nearBottom) unmounts it and clears the flag.
    setJumpGoing(true);
    sendAnchor.release();
    stickRef.current = true;
    if (followMotion) { follow.glide(); return; }
    container.scrollTo({ top: container.scrollHeight, behavior: "smooth" });
  };

  const repeatedAborts = repeatedAbortIds(items);
  // Timeline: the newest answer keeps its row in view; older rows show on hover or focus.
  const latestResultId = timeline && !streaming ? latestTurnResultId(items) : undefined;

  const displayText = (item: Extract<TranscriptItem, { kind: "assistant" | "user" }>): string =>
    transcriptDisplayText(item, showCostInGoals);

  // Raw markdown by item id, for the selection menu's "Copy as Markdown".
  const rawTextById = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "assistant" || item.kind === "user") {
      rawTextById.set(item.id, displayText(item));
    }
  }

  // The message the model is writing: the last assistant row with words in
  // it. The projection may append an empty shell after a tool call; that
  // shell is neither live text nor a token count. The timeline looks only at
  // the running turn's own words (liveAssistant): an earlier turn's answer is
  // not being written, and its length showed as the new turn's tokens. With
  // the switch off this stays as on main.
  const lastAssistant = timeline
    ? liveAssistant(items, streaming)
    : [...items].reverse().find((item): item is Extract<TranscriptItem, { kind: "assistant" }> =>
        item.kind === "assistant" && item.text.trim().length > 0);
  const streamedChars = streaming && lastAssistant !== undefined ? lastAssistant.text.length : 0;
  const runningTool = activeToolName(items, streaming);
  const tickerSeed = tickerPhraseSeed(sessionKey ?? "", items);
  // Running spawned agents, for the ticker's "N agents working" mode.
  const liveAgentCount = streaming
    ? agentLanesFrom(
        items.filter(
          (item): item is Extract<TranscriptItem, { kind: "tool" }> =>
            item.kind === "tool",
        ),
        false,
      ).filter((lane) => lane.state === "running").length
    : 0;
  // A sub-agent's row in the work opens its timeline beside the chat.
  const showChild = useCallback((part: ChildPart) => {
    if (sessionKey !== undefined) openChild(sessionKey, part.id);
  }, [sessionKey]);
  const openChildPart = sessionKey !== undefined ? showChild : undefined;
  const liveTurn = plan?.turns.at(-1);
  const unansweredTurn = unanswered !== undefined ? plan?.turns.find(turn => turn.user?.id === unanswered) : undefined;
  const continueNotice = (id: string) => {
    if (!onContinue || continuedNoticesRef.current.has(id)) return;
    continuedNoticesRef.current.add(id);
    if (!onContinue()) continuedNoticesRef.current.delete(id);
  };
  const continueId = liveTurn?.source === "core" && liveTurn.end?.state === "interrupted" && liveTurn.end.resumable ? liveTurn.end.noticeId : undefined;
  // What a turn's end line offers: Retry once nothing runs, Change model on the newest turn.
  const endActions = (turn: ChatTurn) => turn.end?.state === "done" && turn !== unansweredTurn ? {} : ({
    onContinue: turn === liveTurn && continueId !== undefined && onContinue && !streaming ? () => continueNotice(continueId) : undefined,
    retry: turn.user && !streaming && onRetry ? () => onRetry(turn.user!) : undefined,
    login: turn === liveTurn && !streaming ? login : undefined,
    // Change model is offered where the model can be the trouble: a Core turn. An outside agent's failure is its own.
    changeModel: turn === liveTurn && !streaming && turn.source !== "outside" ? onChangeModel : undefined,
    // Compact, then Retry the same message: a Core turn that failed because the conversation no longer fits,
    // after an earlier finished turn Compact can shrink.
    compact: turn === liveTurn && !streaming && turn.source !== "outside" && onCompact && compactCanHelp(items, plan?.turns ?? [], turn)
      ? compactThenRetry(onCompact, turn.user && onRetry ? () => { onRetry(turn.user!); } : undefined)
      : undefined,
    model: turn === liveTurn ? recoveryModel : undefined,
    unanswered: turn === unansweredTurn,
  });
  const clock = timelineExtras && liveTurn ? turnExtraFor(timelineExtras, [liveTurn.id, liveTurn.user?.operationId]) : undefined;
  const start = turnStartedAt ?? liveTurn?.startedAt ?? clock?.admittedAt;
  const workStartedAt = start === undefined ? undefined : start + (clock?.waitedMs ?? 0);
  const [intent, setIntent] = useState<{ session: string | undefined; turn: string; action: "retry" | "model" | "stop"; accepted: boolean } | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);
  const wait = liveTurn?.running ? liveTurn.providerWait : undefined;
  const waitingForPerson = timeline && (asks.some(ask => ask.state === "pending") || clock?.waitingSince !== undefined);
  function spokenActivity(): string {
    if (!streaming) return "";
    if (wait) {
      const state = wait.stopFailed ? "Could not stop retries" : wait.capped ? "Pausing retries" : "Waiting to retry";
      return providerWaitReason(wait) + " " + state;
    }
    if (waitingForPerson) return "Waiting for you";
    if (liveAgentCount > 0) return `${liveAgentCount} ${liveAgentCount === 1 ? "agent" : "agents"} working`;
    if (runningTool && !isToolDiscovery(runningTool)) return activityVerb(runningTool);
    // The same lowercase words the ticker shows, never its old capitalized labels.
    return ticker?.label ?? (streamedChars ? "writing" : "thinking");
  }
  // The chat look says the running turn's latest work on the ticker's row when nothing was written
  // after it (product decision, 2026-11-18, "one row"); it is then left out of its own place.
  const inlineWork: TimelineGroup | undefined = (() => {
    // Only the ticker's own row has room for it. While spawned agents run it says "N agents working",
    // and a turn waiting on the person or on its provider shows that in its place: the group stays.
    if (plan === null || !streaming || !motionEnabled() || liveAgentCount > 0 || wait !== undefined || waitingForPerson) return undefined;
    for (let index = items.length - 1; index >= 0; index -= 1) {
      const id = items[index]!.id;
      const block = plan.blockAt.get(id);
      if (block !== undefined) return block.kind === "group" && block.live && liveWorkSummary(block, activityVerb) !== null ? block : undefined;
      if (!plan.hidden.has(id)) return undefined;
    }
    return undefined;
  })();
  const recover = async (action: "retry" | "model" | "stop") => {
    if (!onStopForRecovery || !liveTurn || intent) return;
    const pending = { session: sessionKey, turn: liveTurn.id, action, accepted: false };
    setStopError(null);
    setIntent(pending);
    const ok = await onStopForRecovery().catch(() => false);
    if (!ok) setStopError("Could not stop this turn");
    setIntent(current => current !== pending ? current : ok ? { ...pending, accepted: true } : null);
  };
  useEffect(() => {
    if (!intent) return;
    if (intent.session !== sessionKey || intent.turn !== liveTurn?.id) {
      setIntent(null);
      return;
    }
    if (!intent.accepted || streaming || !liveTurn.end) return;
    setIntent(null);
    if (liveTurn.end.state !== "stopped") return;
    if (intent.action === "model") onChangeModel?.();
    if (intent.action === "retry" && liveTurn.user) onRetry?.(liveTurn.user);
  }, [sessionKey, intent, liveTurn, streaming, onChangeModel, onRetry]);
  const liveLine = wait ? <>
    <ProviderWaitNotice wait={wait} model={recoveryModel} busy={!!intent}
      retry={liveTurn?.user && onRetry && onStopForRecovery ? () => void recover("retry") : undefined}
      stop={onStopForRecovery ? () => void recover("stop") : undefined}
      changeModel={onChangeModel && onStopForRecovery ? () => void recover("model") : undefined} />
    {stopError && <span role="alert">{stopError}</span>}
  </> : waitingForPerson
    ? <div className="turn-ticker" role={timeline ? undefined : "status"}>Waiting for you</div>
    : <>
      {ticker !== undefined && ticker.asVerb !== true && (
        <GoalThoughtGate
          text={ticker.label}
          show={!items.some((item) => item.kind === "assistant")}
        />
      )}
      <TurnTicker
        plain={timeline}
        {...(inlineWork !== undefined ? { work: inlineWork, formatStep: formatWorkDuration, onOpenChild: openChildPart, ...(cwd !== undefined ? { workCwd: cwd } : {}) } : {})}
        seed={tickerSeed}
        startedAt={workStartedAt}
        streamedChars={streamedChars}
        runningTool={timeline && runningTool && isToolDiscovery(runningTool) ? null : runningTool}
        {...(liveAgentCount > 0 ? { agentsWorking: liveAgentCount } : {})}
        {...(ticker !== undefined
          ? {
              labelOverride: ticker.asVerb === true ? ticker.label : "thinking",
              tokensOverride: ticker.tokens,
            }
          : {})}
      />
    </>;

  const chat = (
    /* The zone hosts the scroller and, floating over its bottom edge, the
       thinking band. The band paints no background in any theme: instead
       the scroller's content is MASKED to dissolve inside the band's top
       padding, so text vanishes in that space and never reads through
       the label. */
    <div className={`transcript-zone${timeline ? " timeline-chat" : ""}${streaming ? " streaming" : ""}`} aria-busy={opening}>
    {findInChat && <div ref={findHost} className="chat-find-host" />}
    {timeline && <TurnAnnouncements key={`announcements-${sessionKey ?? ""}`} turn={liveTurn} opening={opening} sent={sentMessage} announcedError={announcedError}
      markdown={item => markdownOf(item, showCostInGoals)} activity={spokenActivity()} />}
    {opening && <SessionOpening key={sessionKey} sessionKey={sessionKey} />}
    <div
      className={`transcript ${overflowing ? "overflowing" : ""}`}
      ref={containerRef}
      onScroll={(event) => {
        const element = event.currentTarget;
        const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
        const nearBottom = distance < 90;
        if (followMotion) {
          if (timeline && sendAnchor.holding()) {
            // Held at the message just sent: our own move, and the browser keeping the view while
            // the answer fills the space, are not the reader. Their own scroll hands the view back.
            if (!sendAnchor.byPerson()) {
              setAtBottom(nearBottom);
              return;
            }
            sendAnchor.release();
          }
          // Our own glide is not the reader. Following holds until they leave;
          // it comes back only when they reach the very end themselves.
          if (!follow.isProgrammatic() && !promptNavigationInFlightRef.current) {
            stickRef.current = stickRef.current ? nearBottom : distance < 4;
          }
          if (promptNavigationInFlightRef.current) stickRef.current = false;
          setAtBottom(stickRef.current || nearBottom);
          if (stickRef.current) setJumpGoing(false);
          return;
        }
        stickRef.current = promptNavigationInFlightRef.current
          ? false
          : nearBottom;
        setAtBottom(nearBottom);
        if (nearBottom) setJumpGoing(false);
      }}
    >
      <div className={timeline && items.length >= 100 ? "transcript-inner long-history" : "transcript-inner"}>
      {history}
      {emptyLabel && <div className="chat-empty-label">{emptyLabel}</div>}
      {snapshotTruncated ? <div className="notice-line" role="note">Older history is not shown.</div> : null}
      {items.flatMap((item, index) => cardsBeforeUser(item, ((): ReactNode | ReactNode[] => {
        const node: ReactNode = (() => {
        if (plan !== null) {
          const block = plan.blockAt.get(item.id);
          if (block !== undefined) {
            if (block === inlineWork) return null;
            return block.kind === "fold" ? (
              <WorkFold cwd={cwd} sessionId={sessionKey} key={block.id} fold={block} formatDuration={timeline ? formatWorkDuration : formatDuration} verbOf={activityVerb} onOpenChild={openChildPart} />
            ) : (
              <WorkGroup cwd={cwd} sessionId={sessionKey} key={block.id} group={block} verbOf={activityVerb} formatDuration={timeline ? formatWorkDuration : formatDuration} onOpenChild={openChildPart} />
            );
          }
          if (plan.hidden.has(item.id)) return null;
        }
        // A turn the runtime killed: say what happened, in one line, in
        // place of the internal reason it shipped as content.
        if (item.kind !== "user" && "text" in item) {
          if (isSilentRuntimeAbort(item.text)) return null;
          const explained =
            typeof item.text === "string" ? runtimeAbortText(item.text) : null;
          if (explained !== null) {
            return repeatedAborts.has(item.id) ? null : (
              <div className="notice-line err" key={item.id}>
                ⨯ {explained}
              </div>
            );
          }
        }
        switch (item.kind) {
          case "user": {
            const mediaPaths = mediaByItem.get(item.id) ?? NO_MEDIA;
            if (timeline) {
              const failed = item.delivery === "failed";
              const sentAt = times?.get(item.id);
              return <Fragment key={item.id}>
                {sentAt !== undefined && <TurnTime at={sentAt} />}
                <ChatUserMessage item={item} textOnly={textOnly} mediaPaths={mediaPaths} cwd={cwd} openPicture={openPicture}
                  restore={userTools?.(item)} onRetry={failed ? onRetry : undefined} streaming={failed && streaming}
                  sendFailureHidden={failed && (plan?.hiddenSendFailures.has(item.id) ?? false)} />
              </Fragment>;
            }
            const presentation = visibleUserMessageFrom(item.text);
            const hasVoice = mediaPaths.some(
              (path) => mediaKind(path) === "audio",
            );
            const hasVisibleCopy = presentation.text.length > 0;
            const pictures = timeline ? mediaPaths.filter(path => mediaKind(path) === "image") : [];
            const bubble = hasVisibleCopy || pictures.length > 0 ? (
              <div
                className={`msg-user${item.delivery === "failed" ? " failed" : ""}`}
              >
                {hasVisibleCopy && <SentText>{renderUserTextWithMentions(presentation.text)}</SentText>}
                {pictures.length > 0 && <PictureStrip compact part={{ id: item.id, paths: pictures, origin: "attached" }} onOpen={openPicture} />}
              </div>
            ) : null;
            return (
              <div
                className={`msg-user-wrap${hasVoice ? " has-voice" : ""}`}
                key={item.id}
                data-item-id={item.id}
                {...(hasVoice ? { "data-voice-message": "true" } : {})}
              >
                {bubble}
                {!textOnly && <FileCards paths={attachedFilesFrom(item.text)} />}
                {item.delivery === "failed" && (
                  <div className="msg-send-failed">
                    <span>{item.failure ?? "Message was not sent."}</span>
                    {onRetry && <button
                      className="retry"
                      disabled={streaming}
                      onClick={() => void onRetry(item)}
                    >
                      Retry
                    </button>}
                  </div>
                )}
                <MediaStrip
                  paths={timeline ? mediaPaths.filter(path => mediaKind(path) !== "image") : mediaPaths}
                  align="end"
                  onOpen={openPicture}
                  cwd={cwd}
                />
              </div>
            );
          }
          case "assistant": {
            const media = mediaByItem.get(item.id) ?? [];
            const links = linksByItem.get(item.id) ?? [];
            // Markdown wraps a bare path in a code span; the path itself
            // is what has to match.
            const barePath = item.text.trim().replace(/^`+|`+$/g, "").trim();
            if (
              (absorbedNoteIds.has(item.id) &&
                media.length === 0 &&
                links.length === 0) ||
              (item.text.trim().length === 0 &&
                media.length === 0 &&
                links.length === 0) ||
              (media.length === 0 &&
                links.length === 0 &&
                shownMediaPaths.has(barePath))
            ) {
              return null;
            }
            return (
              <div className="msg-assistant" key={item.id} data-item-id={item.id}>
                <AssistantMarkdown
                  incremental={timeline}
                  inertLinks={textOnly}
                  inDesktop={timeline}
                  text={markdownOf(item, showCostInGoals)}
                  live={streaming && lastAssistant?.id === item.id}
                  runTurnComplete={!streaming}
                  runSessionId={sessionKey}
                  runMessageId={item.id}
                  runPlatform={typeof window === "undefined" ? undefined : window.agenc?.platform}
                  terminalAvailable={terminalAvailable}
                  runShells={runShells}
                  cwd={cwd}
                  onMedia={openPicture}
                />
                {timeline && <PictureStrip part={{ id: item.id, origin: "made", paths: media.filter(path => mediaKind(path) === "image") }} onOpen={openPicture} />}
                <MediaStrip paths={timeline ? media.filter(path => mediaKind(path) !== "image") : media} onOpen={openPicture} cwd={cwd} />
                {item.goalApply !== undefined && <GoalApply target={item.goalApply} />}
                {item.goalApply !== undefined && onContinueGoal !== undefined && <GoalContinue target={item.goalApply} onContinue={onContinueGoal} />}
                {links.map((target) => (
                  <LinkCard
                    key={target}
                    target={target}
                    linkPreviews={linkPreviews}
                    onOpenInPane={(url) => {
                      // A tab nobody can see is not an open page.
                      void window.agenc.browserShow(true).catch(() => {});
                      void window.agenc.browserNewTab(url).catch(() => {});
                    }}
                  />
                ))}
              </div>
            );
          }
          case "tool": {
            // Tool calls are implementation detail. Generated/read media is
            // still user-facing, so keep only that result in the transcript,
            // plus the progress line for a plan step the model closed
            // without a word.
            // A call the user denied never ran. The decision is theirs, so it
            // is stated plainly rather than hidden or shown as a failure.
            if (item.approvalDenied === true) {
              return (
                <div className="status-line" key={item.id} data-item-id={item.id}>
                  {timeline ? deniedActionWords(item, cwd) : deniedActionText(item)}
                </div>
              );
            }
            const consentOutcome = crossProviderSpawnOutcome(item);
            if (consentOutcome !== null) return <div className="status-line" key={item.id} data-item-id={item.id}>{consentOutcome}</div>;
            const paths = mediaByItem.get(item.id) ?? [];
            const report = stepReportByToolId.get(item.id);
            if (paths.length === 0 && report === undefined && !item.displayAttachments?.length) return null;
            return (
              <Fragment key={item.id}>
                {report !== undefined ? (
                  <div className="status-line plan-step" data-item-id={item.id}>
                    {report}
                  </div>
                ) : null}
                {paths.length > 0 ? (
                  <MediaStrip paths={paths} onOpen={openPicture} cwd={cwd} />
                ) : null}
                {!textOnly && item.displayAttachments?.filter(a => !groupedTools.has(item.id) || a.kind !== "image").map((attachment, index) => <DisplayAttachment key={`${attachment.id}:${index}`} attachment={attachment} toolName={item.toolName} sessionId={sessionKey} onOpenImage={openPicture} />)}
              </Fragment>
            );
          }
          case "media": {
            const paths = mediaByItem.get(item.id) ?? [];
            return paths.length > 0 ? (
              <MediaStrip key={item.id} paths={paths} onOpen={openPicture} cwd={cwd} />
            ) : null;
          }
          case "status":
            if (item.id === HISTORY_UNAVAILABLE_ID) {
              return (
                <div className="notice-line chat-open" key={item.id}>
                  <span>{item.text}</span>
                  {onRetryChatOpen !== undefined && (
                    <button type="button" onClick={onRetryChatOpen}>Try again</button>
                  )}
                </div>
              );
            }
            return (
              <div className="status-line" key={item.id}>
                {item.text}
              </div>
            );
          case "error":
            if (isTurnInterruption(item)) {
              return (
                <div className="notice-line interrupted" key={item.id} data-item-id={item.id}>
                  <span>{item.text}</span>
                  {!item.continued && onContinue !== undefined && !streaming &&
                    !items.slice(index + 1).some(later => later.kind === "user") && (
                    <button type="button" onClick={() => continueNotice(item.id)}>Continue</button>
                  )}
                </div>
              );
            }
            return (
              <div className="notice-line err" key={item.id}>
                ⨯ {item.text}
              </div>
            );
          case "turn-result": {
            const turn = plan?.cardsBefore.get(item.id);
            if (turn?.end) {
              const copy = assistantTextForTurn(items, index, showCostInGoals);
              return <AnswerActions key={item.id} copy={copy} latest={item.id === latestResultId} />;
            }
            if (isSilentTurnResult(item)) return null;
            if (!item.ok) {
              return (
                <div className="notice-line err" key={item.id}>
                  <span>⨯ {item.text}</span>
                </div>
              );
            }
            const copyText = assistantTextForTurn(items, index, showCostInGoals);
            return (
              <div className="msg-done" key={item.id}>
                {copyText.length > 0 && <CopyButton text={copyText} />}
                {item.durationMs !== undefined && (
                  <span className="msg-done-time">
                    {formatDuration(item.durationMs)}
                  </span>
                )}
                {item.durationMs !== undefined &&
                  item.durationMs > 0 &&
                  item.usage !== undefined &&
                  item.usage.outputTokens > 0 && (
                    <span className="msg-done-speed">
                      {" · "}
                      {(() => {
                        const rate =
                          item.usage.outputTokens / (item.durationMs / 1000);
                        return `${rate >= 10 ? Math.round(rate) : rate.toFixed(1)} tok/s`;
                      })()}
                    </span>
                  )}
              </div>
            );
          }
        }
        })();
        if (plan === null) return node;
        // Timeline: thinking no fold took, and a turn's cards, around the item.
        const reasoning = plan.reasoningAt.get(item.id);
        const after = plan.reasoningAt.get(`after:${item.id}`);
        const before = plan.cardsBefore.get(item.id);
        const cards = plan.cardsAfter.get(item.id);
        const turnAsks = plan.asksAfter.get(item.id);
        const askFold = plan.askFoldsBefore.get(item.id);
        const foldAfter = plan.foldsAfter.get(item.id);
        // A chat with Market cards: the same shape whether a card is here or not, so nothing is drawn anew as one moves.
        if (marketCardsAt !== undefined) return [
          <Fragment key={`tl-pre-${item.id}`}>
            {askFold !== undefined && <WorkFold cwd={cwd} sessionId={sessionKey} fold={askFold} formatDuration={timeline ? formatWorkDuration : formatDuration} verbOf={activityVerb} onOpenChild={openChildPart} />}
            {reasoning !== undefined && <ReasoningRows parts={reasoning} />}
          </Fragment>,
          ...marketBefore.get(item.id) ?? [],
          <Fragment key={`tl-${item.id}`}>
            {before !== undefined && <TurnCards hideUsage onPicture={openPicture} turn={before} {...endActions(before)}
              extra={turnPictures.get(before.id)} cwd={cwd} {...(sessionKey !== undefined ? { sessionId: sessionKey } : {})} />}
            {node}
            {foldAfter !== undefined && <WorkFold cwd={cwd} sessionId={sessionKey} fold={foldAfter} formatDuration={timeline ? formatWorkDuration : formatDuration} verbOf={activityVerb} onOpenChild={openChildPart} />}
            {after !== undefined && <ReasoningRows parts={after} />}
            {cards !== undefined && <TurnCards onPicture={openPicture} turn={cards} {...endActions(cards)} extra={turnPictures.get(cards.id)} cwd={cwd} {...(sessionKey !== undefined ? { sessionId: sessionKey } : {})} />}
            {turnAsks?.map(ask => <AskCard key={ask.id} ask={ask} cwd={cwd} {...(askActions ? { actions: askActions } : {})} />)}
          </Fragment>,
          ...marketAfter.get(item.id) ?? [],
        ];
        if (reasoning === undefined && after === undefined && before === undefined && cards === undefined && turnAsks === undefined && askFold === undefined && foldAfter === undefined) return node;
        return (
          <Fragment key={`tl-${item.id}`}>
            {askFold !== undefined && <WorkFold cwd={cwd} sessionId={sessionKey} fold={askFold} formatDuration={timeline ? formatWorkDuration : formatDuration} verbOf={activityVerb} onOpenChild={openChildPart} />}
            {reasoning !== undefined && <ReasoningRows parts={reasoning} />}
            {before !== undefined && <TurnCards hideUsage onPicture={openPicture} turn={before} {...endActions(before)}
              extra={turnPictures.get(before.id)} cwd={cwd} {...(sessionKey !== undefined ? { sessionId: sessionKey } : {})} />}
            {node}
            {foldAfter !== undefined && <WorkFold cwd={cwd} sessionId={sessionKey} fold={foldAfter} formatDuration={timeline ? formatWorkDuration : formatDuration} verbOf={activityVerb} onOpenChild={openChildPart} />}
            {after !== undefined && <ReasoningRows parts={after} />}
            {cards !== undefined && <TurnCards onPicture={openPicture} turn={cards} {...endActions(cards)} extra={turnPictures.get(cards.id)} cwd={cwd} {...(sessionKey !== undefined ? { sessionId: sessionKey } : {})} />}
            {turnAsks?.map(ask => <AskCard key={ask.id} ask={ask} cwd={cwd} {...(askActions ? { actions: askActions } : {})} />)}
          </Fragment>
        );
      })()))}
      {plan?.unplacedAsks.map(ask => <AskCard key={ask.id} ask={ask} cwd={cwd} {...(askActions ? { actions: askActions } : {})} />)}
      {marketCardsAt !== undefined ? (marketPlaced.has(lastUserId) ? null : marketCardsAt(lastUserId, true)) : marketCards}
      {unansweredTurn !== undefined && unansweredTurn.end === undefined && (
        <div className="tl-turn-cards" data-timeline="turn-cards">
          <NoAnswerLine retry={endActions(unansweredTurn).retry} changeModel={endActions(unansweredTurn).changeModel} />
        </div>
      )}
      {/* Short chat: the band flows right under the last message, exactly
          where the eye is. It moves to the pinned overlay when content
          overflows and starts scrolling behind it. */}
      {/* Parallel agents never render inline: while any are running the
          ticker itself becomes the indicator, and the tray holds the rest. */}
      {/* Timeline: the band always sits in the turn, where the answer starts and then at its end. */}
      {streaming && (timeline || !overflowing) && (
        <div className="ticker-flow">
          {liveLine}
        </div>
      )}
      </div>
      {timeline && lightbox !== null && mediaKind(lightbox) === "image" ? (
        <PictureViewer paths={chatPictures.paths} initialIndex={chatPictures.index} initial={lightbox} onClose={() => setLightbox(null)} />
      ) : lightbox !== null && (
        <Lightbox path={lightbox} onClose={() => setLightbox(null)} cwd={cwd} />
      )}
      <SelectionMenu
        containerRef={containerRef}
        rawTextById={rawTextById}
        onAttach={onAttachSelection}
      />
    </div>
    {timeline
      ? <ChatPromptNavigationRail containerRef={containerRef} sessionKey={sessionKey} items={promptNavigationItems} onNavigate={navigateToPrompt} />
      : <PromptNavigationRail {...legacyRail} items={promptNavigationItems} />}
    {/* The zone ends above whichever bottom surface is currently mounted
        (notice, queue, TODO, composer). Keeping the control here makes its
        anchor follow that stack through every open/close animation. */}
    {!atBottom && (
      <button
        type="button"
        className={`jump-bottom ${jumpGoing ? "going" : ""}`}
        aria-label="Jump to the latest message"
        title="Jump to the latest message"
        onClick={jumpToBottom}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
          <path
            d="M3.5 6.5 8 11l4.5-4.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
    )}
    {/* Pinned to the bottom only once the chat actually fills: in a short
        chat the band belongs right under the last message, not floating
        at the far edge of an empty screen. */}
    {streaming && overflowing && !timeline && (
      <div className="ticker-overlay">
        {liveLine}
      </div>
    )}
    </div>
  );
  return timeline ? (
    <TimelineAnswerContext.Provider value>
      <div className="timeline-transcript-row">
        {chat}
        {plan !== null && <OpenChildView turns={plan.turns} sessionId={sessionKey} formatDuration={formatWorkDuration} />}
      </div>
    </TimelineAnswerContext.Provider>
  ) : chat;
}
