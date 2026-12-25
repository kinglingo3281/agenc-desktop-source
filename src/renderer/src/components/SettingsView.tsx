import { ACP_AGENT_ROWS, CustomAgentSettings } from "./CustomAgentSettings.js";
import { LEGACY_CORE_CREDENTIAL_GUIDANCE, supportsCredentialEnvironment } from "../../../shared/coreCredentialCompatibility.js";
/**
 * Full-window settings, Codex-style: a section nav on the left ("Back to
 * app" on top) and rows of label + description + control on the right.
 * Data loads once at app start into settingsCache; sections render
 * instantly and refresh only after explicit mutations.
 */

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import type {
  LocalModelDetail,
  PermissionMode,
  ProviderStatusEntry,
  StateSnapshot,
} from "../../../shared/types.js";
import { onLiveModelsStale } from "../liveModelCache.js";
import { readLiveModels } from "../liveModels.js";
import type { AppUpdateState } from "../../../shared/appUpdates.js";
import { usesRendererWindowControls } from "../../../shared/windowChromeGeometry.js";
import type { AppUpdateAction } from "../useAppUpdate.js";
import { INTERFACE_COLOR_ROWS, InterfaceColorsPicker } from "./InterfaceColorsPicker.js";
import { UPDATE_ROWS, UpdateSettings } from "./UpdateSettings.js";
import type { AppSettings, PaletteId } from "../settings.js";
import {
  CHAT_WIDTHS,
  LINE_SPACINGS,
  PALETTES,
  resolveChatWidth,
  resolveLineSpacing,
} from "../settings.js";
import { cleanPersonName, PERSON_NAME_MAX_LENGTH } from "../../../shared/personName.js";
import type { AvatarChoice } from "../avatar.js";
import { avatarSrc } from "../avatar.js";
import { icons } from "../icons.js";
import { UiIcon } from "./UiIcon.js";
import { WindowControls } from "./WindowControls.js";
import { catalogContextWindow, catalogLabel, formatModelName,
  modelsForProvider, usableProviderDefault } from "../modelCatalog.js";
import { formerProvider } from "../../../shared/formerProviders.js";
import { PROVIDER_CATALOG } from "../providerCatalog.js";
import { ensureZeroDataRetentionDefault } from "../zeroDataRetentionDefault.js";
import {
  crossProviderChoices,
  loadCrossProviderSettings,
  crossProviderAllowsMore,
  saveCrossProviderSettings,
  settingsErrorText,
  stableProviderOrder,
  subAgentUnavailableReason,
  type CrossProviderSettings,
} from "../crossProviderSettings.js";
import { loadSubagentLimits, saveSubagentLimit, type SubagentLimits } from "../subagentLimits.js";
import {
  ModelPickerDialog,
  type PickerModel,
} from "./ModelPickerDialog.js";
import { PROVIDER_CARD_ROWS, PROVIDER_PANE_ROWS, ProvidersPane } from "./ProvidersPane.js";
import {
  modelsForPicker,
  providerHasAuthoritativeModelDiscovery,
} from "../modelPickerModels.js";
import { providerProbeCredentialRevision } from "../providerModelDiscovery.js";
import { describeProbeError } from "../probeErrorText.js";
import {
  cleanIpcError,
  refreshGitHubData,
  refreshProvidersData,
  settingsCache,
  startGrokOauthLogin,
  subscribeGrokOauthProgress,
} from "../settingsData.js";
import { AvatarPicker } from "./AvatarPicker.js";
import { ModalOverlay } from "./ModalOverlay.js";
import { sendKeys } from "../sendShortcut.js";
import { Select } from "./Select.js";
import { CARET_STYLES, resolveCaretStyle } from "../caretStyle.js";
import { DropdownChevron } from "./DropdownChevron.js";
import { TokenActivityDashboard } from "./TokenActivity.js";
import { ADVANCED_ROWS, AdvancedSettings } from "./AdvancedSettings.js";
import { LegalNoticeButtons } from "./LegalNotices.js";
import { CONNECTION_ROWS, ConnectionsSettings } from "./connections/ConnectionsSettings.js";
import { GIT_ROWS, GitSettings } from "./GitSettings.js";
import { GIT_PROJECT_ROWS } from "./GitProjectSettings.js";
import { MarketIcon } from "./market/MarketIcon.js";
import { MARKET_ROWS, MarketSettings, useRoomRecheck } from "./market/MarketSettings.js";
import { WHISPER_ROWS, WhisperSettings } from "./WhisperSettings.js";
import { WhisperIcon } from "./WhisperMode.js";
import { isWhisperAvailable } from "../whisperMode.js";
import whisperIcon from "../../assets/icon-whisper.svg";
import { SHORTCUT_NAMES, shortcutConflict, type ShortcutSetting } from "../shortcutValidation.js";
import {
  EDITABLE_SHORTCUTS, SHORTCUT_ROWS, acceleratorParts, fixedShortcuts, newlineKeys, sheetKeys,
} from "../keyboardShortcuts.js";
import { ShortcutKeys, useShortcutSheet } from "./ShortcutSheet.js";
import {
  boundedNumberInRange,
  resolveBoundedNumber,
  type NumberBounds,
} from "../boundedNumber.js";
import "./settings-audit.css";
import "./settings-surfaces.css";
import "./settings-selectors.css";
import { defaultProviderChangeBlockedReason } from "../providerDefaultGate.js";
import { timelineEnabled } from "../timeline.js";
import {
  SETTING_NOTE,
  SettingRevealContext,
  searchEntries,
  searchSettings,
  settingAttrs,
  settingRows,
  type SearchEntry,
  type SettingReveal,
  type SettingRow,
} from "../settingsSearch.js";
import { SettingsSearch, revealSetting } from "./SettingsSearch.js";

export type SettingsSection =
  | "whisper"
  | "connections"
  | "general"
  | "shortcuts"
  | "git"
  | "market"
  | "configuration"
  | "daemon"
  | "advanced"
  | "providers"
  | "profile"
  | "appearance"
  | "about";

export const SECTIONS: readonly { readonly id: SettingsNavSection; readonly label: string; readonly icon: string }[] = [
  { id: "general", label: "General", icon: icons.settings },
  { id: "profile", label: "Profile", icon: icons.comment },
  { id: "providers", label: "Providers", icon: icons.aiSearch },
  { id: "connections", label: "Connections", icon: icons.computer },
  { id: "whisper", label: "Whisper", icon: whisperIcon },
  { id: "appearance", label: "Appearance", icon: icons.image },
  { id: "shortcuts", label: "Shortcuts", icon: icons.zsh },
  { id: "git", label: "Git", icon: icons.archive },
  // Drawn with the sidebar's own Market icon (SectionIcon).
  { id: "market", label: "Market", icon: "" },
  { id: "advanced", label: "Advanced", icon: icons.wrench },
  { id: "about", label: "About", icon: icons.help },
];

/** A section's icon, in the nav and beside a search result. */
function SectionIcon({ section }: { readonly section: SettingsSection }): ReactNode {
  if (section === "whisper") return <WhisperIcon size={16} />;
  if (section === "market") return <MarketIcon size={16} />;
  return <UiIcon src={SECTIONS.find((entry) => entry.id === section)?.icon ?? icons.settings} size={16} />;
}

export const PERMISSION_OPTIONS = [
  { value: "default", label: "Ask for every tool" },
  { value: "plan", label: "Plan without changes" },
  { value: "acceptEdits", label: "Approve edits automatically" },
  { value: "bypassPermissions", label: "Bypass permissions" },
] as const;

/** One capitalized word naming the selected option of the permission menu. */
export const PERMISSION_LABELS: Readonly<Record<string, string>> = {
  default: "Ask",
  plan: "Plan",
  acceptEdits: "Edits",
  bypassPermissions: "Bypass",
};

/** Core commands stay isolated in every mode offered on Windows. */
export function permissionOptionsFor(
  platform: string = window.agenc?.platform ?? "",
): readonly { readonly value: PermissionMode; readonly label: string }[] {
  return platform === "win32"
    ? PERMISSION_OPTIONS.filter(({ value }) => value !== "bypassPermissions")
    : PERMISSION_OPTIONS;
}

/*
 * The rows of the sections this file draws, for the search at the top of the
 * nav (settingsSearch.ts). Each row takes its label and description from its
 * entry; a row drawn without one fails tests/settings-search-index.test.ts.
 */
const GENERAL_ROWS = settingRows("general", {
  lightMode: { name: "Light mode", desc: "Start new sessions with fewer tools and load others as needed. Existing sessions keep their mode.", also: ["fewer tools"] },
  newSessions: { name: "New sessions", desc: "With or without a project folder.", also: ["no project"] },
  defaultFolder: { name: "Default project folder", desc: "Working directory for new project sessions.", also: ["directory", "cwd", "path"] },
  permissionMode: { name: "Permission mode", desc: typeof window !== "undefined" && window.agenc?.platform === "win32"
    ? "New sessions only. Commands use a temporary folder. Use file tools for project files."
    : "New sessions only; existing permissions stay unchanged.", also: ["permissions", "approvals", "ask", "bypass"] },
  goalSpend: { name: "Spend limit", desc: "A goal stops when it has cost this much. 0 removes the limit.", also: ["goals", "budget", "cost", "dollars"] },
  goalTime: { name: "Time limit", desc: "A goal stops when it has run this long. 0 removes the limit.", also: ["goals", "hours"] },
  linkPreviews: { name: "Link previews", desc: "Show the title, text and image of links in chats. Pages are fetched from this computer.", also: ["links", "url"] },
  notifications: { name: "Desktop notifications", desc: "Task completion and approvals while the app is in the background.", also: ["notify", "alerts"] },
});

/**
 * Link previews fetch web links only, and the chat look keeps a web link a
 * plain link (Transcript.tsx, timelinePresentation): there the switch would
 * change nothing, so Settings leaves the row out (rt17-a bug 1).
 */
export function linkPreviewsRowShown(): boolean {
  return !timelineEnabled();
}

const GENERAL_SHOWN_ROWS: Readonly<Record<string, SettingRow>> = linkPreviewsRowShown()
  ? GENERAL_ROWS
  : Object.fromEntries(Object.entries(GENERAL_ROWS).filter(([name]) => name !== "linkPreviews"));

const PROFILE_ROWS = settingRows("profile", {
  name: { name: "Your name", desc: "The AI can greet you by it. Kept on this computer.", also: ["name", "greeting", "welcome", "call me"] },
  picture: { name: "Profile picture", desc: "Choose an illustration or a local image.", also: ["avatar", "photo"] },
  tokenActivity: { name: "Token activity", desc: "Tokens, turns and cost this month on this device.", also: ["usage", "spend", "credits", "billing"] },
});

const PROVIDER_ROWS = settingRows("providers", {
  defaultProvider: { name: "Default provider", desc: "Used by new sessions; existing sessions keep their model." },
  defaultModel: { name: "Default model", desc: "From that provider's family." },
  daemon: { name: "Daemon", desc: "Restart the daemon if a provider is still using old credentials.", also: ["restart", "credentials"] },
});

const SUBAGENT_ROWS = settingRows("providers", {
  subagents: { name: "Let agents use other providers", desc: "Sub-agents run on the providers you check, without asking.", also: ["subagents", "cross provider"] },
  subagentsAuto: { name: "Choose providers automatically", desc: "The agent may pick a checked provider on its own.", also: ["subagents"], under: "subagents" },
});

const APPEARANCE_ROWS = settingRows("appearance", {
  theme: { name: "App theme", desc: "Choose light, dark, or follow the system theme.", also: ["dark mode", "light mode", "night", "color scheme"] },
  goalCost: { name: "Show cost in Goals", desc: "Show dollar amounts and estimated costs in Goal views.", also: ["price", "money"] },
  caret: { name: "Writing cursor", desc: "Choose the cursor used in chat.", also: ["caret"] },
  chatWidth: { name: "Chat width", desc: "How wide the chat column is.", also: ["column", "reading width", "narrow", "wide", "full width"] },
  lineSpacing: { name: "Line spacing", desc: "Space between lines in chat answers.", also: ["line height", "compact", "relaxed"] },
  uiSize: { name: "UI size", desc: "Scales the whole interface (14 px = 100%).", also: ["zoom", "scale", "font size", "text size"] },
  glass: { name: "Glass surfaces", desc: "Frosted translucent panels over the ambient backdrop. Turn off for the flat theme.", also: ["transparency", "blur"] },
  palette: { name: "Backdrop palette", desc: "Colors behind the glass surfaces.", also: ["background", "wallpaper"] },
});

const CODE_ROWS = settingRows("appearance", {
  codeFont: { name: "Code font size", desc: "Code blocks and diff views.", also: ["monospace", "font"] },
  lineNumbers: { name: "Show line numbers", desc: "Display line numbers in markdown code blocks." },
  wrap: { name: "Wrap long lines", desc: "Wrap long code lines instead of scrolling horizontally.", also: ["word wrap"] },
});

const ABOUT_ROWS = settingRows("about", {
  desktop: { name: "AgenC Desktop", desc: "The version of this app.", also: ["version"] },
  core: { name: "AgenC Core", desc: "Runs sessions, tools and permissions.", also: ["runtime"] },
  docs: { name: "Documentation", desc: "AgenC Core guides and source on GitHub.", also: ["docs", "help"] },
  source: { name: "Source code", desc: "The source code of AgenC Desktop, and where to report problems.", also: ["github", "agpl", "issues", "feedback", "contribute", "open source"] },
  license: {
    name: "License",
    desc: "© 2026 Tetsuo.AI Inc. AgenC Desktop is free software under the GNU Affero General Public License, version 3. Official builds also come with terms of use.",
    also: ["eula", "end user license", "terms", "copyright", "third-party licenses", "open source notices"],
  },
});

/** The sections the nav lists. `configuration` and `daemon` open Advanced. */
export type SettingsNavSection = Exclude<SettingsSection, "configuration" | "daemon">;

/** Plain words for a whole section. */
const SECTION_WORDS: Partial<Record<SettingsNavSection, readonly string[]>> = {
  profile: ["usage"],
  providers: ["models", "api keys"],
  connections: ["telegram", "ssh", "remote"],
  whisper: ["voice", "speech", "microphone", "mic", "dictation"],
  appearance: ["theme", "colors", "dark mode"],
  shortcuts: ["keyboard", "keys", "hotkeys"],
  git: ["github", "repository"],
  advanced: ["config", "mcp", "plugins"],
  about: ["version", "help"],
};

const rowsOf = (...groups: readonly Readonly<Record<string, SettingRow>>[]): readonly SettingRow[] =>
  groups.flatMap((group) => Object.values(group));

/**
 * Every section's rows, in the order they are drawn. A section added to the
 * nav does not compile until it is listed here.
 */
export const SETTINGS_SEARCH_ROWS: Readonly<Record<SettingsNavSection, readonly SettingRow[]>> = {
  general: rowsOf(UPDATE_ROWS, ACP_AGENT_ROWS, GENERAL_SHOWN_ROWS),
  profile: rowsOf(PROFILE_ROWS),
  providers: rowsOf(PROVIDER_ROWS, PROVIDER_PANE_ROWS, PROVIDER_CARD_ROWS, SUBAGENT_ROWS),
  connections: rowsOf(CONNECTION_ROWS),
  whisper: rowsOf(WHISPER_ROWS),
  appearance: rowsOf(APPEARANCE_ROWS, INTERFACE_COLOR_ROWS, CODE_ROWS),
  shortcuts: rowsOf(SHORTCUT_ROWS),
  git: rowsOf(GIT_ROWS, GIT_PROJECT_ROWS),
  market: rowsOf(MARKET_ROWS),
  advanced: rowsOf(ADVANCED_ROWS),
  about: rowsOf(ABOUT_ROWS),
};

/** What the search goes through: the sections the nav shows, then their rows. */
export function settingsSearchEntries(sections: readonly { readonly id: SettingsNavSection; readonly label: string }[]): SearchEntry[] {
  const shown = sections.map(({ id, label }) => {
    const also = SECTION_WORDS[id];
    return also === undefined ? { id, label } : { id, label, also };
  });
  return searchEntries(shown, shown.flatMap(({ id }) => SETTINGS_SEARCH_ROWS[id]));
}

function acceleratorFromKeyEvent(
  event: KeyboardEvent<HTMLButtonElement>,
): string | null {
  const key = event.key;
  if (["Control", "Meta", "Alt", "Shift"].includes(key)) return null;
  if (!(event.ctrlKey || event.metaKey || event.altKey)) return null;
  let main: string;
  if (/^[a-z]$/i.test(key)) main = key.toUpperCase();
  else if (/^[0-9]$/.test(key)) main = key;
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(key)) main = key;
  else return null;
  const parts: string[] = [];
  if (window.agenc.platform === "darwin") {
    if (event.metaKey) parts.push("CommandOrControl");
    if (event.ctrlKey) parts.push("Control");
  } else {
    if (event.ctrlKey) parts.push("CommandOrControl");
    if (event.metaKey) parts.push("Super");
  }
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  parts.push(main);
  return parts.join("+");
}

function ShortcutInput({
  label,
  onCaptureChange,
  value,
  fallback,
  onChange,
}: {
  readonly label: string;
  readonly onCaptureChange: (capturing: boolean) => Promise<boolean>;
  readonly value: string;
  readonly fallback: string;
  readonly onChange: (accel: string) => void;
}): ReactNode {
  const parts = acceleratorParts(value, window.agenc.platform);
  const [capturing, setCapturing] = useState(false);
  const captureEpoch = useRef(0);
  useEffect(() => () => { captureEpoch.current += 1; void onCaptureChange(false); }, [onCaptureChange]);
  useEffect(() => { if (!capturing) void onCaptureChange(false); }, [capturing, onCaptureChange]);
  return (
    <button
      className={`shortcut-btn ${capturing ? "capturing" : ""}`}
      aria-label={`${label}: ${capturing ? "Press keys" : parts.join("+")}`}
      aria-pressed={capturing}
      title="Click, then press the new combination. Esc cancels, Backspace resets."
      onClick={() => {
        const epoch = ++captureEpoch.current;
        void onCaptureChange(true).then(accepted => {
          if (accepted && epoch === captureEpoch.current) setCapturing(true);
        });
      }}
      onBlur={() => { captureEpoch.current += 1; setCapturing(false); void onCaptureChange(false); }}
      onKeyDown={(event) => {
        if (!capturing) return;
        if (event.key === "Tab") { setCapturing(false); return; }
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") {
          setCapturing(false);
          return;
        }
        if (event.key === "Backspace") {
          onChange(fallback);
          setCapturing(false);
          return;
        }
        const accel = acceleratorFromKeyEvent(event);
        if (accel !== null) {
          onChange(accel);
          setCapturing(false);
        }
      }}
    >
      {capturing ? (
        <span className="shortcut-hint">Press keys…</span>
      ) : (
        <ShortcutKeys chords={[parts]} />
      )}
    </button>
  );
}

/**
 * A settings row. Its label and description come from its entry in the search
 * index; `title` and `desc` replace them on screen for a row whose words
 * follow its state. A row that is not a setting (a loading line) is a `note`.
 */
type RowProps = { readonly desc?: string; readonly children?: ReactNode } & (
  | { readonly setting: SettingRow; readonly title?: string; readonly note?: never }
  | { readonly note: true; readonly title: string; readonly setting?: never }
);

function Row({ setting, note, title, desc, children }: RowProps): ReactNode {
  const text = desc ?? setting?.desc;
  return (
    <div className="setting-row" {...(note ? SETTING_NOTE : settingAttrs(setting))}>
      <div className="setting-text">
        <div className="setting-title">{title ?? setting?.name}</div>
        {text && <div className="setting-desc">{text}</div>}
      </div>
      {children !== undefined && (
        <div className="setting-control">{children}</div>
      )}
    </div>
  );
}

/**
 * A bounded numeric setting. Typing edits a draft: a value already inside
 * the bounds applies at once, so the spinner and a pasted value stay live,
 * while anything else waits for blur or Enter and is then clamped, or for
 * an empty or non-numeric draft dropped in favour of the current value.
 * The outcome is said under the field. See boundedNumber.ts.
 */
function NumberField({
  label,
  value,
  unit,
  step,
  bounds,
  className,
  onChange,
}: {
  readonly label: string;
  readonly value: number;
  readonly unit: string;
  readonly step: number;
  readonly bounds: NumberBounds;
  readonly className: "setting-number" | "setting-num";
  readonly onChange: (value: number) => void;
}): ReactNode {
  const [draft, setDraft] = useState(String(value));
  const [message, setMessage] = useState<string | null>(null);
  const editing = useRef(false);
  const messageId = useId();
  useEffect(() => {
    if (!editing.current) setDraft(String(value));
  }, [value]);
  const settle = (): void => {
    const result = resolveBoundedNumber(draft, value, bounds);
    setDraft(String(result.value));
    setMessage(result.message);
    if (result.value !== value) onChange(result.value);
  };
  return (
    <div className="setting-number-field">
      <div className={className}>
        <input
          type="number"
          min={bounds.min}
          max={bounds.max}
          step={step}
          aria-label={label}
          aria-invalid={message !== null ? true : undefined}
          aria-describedby={message !== null ? messageId : undefined}
          value={draft}
          onFocus={() => {
            editing.current = true;
          }}
          onChange={(event) => {
            const next = event.target.value;
            setDraft(next);
            setMessage(null);
            const live = boundedNumberInRange(next, bounds);
            if (live !== null && live !== value) onChange(live);
          }}
          onBlur={() => {
            editing.current = false;
            settle();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              settle();
            }
          }}
        />
        <span>{unit}</span>
      </div>
      {message !== null && (
        <p id={messageId} className="settings-feedback is-error" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}

/**
 * The person's name (Settings > Profile). Typing edits a draft and keeps the
 * cleaned name at once (one line, no control characters, at most
 * PERSON_NAME_MAX_LENGTH characters: personName.ts); leaving the field or
 * pressing Enter shows the name as kept.
 */
function PersonNameField({ value, onChange }: {
  readonly value: string;
  readonly onChange: (value: string) => void;
}): ReactNode {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  return (
    <input
      type="text"
      value={draft}
      aria-label="Your name"
      placeholder="Not set"
      maxLength={PERSON_NAME_MAX_LENGTH}
      autoComplete="off"
      spellCheck={false}
      onFocus={() => { editing.current = true; }}
      onChange={(event) => {
        setDraft(event.target.value);
        const cleaned = cleanPersonName(event.target.value);
        if (cleaned !== value) onChange(cleaned);
      }}
      onBlur={() => {
        editing.current = false;
        setDraft(cleanPersonName(draft));
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
    />
  );
}

function Switch({
  label,
  checked,
  onChange,
}: {
  readonly label: string;
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}): ReactNode {
  return (
    <button
      className={`switch ${checked ? "on" : ""}`}
      role="switch"
      aria-label={label}
      aria-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="knob" />
    </button>
  );
}


/** Providers the list shows before Show more. */
const CROSS_PROVIDER_VISIBLE = 4;

const CROSS_PROVIDER_HELP = [
  "Sub-agents run on the providers you check, without asking. This covers every chat on this computer, including routines and goals.",
  "Each one uses your key or subscription for that provider, and makes at most 32 model calls.",
  "If a provider runs out of funds, every later sub-agent in that chat needs your approval.",
  "Each provider card sets the effort and speed of its sub-agents. By default they run at the lowest effort and standard speed.",
] as const;

/**
 * Settings > Providers: which providers sub-agents may use without asking.
 * The provider list opens with the switch and shows four rows until Show
 * more; both open and close in place.
 */
export function CrossProviderGroup({
  settings,
  choices,
  saving,
  error,
  notice,
  providerName,
  unavailableReason,
  onChange,
}: {
  readonly settings: CrossProviderSettings | null;
  readonly choices: readonly string[];
  readonly saving: boolean;
  readonly error: string | null;
  readonly notice: string | null;
  readonly providerName: (provider: string) => string;
  readonly unavailableReason: (provider: string) => string | undefined;
  readonly onChange: (next: CrossProviderSettings) => void;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const helpId = useId();
  const moreId = useId();
  const orderRef = useRef<string[] | undefined>(undefined);
  const order = settings === null ? [...choices]
    : stableProviderOrder(orderRef.current, choices, settings.allowed);
  if (settings !== null) orderRef.current = order;
  const enabled = settings?.enabled === true;
  const visible = order.slice(0, CROSS_PROVIDER_VISIBLE);
  const hidden = order.slice(CROSS_PROVIDER_VISIBLE);
  const hiddenOn = settings === null ? 0 : hidden.filter((provider) => settings.allowed.includes(provider)).length;
  const row = (provider: string, index: number): ReactNode => {
    if (settings === null) return null;
    const name = providerName(provider);
    const checked = settings.allowed.includes(provider);
    const unavailable = unavailableReason(provider);
    const desc = unavailable;
    return (
      // The whole row is the label, so a click anywhere on it toggles the box.
      <label
        key={provider}
        className={`setting-row xp-row${unavailable !== undefined && !checked ? " is-unavailable" : ""}`}
        style={{ "--xp-i": index + 1 } as CSSProperties}
      >
        <span className="setting-text">
          <span className="setting-title">{name}</span>
          {desc !== undefined && <span className="setting-desc">{desc}</span>}
        </span>
        <input
          type="checkbox"
          className="xp-check"
          aria-label={`Use ${name} for sub-agents`}
          checked={checked}
          // A provider Core would refuse can still be unchecked.
          disabled={saving || (unavailable !== undefined && !checked)}
          onChange={(event) => onChange({
            ...settings,
            allowed: event.target.checked
              ? [...settings.allowed, provider]
              : settings.allowed.filter((entry) => entry !== provider),
          })}
        />
      </label>
    );
  };
  return (
    <>
      <div className="settings-group-label">Agents on other providers</div>
      <div className="settings-group xp-group" {...settingAttrs(SUBAGENT_ROWS.subagents)}>
        {settings !== null && (
          <div className="setting-row xp-head">
            <div className="setting-text">
              <div className="setting-title xp-title">
                <span>{SUBAGENT_ROWS.subagents.name}</span>
                <span className="xp-help">
                  <button type="button" className="xp-help-trigger" aria-label="What this setting does" aria-describedby={helpId}>?</button>
                  <span className="xp-help-pop" role="tooltip" id={helpId}>
                    {CROSS_PROVIDER_HELP.map((line) => <span key={line} className="xp-help-line">{line}</span>)}
                  </span>
                </span>
              </div>
              <div className="setting-desc xp-summary">{SUBAGENT_ROWS.subagents.desc}</div>
            </div>
            <div className="setting-control">
              <Switch
                label="Let agents use other providers"
                checked={settings.enabled}
                onChange={(value) => { if (!saving) onChange({ ...settings, enabled: value }); }}
              />
            </div>
          </div>
        )}
        {settings !== null && (
          <div className={`xp-reveal ${enabled ? "is-open" : ""}`} inert={!enabled}>
            <div className="xp-reveal-inner">
              {/* A label like the provider rows, so a click anywhere on it flips the switch. */}
              <label className="setting-row xp-row xp-auto" style={{ "--xp-i": 0 } as CSSProperties} {...settingAttrs(SUBAGENT_ROWS.subagentsAuto)}>
                <span className="setting-text">
                  <span className="setting-title">{SUBAGENT_ROWS.subagentsAuto.name}</span>
                  <span className="setting-desc">
                    {settings.auto === true
                      ? SUBAGENT_ROWS.subagentsAuto.desc
                      : "Off: sub-agents use another provider only when your message names it."}
                  </span>
                </span>
                <Switch
                  label="Choose providers automatically"
                  checked={settings.auto === true}
                  onChange={(value) => { if (!saving) onChange({ ...settings, auto: value }); }}
                />
              </label>
              {visible.map(row)}
              {order.length === 0 && (
                <Row note title="No provider connected" desc="Connect a provider above to use it for sub-agents." />
              )}
              {hidden.length > 0 && (
                <>
                  <div id={moreId} className={`xp-reveal ${expanded ? "is-open" : ""}`} inert={!expanded}>
                    <div className="xp-reveal-inner">{hidden.map(row)}</div>
                  </div>
                  <button
                    type="button"
                    className="xp-more"
                    aria-expanded={expanded}
                    aria-controls={moreId}
                    onClick={() => setExpanded((value) => !value)}
                  >
                    <span>{expanded ? "Show less" : `Show ${hidden.length} more${hiddenOn > 0 ? ` (${hiddenOn} on)` : ""}`}</span>
                    <svg className="xp-chevron" viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </button>
                </>
              )}
            </div>
          </div>
        )}
        {notice !== null && <div className="settings-feedback" role="status">{notice}</div>}
        {error !== null && <div className="settings-feedback is-error" role="alert">{error}</div>}
      </div>
    </>
  );
}

/** Modal prompt for secrets (provider keys, tokens). Solid, no blur. */
export function SecretPrompt({
  title,
  desc,
  placeholder,
  saveLabel,
  removeLabel,
  onSave,
  onRemove,
  onClose,
}: {
  readonly title: string;
  readonly desc: string;
  readonly placeholder: string;
  readonly saveLabel: string;
  readonly removeLabel?: string;
  readonly onSave: (value: string) => Promise<void>;
  readonly onRemove?: () => Promise<void>;
  readonly onClose: () => void;
}): ReactNode {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const returnFocus = useRef(document.activeElement);
  useEffect(() => {
    if (busy) dialogRef.current?.focus();
    else dialogRef.current?.querySelector<HTMLInputElement>("input")?.focus();
  }, [busy]);
  useEffect(() => () => {
    if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) returnFocus.current.focus();
  }, []);

  const save = async (): Promise<void> => {
    if (busy || value.trim().length === 0) return;
    setBusy(true);
    setError(null);
    try {
      await onSave(value);
      onClose();
    } catch (err) {
      setError(cleanIpcError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalOverlay className="overlay" onClick={() => { if (!busy) onClose(); }}>
      <div ref={dialogRef} tabIndex={-1} className="dialog secret-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); if (!busy) onClose(); }
          if (event.key !== "Tab") return;
          const controls = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement | HTMLButtonElement>("input:not(:disabled), button:not(:disabled)"));
          if (controls.length === 0) { event.preventDefault(); event.currentTarget.focus(); return; }
          const first = controls[0], last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
        }}>
        <h2 id={titleId} title={title}>{title}</h2>
        <p className="dialog-sub" id={descriptionId} title={desc}>{desc}</p>
        <input
          className="secret-input"
          type="password"
          autoFocus
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-label={title}
          aria-describedby={descriptionId}
          placeholder={placeholder}
          value={value}
          disabled={busy}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") { event.preventDefault(); void save(); }
          }}
        />
        {error !== null && (
          <p className="secret-error" role="alert" title={error}>
            {error}
          </p>
        )}
        <div className="dialog-actions">
          {onRemove !== undefined && removeLabel !== undefined && (
            <button
              className="btn-danger"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                void onRemove().then(onClose).catch(error => setError(cleanIpcError(error))).finally(() => setBusy(false));
              }}
            >
              {removeLabel}
            </button>
          )}
          <button className="btn-secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn-primary"
            disabled={busy || value.trim().length === 0}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : saveLabel}
          </button>
        </div>
      </div>
    </ModalOverlay>
  );
}

type SecretTarget =
  | { readonly kind: "provider"; readonly envVar: string; readonly provider: string }
  | { readonly kind: "github" };

export function SettingsView({
  snapshot,
  settings,
  avatarChoice,
  initialSection,
  initialSetting,
  onChangeSettings,
  onChangeAvatar,
  onReconnect,
  onReloadDaemon,
  projectCwd = null,
  onOpenPlugins,
  openaiAuthMode,
  openaiAuthModeKnown,
  credentialGeneration,
  openaiCredentialGeneration,
  onProviderCredentialChanged,
  onOpenAiAuthRefresh,
  onBack,
  appUpdate = null,
  appUpdateBusy = null,
  appUpdateError = null,
  hasActiveWork = false,
  onCheckAppUpdate,
  onDownloadAppUpdate,
  onInstallAppUpdate,
  onSetAppUpdateAutomaticChecks,
  defaultsError = null,
  defaultsSaving = false,
  onRetryDefaults,
}: {
  readonly snapshot: StateSnapshot;
  readonly settings: AppSettings;
  readonly avatarChoice: AvatarChoice;
  readonly initialSection?: SettingsSection;
  /** Opens on this row (its `data-setting` key) as if the search had picked it. */
  readonly initialSetting?: string;
  readonly onChangeSettings: (settings: AppSettings) => void;
  readonly onChangeAvatar: (choice: AvatarChoice) => void;
  readonly onReconnect: () => Promise<void>;
  readonly onReloadDaemon: () => Promise<void>;
  readonly projectCwd?: string | null;
  readonly onOpenPlugins: () => void;
  readonly openaiAuthMode: "chatgpt" | "apiKey" | null;
  readonly openaiAuthModeKnown: boolean;
  readonly credentialGeneration: number;
  readonly openaiCredentialGeneration: number;
  readonly onProviderCredentialChanged: () => void;
  readonly onOpenAiAuthRefresh: (
    credentialChanged?: boolean,
  ) => Promise<void>;
  readonly onBack: () => void;
  readonly appUpdate?: AppUpdateState | null;
  readonly appUpdateBusy?: AppUpdateAction | null;
  readonly appUpdateError?: string | null;
  readonly hasActiveWork?: boolean;
  readonly onCheckAppUpdate?: () => void;
  readonly onDownloadAppUpdate?: () => void;
  readonly onInstallAppUpdate?: () => void;
  readonly onSetAppUpdateAutomaticChecks?: (enabled: boolean) => void;
  readonly defaultsError?: string | null;
  readonly defaultsSaving?: boolean;
  readonly onRetryDefaults?: () => void;
}): ReactNode {
  const [startRow] = useState(() => initialSetting === undefined ? undefined
    : Object.values(SETTINGS_SEARCH_ROWS).flat().find((row) => row.key === initialSetting));
  const [section, setSection] = useState<SettingsSection>(
    startRow?.section ?? (initialSection === "configuration" || initialSection === "daemon" ? "advanced" : initialSection ?? "general"),
  );
  useRoomRecheck(section === "market");
  const [, forceRender] = useState(0);
  const bump = (): void => forceRender((n) => n + 1);
  const [secretTarget, setSecretTarget] = useState<SecretTarget | null>(null);

  // The search at the top of the nav: its results take the sections' place.
  const whisperShown = isWhisperAvailable();
  const navSections = useMemo(() => SECTIONS.filter(entry => entry.id !== "whisper" || whisperShown), [whisperShown]);
  const searchIndex = useMemo(() => settingsSearchEntries(navSections), [navSections]);
  const [query, setQuery] = useState("");
  const searching = query.trim().length > 0;
  const searchResults = useMemo(() => searchSettings(searchIndex, query), [searchIndex, query]);
  const [reveal, setReveal] = useState<SettingReveal | null>(startRow === undefined ? null : { key: startRow.key, seq: 1 });
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pickSetting = (entry: SearchEntry): void => {
    setSection(entry.section);
    setReveal((last) => ({ key: entry.key, seq: (last?.seq ?? 0) + 1 }));
  };
  // Each pick is shown once, after its section has rendered.
  useEffect(() => {
    const scroller = scrollRef.current;
    const entry = reveal === null ? undefined : searchIndex.find((candidate) => candidate.key === reveal.key);
    if (scroller === null || entry === undefined) return undefined;
    return revealSetting(scroller, entry);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);

  const [needsRestart, setNeedsRestart] = useState(false);
  const [crossProvider, setCrossProvider] = useState<CrossProviderSettings | null>(null);
  const [crossProviderSaving, setCrossProviderSaving] = useState(false);
  const [crossProviderError, setCrossProviderError] = useState<string | null>(null);
  const [crossProviderNotice, setCrossProviderNotice] = useState<string | null>(null);
  // Read synchronously by the load effect: coming back to the section while a
  // save runs must not show a state read between its two writes.
  const crossProviderSavingRef = useRef(false);
  useEffect(() => {
    if (section !== "providers" || crossProviderSavingRef.current) return;
    let cancelled = false;
    loadCrossProviderSettings(window.agenc).then((loaded) => {
      if (cancelled) return;
      setCrossProvider(loaded);
      setCrossProviderError(null);
    }, (error: unknown) => {
      if (cancelled) return;
      // Controls stay hidden: a save from a state Core never printed would
      // overwrite the stored list.
      setCrossProvider(null);
      setCrossProviderError(`Could not read this setting: ${settingsErrorText(error)}`);
    });
    return () => { cancelled = true; };
  }, [section]);
  const [subagentLimits, setSubagentLimits] = useState<SubagentLimits | null>(null);
  const [subagentLimitSaving, setSubagentLimitSaving] = useState<string | null>(null);
  const [subagentLimitError, setSubagentLimitError] = useState<{ readonly provider: string; readonly message: string } | null>(null);
  const subagentLimitSavingRef = useRef(false);
  useEffect(() => {
    if (section !== "providers" || subagentLimitSavingRef.current) return;
    let cancelled = false;
    // An unreadable value hides the lines: a save from a guess could overwrite a limit.
    loadSubagentLimits(window.agenc).then(
      (loaded) => { if (!cancelled) setSubagentLimits(loaded); },
      () => { if (!cancelled) setSubagentLimits(null); },
    );
    return () => { cancelled = true; };
  }, [section]);
  const changeSubagentLimit = async (provider: string, field: "effort" | "speed", value: string): Promise<void> => {
    if (subagentLimitSavingRef.current) return;
    subagentLimitSavingRef.current = true;
    setSubagentLimitSaving(provider);
    setSubagentLimitError(null);
    try {
      await saveSubagentLimit(window.agenc, provider, field, value);
      // Open chats take the new limit with the reload. A chat that cannot
      // read it keeps the lower of the two, which Core enforces.
      await window.agenc.reloadDaemon().catch(() => undefined);
    } catch (error) {
      setSubagentLimitError({ provider, message: `Could not save: ${settingsErrorText(error)}` });
    } finally {
      // Show what Core stored.
      await loadSubagentLimits(window.agenc).then(setSubagentLimits, () => setSubagentLimits(null));
      subagentLimitSavingRef.current = false;
      setSubagentLimitSaving(null);
    }
  };
  const changeCrossProvider = async (next: CrossProviderSettings): Promise<void> => {
    const previous = crossProvider;
    if (previous === null || crossProviderSavingRef.current) return;
    crossProviderSavingRef.current = true;
    setCrossProvider(next);
    setCrossProviderSaving(true);
    setCrossProviderError(null);
    setCrossProviderNotice(null);
    try {
      await saveCrossProviderSettings(window.agenc, previous, next);
      // The reload brings the change to chats that are already open. A chat
      // that cannot re-read its settings is narrowed by Core, so only a change
      // that allows more can miss it.
      try {
        const reloaded = await window.agenc.reloadDaemon();
        const missed = reloaded?.crossProviderFailures ?? 0;
        if (missed > 0 && crossProviderAllowsMore(previous, next)) {
          setCrossProviderNotice(`Saved. ${missed === 1 ? "One open chat" : `${missed} open chats`} could not read the change and will use it after a restart.`);
        }
      } catch {
        setCrossProviderNotice("Saved. Chats that are already open keep the previous choice until AgenC restarts.");
      }
    } catch (error) {
      setCrossProviderError(`Could not save: ${settingsErrorText(error)}`);
      // Show what Core stored, which can be half of the change.
      await loadCrossProviderSettings(window.agenc).then(setCrossProvider, () => setCrossProvider(null));
    } finally {
      crossProviderSavingRef.current = false;
      setCrossProviderSaving(false);
    }
  };
  const [defaultChangeNotice, setDefaultChangeNotice] = useState<string | null>(
    null,
  );
  const [restarting, setRestarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const { sheet: shortcutSheet, show: showShortcuts } = useShortcutSheet(settings);
  const [shortcutError, setShortcutError] = useState<string | null>(null);
  const captureShortcut = useCallback(async (suspended: boolean): Promise<boolean> => {
    try {
      await window.agenc.setMenuShortcuts({ newSession: settings.shortcutNewSession,
        reconnect: settings.shortcutReconnect, modelPicker: settings.shortcutModelPicker, suspended });
      return true;
    } catch (error) { setShortcutError(cleanIpcError(error)); return false; }
  }, [settings.shortcutNewSession, settings.shortcutReconnect, settings.shortcutModelPicker]);
  // OAuth busy/error live in settingsCache, not useState: the browser
  // flow runs for minutes and must survive this view unmounting, or its
  // outcome lands in a dead component and the user never sees it.
  const openaiSignIn = async (): Promise<void> => {
    settingsCache.openaiBusy = true;
    settingsCache.openaiError = null;
    bump();
    try {
      const account = await window.agenc.openaiOauthLogin();
      settingsCache.openaiAccount =
        account.length > 0 ? account : "ChatGPT account";
      await refreshProvidersData();
      await onOpenAiAuthRefresh(true);
    } catch (error) {
      settingsCache.openaiError = cleanIpcError(error);
    } finally {
      settingsCache.openaiBusy = false;
      bump();
    }
  };

  const openaiSignOut = async (): Promise<void> => {
    settingsCache.openaiBusy = true;
    settingsCache.openaiError = null;
    bump();
    try {
      await window.agenc.openaiOauthLogout();
      settingsCache.openaiAccount = null;
      await refreshProvidersData();
      await onOpenAiAuthRefresh(true);
    } catch (error) {
      settingsCache.openaiError = cleanIpcError(error);
    } finally {
      settingsCache.openaiBusy = false;
      bump();
    }
  };

  const grokSignIn = async (): Promise<void> => {
    bump();
    try {
      await startGrokOauthLogin();
    } catch {
      // The shared auth state retains the cleaned Core error.
    } finally {
      bump();
    }
  };

  const grokSignOut = async (): Promise<void> => {
    settingsCache.grokBusy = true;
    settingsCache.grokError = null;
    bump();
    try {
      await window.agenc.grokOauthLogout();
      settingsCache.grokAccount = null;
      await refreshProvidersData();
    } catch (error) {
      settingsCache.grokError = cleanIpcError(error);
    } finally {
      settingsCache.grokBusy = false;
      bump();
    }
  };
  // While a browser sign-in is in flight, poll-render so a remounted
  // view picks up the outcome (the settling closure can only bump the
  // mount that started the flow, which may be long gone).
  useEffect(() => {
    if (!settingsCache.openaiBusy && !settingsCache.grokBusy) return undefined;
    const timer = setInterval(bump, 1500);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsCache.openaiBusy, settingsCache.grokBusy]);

  useEffect(() => subscribeGrokOauthProgress(bump), []);

  useEffect(() => {
    if (section !== "providers") return;
    let current = true;
    void refreshProvidersData().then(() => { if (current) bump(); });
    return () => { current = false; };
  }, [section]);

  const providers: readonly ProviderStatusEntry[] | null = settingsCache.providers;
  const storedKeys = settingsCache.storedKeys;
  // Defaults rows open the shared picker dialog instead of native
  // selects: provider row starts on the provider panel, model row on
  // the model list; either pick lands in the saved defaults.
  const [defaultsPicker, setDefaultsPicker] = useState<
    null | "provider" | "model"
  >(null);
  const [dpLive, setDpLive] = useState<readonly string[]>([]);
  const [dpLiveDetails, setDpLiveDetails] = useState<Readonly<Record<string, LocalModelDetail>>>({});
  const [dpLiveFor, setDpLiveFor] = useState<string | null>(null);
  // A setting the listing depends on changed (OpenRouter's zero data
  // retention): read it again, now if the picker is open.
  useEffect(() => onLiveModelsStale((providerId) => {
    setDpLiveFor((current) => (current === providerId ? null : current));
  }), []);
  const [dpProbing, setDpProbing] = useState(false);
  const [dpError, setDpError] = useState<string | null>(null);
  const dpProbeEpochRef = useRef(0);
  const defaultsProviderId =
    settings.defaultProvider.length > 0
      ? settings.defaultProvider
      : (snapshot.defaultProvider ?? "");
  const dpMeta = PROVIDER_CATALOG.find(
    (meta) => meta.id === defaultsProviderId,
  );
  const dpUrl = dpMeta?.kind === "local"
    ? settingsCache.localBaseUrls[defaultsProviderId] ?? dpMeta.localUrl ?? null
    : dpMeta?.listModelsUrl ?? null;
  const dpCredentialRevision = providerProbeCredentialRevision(
    defaultsProviderId,
    credentialGeneration,
    openaiCredentialGeneration,
  );
  const dpProbe = async (): Promise<void> => {
    if (defaultsProviderId.length === 0 || dpUrl === null) return;
    const epoch = ++dpProbeEpochRef.current;
    setDpProbing(true);
    setDpError(null);
    try {
      if (defaultsProviderId === "openai") await onOpenAiAuthRefresh();
      const result = await readLiveModels(
        defaultsProviderId,
        dpUrl,
        dpMeta?.envVar,
      );
      if (result.ok && epoch === dpProbeEpochRef.current) {
        setDpLive(result.models);
        setDpLiveDetails(result.details ?? {});
        setDpLiveFor(defaultsProviderId);
      } else if (!result.ok && epoch === dpProbeEpochRef.current) {
        setDpError(describeProbeError(result.error, dpMeta?.kind === "local" ? "local" : "cloud"));
      }
    } catch (error) {
      if (epoch === dpProbeEpochRef.current) setDpError(cleanIpcError(error));
    } finally {
      if (epoch === dpProbeEpochRef.current) setDpProbing(false);
    }
  };
  useEffect(() => {
    dpProbeEpochRef.current += 1;
    setDpLive([]);
    setDpLiveFor(null);
    setDpProbing(false);
    setDpError(null);
  }, [defaultsProviderId, dpCredentialRevision, dpUrl]);
  useEffect(() => {
    if (defaultsPicker === null) return;
    if (defaultsProviderId.length === 0) return;
    if (defaultsProviderId === "openai") void onOpenAiAuthRefresh();
    if (dpLiveFor === defaultsProviderId) return;
    setDpLive([]);
    void dpProbe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    defaultsPicker,
    defaultsProviderId,
    dpLiveFor,
    dpCredentialRevision,
  ]);
  const dpCurated: readonly PickerModel[] =
    defaultsProviderId === "openai" && !openaiAuthModeKnown
      ? []
      : modelsForProvider(defaultsProviderId, {
          chatgptOnly:
            defaultsProviderId === "openai" && openaiAuthMode === "chatgpt",
        }).map((entry) => ({
    id: entry.model,
    label: entry.label,
    contextWindow: catalogContextWindow(entry.model, defaultsProviderId),
        }));
  const dpModels: readonly PickerModel[] = modelsForPicker({
    providerId: defaultsProviderId,
    curated: dpCurated,
    discovered: dpLiveFor === defaultsProviderId ? dpLive : [],
    discoveredDetails: dpLiveDetails,
    discoveryCurrent: dpLiveFor === defaultsProviderId,
  });
  const dpProviders = (() => {
    const known = new Set(snapshot.providers.map((entry) => entry.name));
    const connected = (meta: (typeof PROVIDER_CATALOG)[number]): boolean => {
      if (known.has(meta.id)) return true;
      const entry = providers?.find((status) => status.provider === meta.id);
      if (entry?.usable === true) return true;
      const envVar = entry?.keyEnvVar ?? meta.envVar;
      return envVar !== undefined && storedKeys.includes(envVar);
    };
    return PROVIDER_CATALOG.map(
      (meta) => ({
        id: meta.id,
        name: meta.name,
        kind: connected(meta) || meta.kind !== "cloud" ? meta.kind : "no key",
      }),
    ).sort((a, b) =>
      (a.kind === "no key" ? 1 : 0) - (b.kind === "no key" ? 1 : 0),
    );
  })();
  const dpPickProvider = (value: string): void => {
    const openAiUnknown = value === "openai" && !openaiAuthModeKnown;
    const chatgpt = value === "openai" && openaiAuthMode === "chatgpt";
    const model =
      (openAiUnknown
        ? []
        : [
            ...(chatgpt
              ? []
              : [
                  usableProviderDefault(
                    value,
                    snapshot.providers.find((entry) => entry.name === value)?.defaultModel,
                  ),
                ]),
            modelsForProvider(value, { chatgptOnly: chatgpt })[0]?.model,
          ]).find(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.length > 0,
      ) ?? "";
    onChangeSettings({
      ...settings,
      defaultAgent: "agenc",
      defaultProvider: value,
      defaultModel: model,
    });
  };

  const sortedProviders =
    providers === null
      ? null
      : [...providers].sort((a, b) =>
          a.usable === b.usable
            ? a.provider.localeCompare(b.provider)
            : a.usable
              ? -1
              : 1,
        );

  const set = <Key extends keyof AppSettings>(
    key: Key,
    value: AppSettings[Key],
  ): void => {
    onChangeSettings({ ...settings, [key]: value });
  };

  const browseCwd = async (): Promise<void> => {
    setActionError(null);
    try {
    const picked = await window.agenc.pickDirectory();
    if (picked !== null) {
      onChangeSettings({
        ...settings,
        defaultCwd: picked,
        defaultProjectMode: "project",
      });
    }
    } catch (error) { setActionError(cleanIpcError(error)); }
  };

  const changeShortcut = (key: ShortcutSetting, value: string): void => {
    const error = shortcutConflict(settings, key, value, window.agenc.platform);
    setShortcutError(error);
    if (error === null) set(key, value);
  };

  const restartDaemonNow = async (): Promise<void> => {
    if (restarting || hasActiveWork) return;
    setRestarting(true);
    setActionError(null);
    try {
      await window.agenc.restartDaemon();
      setNeedsRestart(false);
      await refreshProvidersData();
      bump();
    } catch (error) {
      setActionError(cleanIpcError(error));
    } finally {
      setRestarting(false);
    }
  };

  return (
    <div className="app settings-app">
      {shortcutSheet}
      <aside className="sidebar settings-nav">
        <div className="side-top">
          <nav className="side-nav">
            <button className="side-item" onClick={onBack}>
              <span className="chevron back">
                <UiIcon src={icons.chevron} size={14} />
              </span>
              <span className="label">Back to app</span>
            </button>
            <SettingsSearch
              query={query}
              results={searchResults}
              picked={reveal?.key ?? null}
              onQueryChange={setQuery}
              onPick={pickSetting}
              icon={(entry) => <SectionIcon section={entry.section} />}
            />
            {!searching && navSections.map((entry) => (
              <button
                key={entry.id}
                className={`side-item ${section === entry.id ? "active" : ""}`}
                aria-current={section === entry.id ? "page" : undefined}
                onClick={() => { setSection(entry.id); setReveal(null); }}
              >
                <SectionIcon section={entry.id} />
                <span className="label">{entry.label}</span>
              </button>
            ))}
          </nav>
        </div>
      </aside>

      <main className="main">
        <div className="main-column">
        {(window.agenc.platform === "darwin" ||
          usesRendererWindowControls(window.agenc.platform)) && (
          <div className="topbar">
            {usesRendererWindowControls(window.agenc.platform) && <WindowControls />}
          </div>
        )}
        <section className="panel settings-panel">
          <SettingRevealContext.Provider value={reveal}>
          <div className="settings-scroll" ref={scrollRef}>
            {actionError && <p className="settings-feedback is-error" role="alert">{actionError}</p>}
            {section === "general" && (
              <>
                <h1 className="settings-heading">General</h1>
                <UpdateSettings state={appUpdate} busy={appUpdateBusy} error={appUpdateError}
                  appVersion={snapshot.appVersion} hasActiveWork={hasActiveWork}
                  onCheck={() => onCheckAppUpdate?.()} onDownload={() => onDownloadAppUpdate?.()}
                  onInstall={() => onInstallAppUpdate?.()}
                  onSetAutomaticChecks={onSetAppUpdateAutomaticChecks} />
                <CustomAgentSettings />
                <div className="settings-group-label">Sessions</div>
                <div className="settings-group">
                  <Row setting={GENERAL_ROWS.lightMode}>
                    <Switch label="Light mode" checked={settings.defaultLightMode}
                      onChange={(value) => set("defaultLightMode", value)} />
                  </Row>
                  <Row setting={GENERAL_ROWS.newSessions}>
                    <Select ariaLabel="New sessions" value={settings.defaultProjectMode}
                      options={[{ value: "project", label: "Project folder" }, { value: "none", label: "No project" }]}
                      onChange={(value) => set("defaultProjectMode", value as AppSettings["defaultProjectMode"])} />
                  </Row>
                  <Row
                    setting={GENERAL_ROWS.defaultFolder}
                    desc={settings.defaultProjectMode === "none" ? "Saved for the next project session." : undefined}
                  >
                    <div className="setting-cwd">
                      <input
                        type="text"
                        value={settings.defaultCwd}
                        aria-label="Default project folder"
                        placeholder="Choose a folder…"
                        onChange={(event) => set("defaultCwd", event.target.value)}
                      />
                      <button
                        className="btn-secondary"
                        onClick={() => void browseCwd()}
                      >
                        Browse…
                      </button>
                    </div>
                  </Row>
                  <Row setting={GENERAL_ROWS.permissionMode}>
                    <Select
                      ariaLabel="Permission mode"
                      value={settings.defaultPermissionMode}
                      options={[...permissionOptionsFor()]}
                      onChange={(value) =>
                        set("defaultPermissionMode", value as PermissionMode)
                      }
                    />
                  </Row>
                </div>
                <div className="settings-group-label">Goals</div>
                <div className="settings-group">
                  <Row setting={GENERAL_ROWS.goalSpend}>
                    <NumberField
                      label="Goal spend limit in US dollars"
                      value={settings.goalMaxCostUsd}
                      unit="USD"
                      step={1}
                      bounds={{ min: 0, max: 1000 }}
                      className="setting-number"
                      onChange={(value) => set("goalMaxCostUsd", value)}
                    />
                  </Row>
                  <Row setting={GENERAL_ROWS.goalTime}>
                    <NumberField
                      label="Goal time limit in hours"
                      value={settings.goalMaxHours}
                      unit="hours"
                      step={0.5}
                      bounds={{ min: 0, max: 24 }}
                      className="setting-number"
                      onChange={(value) => set("goalMaxHours", value)}
                    />
                  </Row>
                </div>
                {linkPreviewsRowShown() ? (<>
                <div className="settings-group-label">Chat</div>
                <div className="settings-group">
                  <Row setting={GENERAL_ROWS.linkPreviews}>
                    <Switch label="Link previews" checked={settings.linkPreviews} onChange={(value) => set("linkPreviews", value)} />
                  </Row>
                </div>
                </>) : null}
                <div className="settings-group-label">Notifications</div>
                <div className="settings-group">
                  <Row setting={GENERAL_ROWS.notifications}>
                    <Switch
                      label="Desktop notifications"
                      checked={settings.notifications}
                      onChange={(value) => set("notifications", value)}
                    />
                  </Row>
                </div>
              </>
            )}

            {section === "profile" && (
              <>
                <h1 className="settings-heading">Profile</h1>
                <div className="settings-group">
                  <Row setting={PROFILE_ROWS.name}>
                    <PersonNameField value={settings.personName} onChange={(value) => set("personName", value)} />
                  </Row>
                  <Row setting={PROFILE_ROWS.picture}>
                    <img
                      className="setting-avatar-preview"
                      src={avatarSrc(avatarChoice)}
                      alt=""
                    />
                  </Row>
                  <div className="setting-row picker-row" {...settingAttrs(PROFILE_ROWS.picture)}>
                    <AvatarPicker choice={avatarChoice} onChange={onChangeAvatar} />
                  </div>
                </div>

                <div {...settingAttrs(PROFILE_ROWS.tokenActivity)}>
                  <div className="settings-group-label">{PROFILE_ROWS.tokenActivity.name}</div>
                  {/* The dashboard carries its own this-month header. */}
                  <TokenActivityDashboard />
                </div>

              </>
            )}

            {section === "providers" && (
              <>
                <h1 className="settings-heading">Providers</h1>
                {defaultsSaving && <p className="settings-feedback" role="status">Saving defaults…</p>}
                {defaultsError && <div className="settings-feedback is-error" role="alert">{defaultsError}
                  {onRetryDefaults && <button type="button" className="btn-secondary" disabled={defaultsSaving} onClick={onRetryDefaults}>Retry</button>}
                </div>}
                <div className="settings-group-label">Defaults</div>
                <div className="settings-group">
                  <Row setting={PROVIDER_ROWS.defaultProvider}>
                    <button
                      className="mp-trigger"
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={defaultsPicker === "provider"}
                      onClick={() => setDefaultsPicker("provider")}
                    >
                      <span className="select-label">{PROVIDER_CATALOG.find(
                        (meta) => meta.id === defaultsProviderId,
                      )?.name ??
                        (defaultsProviderId.length > 0
                          ? defaultsProviderId
                          : "daemon default")}</span>
                      <DropdownChevron />
                    </button>
                  </Row>
                  <Row setting={PROVIDER_ROWS.defaultModel}>
                    <button
                      className="mp-trigger"
                      type="button"
                      aria-haspopup="dialog"
                      aria-expanded={defaultsPicker === "model"}
                      onClick={() => setDefaultsPicker("model")}
                    >
                      <span className="select-label">{settings.defaultModel.length > 0
                        // The model's name, as the composer and the picker show it ("DeepSeek V4.1 Flash", not "deepseek-flash").
                        ? catalogLabel(settings.defaultModel, defaultsProviderId) ?? formatModelName(settings.defaultModel)
                        : "provider default"}</span>
                      <DropdownChevron />
                    </button>
                  </Row>
                </div>
                {/* Legacy external daemons also need a reachable restart after adding a key. */}
                  <div className="settings-group" style={{ margin: "12px 0" }}>
                    <Row
                      setting={PROVIDER_ROWS.daemon}
                      title={needsRestart ? "Changes saved" : undefined}
                      desc={snapshot.status === "connected" && !supportsCredentialEnvironment(snapshot.negotiatedProtocolVersion) ? LEGACY_CORE_CREDENTIAL_GUIDANCE : hasActiveWork ? "Finish active tasks before restarting." : needsRestart ? "Restart to clear old credentials or apply the saved server." : undefined}
                    >
                      <button
                        className="btn-primary"
                        disabled={restarting || hasActiveWork}
                        onClick={() => void restartDaemonNow()}
                      >
                        {restarting ? "Restarting…" : "Restart daemon"}
                      </button>
                    </Row>
                  </div>
                {sortedProviders === null && settingsCache.providersError === null && (
                  <div className="settings-group">
                    <Row note title="Loading…" desc="Running agenc providers --json" />
                  </div>
                )}
                {defaultChangeNotice !== null && (
                  <div className="settings-group" role="alert">
                    <Row note title="Default not changed" desc={defaultChangeNotice} />
                  </div>
                )}
                <ProvidersPane
                  api={{
                    entries: providers,
                    error: settingsCache.providersError,
                    storedKeys,
                    withheldKeys: settingsCache.withheldKeys,
                    lockedKeys: settingsCache.lockedKeys,
                    onKeysOpened: async () => {
                      onProviderCredentialChanged();
                      if (settingsCache.lockedKeys.names.includes("OPENAI_API_KEY")) await onOpenAiAuthRefresh(true);
                      await refreshProvidersData();
                      bump();
                      return settingsCache.lockedKeys.names;
                    },
                    onSetKey: (provider, envVar) =>
                      setSecretTarget({ kind: "provider", envVar, provider }),
                    onDeleteKey: async (envVar) => {
                        await window.agenc.deleteProviderKey(envVar);
                        setNeedsRestart(true);
                        onProviderCredentialChanged();
                        if (envVar === "OPENAI_API_KEY") {
                          await onOpenAiAuthRefresh(true);
                        }
                        await refreshProvidersData();
                        bump();
                      },
                    grokAccount: settingsCache.grokAccount,
                    grokBusy: settingsCache.grokBusy,
                    grokError: settingsCache.grokError,
                    grokProgress: settingsCache.grokProgress,
                    onGrokSignIn: () => void grokSignIn(),
                    onGrokSignOut: () => void grokSignOut(),
                    openaiAccount: settingsCache.openaiAccount,
                    openaiBusy: settingsCache.openaiBusy,
                    openaiError: settingsCache.openaiError,
                    openaiAuthMode,
                    openaiAuthModeKnown,
                    credentialGeneration,
                    openaiCredentialGeneration,
                    onAuthChanged: async (provider) => {
                      onProviderCredentialChanged();
                      if (provider === "openai") await onOpenAiAuthRefresh(true);
                      await refreshProvidersData();
                      bump();
                    },
                    spendWarnings: settings.providerSpendWarnings,
                    onSpendWarningChange: (provider, amount) => {
                      const warnings = { ...settings.providerSpendWarnings };
                      if (amount === null) delete warnings[provider];
                      else warnings[provider] = amount;
                      onChangeSettings({ ...settings, providerSpendWarnings: warnings });
                    },
                    onOpenaiSignIn: () => void openaiSignIn(),
                    onOpenaiSignOut: () => void openaiSignOut(),
                    subagentLimits,
                    subagentLimitSaving,
                    subagentLimitError,
                    onSubagentLimitChange: (provider, field, value) => void changeSubagentLimit(provider, field, value),
                    compatBaseUrl: settingsCache.compatBaseUrl,
                    localBaseUrls: settingsCache.localBaseUrls,
                    onAdoptVeniceKey: async () => {
                      const result = await window.agenc.adoptVeniceCustomEndpointKey();
                      if (result.ok) {
                        // Like a key saved in the dialog: new sessions carry it at once.
                        onProviderCredentialChanged();
                        await refreshProvidersData();
                        bump();
                      }
                      return result;
                    },
                    onProbeCloud: readLiveModels,
                    onProbeLocal: (provider, url) =>
                      window.agenc.probeLocalModels(provider, url),
                    onSaveLocalUrl: async (provider, url) => {
                      await window.agenc.configSet(
                        `providers.${provider}.base_url`,
                        url,
                      );
                      // Soft reload picks the URL up in place; only if the
                      // daemon cannot reload does the restart banner appear.
                      try {
                        await window.agenc.reloadDaemon();
                      } catch {
                        setNeedsRestart(true);
                      }
                      await refreshProvidersData();
                      bump();
                    },
                    defaultProvider:
                      settings.defaultProvider.length > 0
                        ? settings.defaultProvider
                        : (snapshot.defaultProvider ?? ""),
                    defaultModel: settings.defaultModel,
                    onUseProvider: (provider, model) => {
                      // A provider without working credentials must not become
                      // the default: the daemon would route every new session
                      // to it (#184).
                      const blocked = defaultProviderChangeBlockedReason(
                        provider,
                        model,
                        providers,
                      );
                      setDefaultChangeNotice(blocked);
                      if (blocked !== null) return;
                      // The App-level defaults effect persists to config.toml
                      // for new sessions only. Existing sessions stay unchanged.
                      onChangeSettings({
                        ...settings,
                        defaultAgent: "agenc",
                        defaultProvider: provider,
                        defaultModel: model,
                      });
                    },
                  }}
                />
                {(crossProvider !== null || crossProviderError !== null) && (
                  <CrossProviderGroup
                    settings={crossProvider}
                    choices={crossProvider === null ? [] : crossProviderChoices(providers,
                      crossProvider.allowed, PROVIDER_CATALOG.map((meta) => meta.id))}
                    saving={crossProviderSaving}
                    error={crossProviderError}
                    notice={crossProviderNotice}
                    providerName={(provider) => PROVIDER_CATALOG.find((meta) => meta.id === provider)?.name ?? formerProvider(provider) ?? provider}
                    unavailableReason={(provider) => subAgentUnavailableReason(provider, settingsCache.localBaseUrls)}
                    onChange={(next) => void changeCrossProvider(next)}
                  />
                )}
              </>
            )}

            {section === "appearance" && (
              <>
                <h1 className="settings-heading">Appearance</h1>
                <div className="settings-group-label">Interface</div>
                <div className="settings-group">
                  <Row setting={APPEARANCE_ROWS.theme}>
                    <Select
                      ariaLabel="App theme"
                      value={settings.appTheme}
                      options={[
                        { value: "system", label: "System" },
                        { value: "light", label: "Light" },
                        { value: "dark", label: "Dark" },
                      ]}
                      onChange={(value) =>
                        set("appTheme", value as AppSettings["appTheme"])
                      }
                    />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.goalCost}>
                    <Switch label="Show cost in Goals" checked={settings.showCostInGoals}
                      onChange={(value) => set("showCostInGoals", value)} />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.caret}>
                    <Select
                      ariaLabel="Writing cursor"
                      value={settings.caretStyle}
                      options={CARET_STYLES}
                      onChange={(value) => set("caretStyle", resolveCaretStyle(value))}
                    />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.chatWidth}>
                    <Select
                      ariaLabel="Chat width"
                      value={settings.chatWidth}
                      options={CHAT_WIDTHS}
                      onChange={(value) => set("chatWidth", resolveChatWidth(value))}
                    />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.lineSpacing}>
                    <Select
                      ariaLabel="Line spacing"
                      value={settings.lineSpacing}
                      options={LINE_SPACINGS}
                      onChange={(value) => set("lineSpacing", resolveLineSpacing(value))}
                    />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.uiSize}>
                    <NumberField
                      label="UI size"
                      value={settings.uiFontSize}
                      unit="px"
                      step={1}
                      bounds={{ min: 12, max: 18, integer: true }}
                      className="setting-num"
                      onChange={(value) => set("uiFontSize", value)}
                    />
                  </Row>
                  <Row setting={APPEARANCE_ROWS.glass}>
                    <Switch
                      label="Glass surfaces"
                      checked={settings.glassTheme}
                      onChange={(value) => set("glassTheme", value)}
                    />
                  </Row>
                  <Row
                    setting={APPEARANCE_ROWS.palette}
                    desc={settings.glassTheme ? undefined : "Enable glass surfaces to choose a palette."}
                  >
                    <div className="palette-row">
                      {PALETTES.map((palette) => (
                        <button
                          key={palette.id}
                          type="button"
                          className={`palette-swatch palette-${palette.id} ${settings.palette === palette.id ? "selected" : ""}`}
                          aria-label={palette.label}
                          aria-pressed={settings.palette === palette.id}
                          disabled={!settings.glassTheme}
                          title={palette.label}
                          onClick={() => set("palette", palette.id as PaletteId)}
                        />
                      ))}
                    </div>
                  </Row>
                </div>
                <InterfaceColorsPicker value={settings.interfaceColors} onChange={value => set("interfaceColors", value)} />
                <div className="settings-group-label">Code</div>
                <div className="settings-group">
                  <Row setting={CODE_ROWS.codeFont}>
                    <NumberField
                      label="Code font size"
                      value={settings.codeFontSize}
                      unit="px"
                      step={1}
                      bounds={{ min: 10, max: 18, integer: true }}
                      className="setting-num"
                      onChange={(value) => set("codeFontSize", value)}
                    />
                  </Row>
                  <Row setting={CODE_ROWS.lineNumbers}>
                    <Switch
                      label="Show line numbers"
                      checked={settings.codeLineNumbers}
                      onChange={(value) => set("codeLineNumbers", value)}
                    />
                  </Row>
                  <Row setting={CODE_ROWS.wrap}>
                    <Switch
                      label="Wrap long lines"
                      checked={settings.codeWrap}
                      onChange={(value) => set("codeWrap", value)}
                    />
                  </Row>
                </div>
              </>
            )}

            {section === "shortcuts" && (
              <>
                <h1 className="settings-heading">Shortcuts</h1>
                <div className="settings-group">
                  <Row setting={SHORTCUT_ROWS.all}>
                    <button type="button" className="btn-secondary shortcut-sheet-trigger" onClick={showShortcuts}
                      aria-haspopup="dialog" aria-label="Show all keyboard shortcuts">
                      Show all shortcuts <ShortcutKeys chords={[sheetKeys(window.agenc.platform)]} />
                    </button>
                  </Row>
                </div>
                <div className="settings-group-label">
                  Editable: click and press the new combination
                </div>
                <div className="settings-group">
                  {EDITABLE_SHORTCUTS.map(({ row, setting, fallback }) => (
                    <Row key={row.key} setting={row}>
                      <ShortcutInput
                        label={`${SHORTCUT_NAMES[setting]} shortcut`}
                        onCaptureChange={captureShortcut}
                        value={settings[setting] || fallback}
                        fallback={fallback}
                        onChange={(accel) => changeShortcut(setting, accel)}
                      />
                    </Row>
                  ))}
                </div>
                {shortcutError && <p className="settings-feedback is-error" role="alert">{shortcutError}</p>}
                <div className="settings-group-label">Messages</div>
                <div className="settings-group">
                  <Row setting={SHORTCUT_ROWS.send}>
                    <Select ariaLabel={SHORTCUT_ROWS.send.name} value={settings.modifiedSend ? "modified" : "enter"}
                      options={[{ value: "enter", label: sendKeys(false, window.agenc.platform).join("+") },
                        { value: "modified", label: sendKeys(true, window.agenc.platform).join("+") }]}
                      onChange={value => set("modifiedSend", value === "modified")} />
                  </Row>
                  <Row setting={SHORTCUT_ROWS.newline}>
                    <ShortcutKeys chords={[newlineKeys(settings.modifiedSend)]} />
                  </Row>
                </div>
                <div className="settings-group-label">Fixed</div>
                <div className="settings-group">
                  {Object.values(fixedShortcuts(window.agenc.platform)).map(({ row, chords }) => (
                    <Row key={row.key} setting={row}>
                      <ShortcutKeys chords={chords} />
                    </Row>
                  ))}
                </div>
              </>
            )}

            {section === "git" && <GitSettings projectCwd={projectCwd} onSignIn={() => setSecretTarget({ kind: "github" })} />}
            {section === "connections" && <ConnectionsSettings projectCwd={projectCwd} onOpenSettings={() => setSection("general")} />}
            {section === "whisper" && isWhisperAvailable() && <WhisperSettings />}
            {section === "market" && <MarketSettings />}

            {section === "advanced" && (
              <AdvancedSettings snapshot={snapshot} projectCwd={projectCwd} onOpenPlugins={onOpenPlugins} onReconnect={onReconnect} onReloadDaemon={onReloadDaemon} />
            )}

            {section === "about" && (
              <>
                <h1 className="settings-heading">About</h1>
                <div className="settings-group-label">AgenC Desktop</div>
                <div className="settings-group">
                  <Row setting={ABOUT_ROWS.desktop} desc={`Version ${snapshot.appVersion}`} />
                  <Row setting={ABOUT_ROWS.core} />
                  <Row setting={ABOUT_ROWS.docs}>
                    <a
                      className="btn-secondary"
                      href="https://github.com/tetsuo-ai/agenc-core"
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label="Open the AgenC Core repository on GitHub"
                      style={{ textDecoration: "none" }}
                    >
                      Open Core
                    </a>
                  </Row>
                  <Row setting={ABOUT_ROWS.source}>
                    <a
                      className="btn-secondary"
                      href="https://github.com/tetsuo-ai/agenc-desktop-source"
                      target="_blank"
                      rel="noreferrer noopener"
                      aria-label="Open the AgenC Desktop source repository on GitHub"
                      style={{ textDecoration: "none" }}
                    >
                      Open source
                    </a>
                  </Row>
                  <Row setting={ABOUT_ROWS.license}>
                    <LegalNoticeButtons />
                  </Row>
                </div>
              </>
            )}
          </div>
          </SettingRevealContext.Provider>
        </section>
        </div>
      </main>

      {defaultsPicker !== null && (
        <ModelPickerDialog
          providerName={
            PROVIDER_CATALOG.find((meta) => meta.id === defaultsProviderId)
              ?.name ?? defaultsProviderId
          }
          providerId={defaultsProviderId}
          providers={dpProviders}
          onPickProvider={dpPickProvider}
          models={dpModels}
          allowCustom={
            !providerHasAuthoritativeModelDiscovery(defaultsProviderId)
          }
          current={settings.defaultModel}
          refreshing={dpProbing}
          error={dpError}
          {...(dpUrl !== null ? { onRefresh: () => void dpProbe() } : {})}
          onPick={(model) => onChangeSettings({ ...settings, defaultAgent: "agenc", defaultModel: model })}
          onClose={() => setDefaultsPicker(null)}
          startWithProviders={defaultsPicker === "provider"}
        />
      )}
      {secretTarget !== null && secretTarget.kind === "provider" && (
        <SecretPrompt
          key={secretTarget.provider + ":" + secretTarget.envVar}
          title={`${PROVIDER_CATALOG.find((entry) => entry.id === secretTarget.provider)?.name ?? secretTarget.provider} API key`}
          desc="Stored securely on this device."
          placeholder="Paste your key"
          saveLabel="Save"
          {...(storedKeys.includes(secretTarget.envVar)
            ? {
                removeLabel: "Remove key",
                onRemove: async () => {
                  await window.agenc.deleteProviderKey(secretTarget.envVar);
                  onProviderCredentialChanged();
                  if (secretTarget.envVar === "OPENAI_API_KEY") {
                    await onOpenAiAuthRefresh(true);
                  }
                  // Removal cannot be soft-applied: the old key lives in the
                  // daemon's environment until the process restarts, so a
                  // reload leaving the provider "working" would be the stale
                  // credential still answering — the opposite of removed.
                  setNeedsRestart(true);
                  await refreshProvidersData();
                  bump();
                },
              }
            : {})}
          onSave={async (value) => {
            const { provider, envVar } = secretTarget;
            await window.agenc.setProviderKey(envVar, value);
            // The keystore write is the save; the dialog closes on it. The
            // bookkeeping below carries on behind the pane: the daemon's
            // provider listing takes seconds and kept the dialog on
            // "Saving…" for that long.
            void (async () => {
              // A key is the moment a provider starts seeing prompts: where its
              // API takes zero data retention per request, turn it on now.
              await ensureZeroDataRetentionDefault(provider, window.agenc).catch(() => null);
              onProviderCredentialChanged();
              if (envVar === "OPENAI_API_KEY") {
                await onOpenAiAuthRefresh(true);
              }
              // No restart banner for ADDING a key: every session created
              // from now on carries the stored keys in its envOverrides, so
              // the credential works immediately — only the daemon's own
              // availability listing lags until its next spawn, and this
              // pane's display probes with the key directly. Removal keeps
              // the banner: the old key stays live in the daemon env.
              await refreshProvidersData();
              bump();
            })().catch(() => {});
          }}
          onClose={() => setSecretTarget(null)}
        />
      )}
      {secretTarget !== null && secretTarget.kind === "github" && (
        <SecretPrompt
          key="github"
          title="GitHub token"
          desc="Passed directly to GitHub CLI; not stored by the app."
          placeholder="ghp_… or github_pat_…"
          saveLabel="Sign in"
          onSave={async (value) => {
            await window.agenc.githubLogin(value);
            await refreshGitHubData();
            bump();
          }}
          onClose={() => setSecretTarget(null)}
        />
      )}
    </div>
  );
}
