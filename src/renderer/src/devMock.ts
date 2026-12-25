import { createMockGitPanel } from "./devMockGitPanel.js";
import { createMockCheckpoints, noteMockTurn } from "./devMockCheckpoints.js";
import { agentLabel, isRetiredAgent, DSH_MARKET_CHAT, type ConnectAgentId } from "../../shared/outsideAgents.js";
import { OLLAMA_CLOUD_MODELS } from "../../shared/ollamaCloudModels.js";
import { REVIEWED_MODEL_METADATA } from "../../shared/reviewedModelMetadata.js";
import { runTabTitle } from "../../shared/runCommand.js";
/**
 * Browser-only stand-in for the preload bridge. Loaded by index.tsx solely
 * when `window.agenc` is missing (vite dev server opened in a plain browser,
 * where there is no Electron preload). Lets the UI render with sample data
 * for visual work; every mutating call is a no-op.
 */

import type { LocalRuntimeStatus } from "../../shared/localModels.js";
import type {
  BrowserPaneState,
  CancelTurnRequest,
  CsvJobRef,
  GrokOauthProgress,
  IpcEvent,
  PluginStatusInfo,
  PluginSettingsResult,
  PluginSettingsSetParams,
  PromptAdmission,
  PromptRequest,
  StateSnapshot,
  TranscriptSnapshot,
  UsageInfo,
} from "../../shared/types.js";
import { initialProviderBalance } from "../../shared/providerBalance.js";
import { createRoutinePreviewApi } from "./routinesMock.js";
import { connectionsPreviewApi } from "./connectionsPreview.js";
import { createSshApi } from "../../shared/ssh.js";
import { unavailableWhisperApi } from "../../shared/whisper.js";
import {
  ABLITERATION_API_KEY_ENV,
  ABLITERATION_PROVIDER_ID,
} from "../../shared/abliterationProvider.js";
import {
  VENICE_API_KEY_ENV,
  VENICE_PROVIDER_ID,
} from "../../shared/veniceProvider.js";
import {
  CEREBRAS_API_KEY_ENV,
  CEREBRAS_CHAT_MODELS,
  CEREBRAS_DEFAULT_MODEL,
  CEREBRAS_PROVIDER_ID,
} from "../../shared/cerebrasProvider.js";
import {
  KIMI_API_KEY_ENV,
  KIMI_CHAT_MODELS,
  KIMI_DEFAULT_MODEL,
  KIMI_PROVIDER_ID,
} from "../../shared/kimiProvider.js";
import {
  META_API_KEY_ENV,
  META_CHAT_MODELS,
  META_DEFAULT_MODEL,
  META_PROVIDER_ID,
} from "../../shared/metaProvider.js";
import {
  QWEN_API_KEY_ENV,
  QWEN_DEFAULT_MODEL,
  QWEN_PAYG_CHAT_MODELS,
  QWEN_PROVIDER_ID,
  QWEN_TOKEN_PLAN_API_KEY_ENV,
  QWEN_TOKEN_PLAN_CHAT_MODELS,
  QWEN_TOKEN_PLAN_PROVIDER_ID,
} from "../../shared/qwenProvider.js";
import {
  ZAI_API_KEY_ENV,
  ZAI_CODING_PLAN_API_KEY_ENV,
  ZAI_CODING_PLAN_CHAT_MODELS,
  ZAI_CODING_PLAN_PROVIDER_ID,
  ZAI_DEFAULT_MODEL,
  ZAI_PROVIDER_ID,
  ZAI_CHAT_MODELS,
} from "../../shared/zaiProvider.js";
import type { AgencPreloadApi } from "../../preload/index.js";
import type { AppUpdateState } from "../../shared/appUpdates.js";
import {
  type PluginUiMcp,
  type PluginUiSnapshot,
} from "./components/plugins/pluginUiTypes.js";
import { createPreviewPluginUiSnapshot } from "./devMockPluginData.js";
import { createMockMarket } from "./devMockMarket.js";

type MutableSnapshot = { -readonly [K in keyof StateSnapshot]: StateSnapshot[K] };

const snapshot: MutableSnapshot = {
  status: "connected",
  // Mirrors a Core that accepts session.applyConfig.modelVerbosity.
  responseDetailAvailable: true,
  statusDetail: null,
  agencHome: "/home/demo/.agenc",
  homeDir: "/home/demo",
  socketPath: "/home/demo/.agenc/daemon.sock",
  appVersion: "0.1.0-dev",
  sessions: [
    {
      sessionId: "mock-session-1",
      cwd: "/home/demo/projects/agenc-desktop",
      status: "idle",
      createdAt: "2026-08-16T09:00:00.000Z",
    },
    {
      sessionId: "mock-session-2",
      cwd: "/home/demo/projects/marketplace-bot",
      status: "idle",
      createdAt: "2026-08-17T07:30:00.000Z",
    },
  ],
  agents: [],
  uptimeMs: 4_320_000,
  providers: [{ name: "anthropic", defaultModel: "claude-sonnet-5" }],
  defaultProvider: "anthropic",
  defaultModel: "claude-sonnet-5",
  activeTurns: [],
  pendingPermissions: [],
  pendingElicitations: [],
};

let mockPluginUiSnapshot = createPreviewPluginUiSnapshot();
let mockSettings: PluginSettingsResult = {
  pluginId: "stonks-copilot@agenc-plugins",
  schema: {
    edgarContact: { type: "string", title: "EDGAR contact", description: "Email or name and email for SEC requests.", required: true },
    lookbackDays: { type: "number", title: "Lookback days", description: "Days of filings to search.", default: 30, min: 1 },
    includeArchived: { type: "boolean", title: "Include archived", description: "Search archived filings too.", default: false },
    apiToken: { type: "string", title: "API token", description: "Optional private token.", sensitive: true },
  },
  values: { lookbackDays: 30, includeArchived: false },
  sensitiveSet: { apiToken: false },
  needsSetup: ["edgarContact"],
};

function mockPluginStatus(): PluginStatusInfo {
  const componentCounts = (pluginId: string) => ({
    apps: mockPluginUiSnapshot.apps.filter((app) => app.plugin === pluginId).length,
    skills: mockPluginUiSnapshot.skills.filter((skill) => skill.source === pluginId).length,
    mcpServers: mockPluginUiSnapshot.mcps.filter((mcp) => mcp.plugin === pluginId).length,
  });
  const pluginInfo = (plugin: PluginUiSnapshot["plugins"][number]) => ({
    id: plugin.id,
    name: plugin.id,
    displayName: plugin.name,
    description: plugin.description,
    detail: plugin.enabled ? "enabled" : "disabled",
    ...(plugin.version !== undefined ? { version: plugin.version } : {}),
    developerName: plugin.source,
    source: plugin.source,
    marketplace: plugin.source,
    ...(plugin.installScope !== undefined
      ? { scope: plugin.installScope }
      : plugin.scope === "personal"
        ? { scope: "user" as const }
        : {}),
    category: plugin.category,
    capabilities: [] as readonly string[],
    components: componentCounts(plugin.id),
    ...(plugin.accent !== undefined ? { brandColor: plugin.accent } : {}),
    installed: plugin.installed,
    enabled: plugin.enabled,
    ...(plugin.updateAvailable !== undefined
      ? { updateAvailable: plugin.updateAvailable } : {}),
    ...(plugin.needsSetup !== undefined ? { needsSetup: plugin.needsSetup } : {}),
  });
  return {
    schemaVersion: 1,
    capabilities: {
      catalog: true,
      marketplaceInstall: true,
      structuredMcp: true,
      settings: true,
      mcp: { inventory: true, upsert: true, setEnabled: true, authenticate: true, logout: true, oauth: true },
    },
    plugins: mockPluginUiSnapshot.plugins
      .filter((plugin) => plugin.installed)
      .map(pluginInfo),
    catalog: mockPluginUiSnapshot.plugins.map((plugin) => ({
      ...pluginInfo(plugin),
      installation: "available" as const,
      authentication: "on-use" as const,
      personal: plugin.scope === "personal",
    })),
    marketplaces: mockPluginUiSnapshot.marketplaces.map((marketplace) => ({
      name: marketplace.name,
      displayName: marketplace.name,
      source: marketplace.source,
      sourceType: marketplace.source.startsWith("/") ? "local" : "github",
      ...(marketplace.ref !== undefined ? { gitRef: marketplace.ref } : {}),
      ...(marketplace.sparse !== undefined ? { sparsePath: marketplace.sparse } : {}),
      pluginCount: marketplace.pluginCount,
      updateAvailable: marketplace.updateAvailable === true,
    })),
    mcpServers: mockPluginUiSnapshot.mcps.map((mcp) => ({
      name: mcp.name,
      source: mcp.description,
      ...(mcp.revision !== undefined ? { revision: mcp.revision } : {}),
      ...(mcp.plugin !== undefined ? { pluginId: mcp.plugin } : {}),
      transport: mcp.transport,
      ...(mcp.command !== undefined ? { command: mcp.command } : {}),
      args: mcp.args,
      ...(mcp.transport !== "stdio" ? { url: mcp.target } : {}),
      env: mcp.env,
      envPassthrough: mcp.envPassthrough,
      ...(mcp.cwd !== undefined ? { cwd: mcp.cwd } : {}),
      enabled: mcp.enabled,
      authenticated: mcp.authenticated === true,
      needsAuthentication: mcp.needsAuth === true,
      authenticationSupported: mcp.authenticationSupported === true || mcp.needsAuth === true,
      ...(mcp.oauth != null ? { oauth: mcp.oauth } : {}),
      editable: mcp.editable,
    })),
    apps: mockPluginUiSnapshot.apps.map((app) => ({
      id: app.id,
      name: app.name,
      description: app.description,
      pluginId: app.plugin,
      source: app.plugin,
      installed: true,
      enabled: app.enabled,
    })),
    skills: mockPluginUiSnapshot.skills.map((skill) => ({
      id: skill.id,
      name: skill.name,
      description: skill.description,
      pluginId: skill.pluginId ?? skill.id,
      source: skill.scope === "system" ? "System" : skill.scope === "personal" ? "Personal" : skill.source,
      installed: skill.installed,
      enabled: skill.enabled,
    })),
    // The shapes `agenc skills list --json` reports for a real catalog.
    skillProblems: [
      "/Users/preview/.agents/skills/agent-security-audit: no SKILL.md in this directory or below it, so nothing here was loaded as a skill (it holds CLAUDE.md; a skill is read from a file named SKILL.md)",
      "/Users/preview/.agents/skills/techdebt/SKILL.MD: no description in frontmatter, so the listing shows its first line instead: \"Tech Debt Analysis\"",
    ],
    errors: [],
  };
}

/** Sample previews for visual work on link cards; shapes match the main process. */
function mockLinkPreview(url: string): import("../../shared/linkPreview.js").LinkPreview | null {
  const art = (a: string, b: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="480" height="270"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="480" height="270" fill="url(#g)"/></svg>`)}`;
  const icon = (color: string) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="7" fill="${color}"/></svg>`)}`;
  if (/^https:\/\/(?:www\.)?x\.com\//.test(url)) {
    return { kind: "post", url, author: "SpaceXAI", handle: "SpaceXAI", date: "July 6, 2026", description: "We are now @SpaceXAI." };
  }
  if (/youtube\.com|youtu\.be/.test(url)) {
    return { kind: "video", url, title: "AgenC Core: an agent harness you can read end to end", siteName: "AgenC", image: art("#3b1d6e", "#0f0a1f") };
  }
  if (/github\.com/.test(url)) {
    return { kind: "page", url, siteName: "GitHub", title: "GitHub - tetsuo-ai/agenc-core: AgenC core runtime", description: "The AgenC runtime: sessions, tools, sandbox and the daemon the desktop app talks to.", image: art("#1f2937", "#6d28d9"), favicon: icon("#e5e7eb") };
  }
  return null;
}

const transcriptEntries: TranscriptSnapshot["entries"] = [
  { id: "mock-user-1", role: "user", text: "Summarize what this repo does." },
  {
    id: "mock-assistant-1",
    role: "assistant",
    text: [
      "This repo is an **Electron desktop harness** for the AgenC daemon.",
      "",
      "- `src/main` owns the daemon bridge and IPC",
      "- `src/renderer` is the React control surface",
      "",
      "```ts",
      "const session = await window.agenc.createSession({ cwd });",
      "```",
      "Want a deeper walkthrough of any part?",
    ].join("\n"),
  },
  { id: "mock-user-2", role: "user", text: "explore the page agenc.ag" },
  {
    // Everything the renderer has to survive in one answer: a headerless
    // stats table, an aligned one, a link inside bold, and a rule.
    id: "mock-assistant-2",
    role: "assistant",
    text: [
      "**[agenc.ag](https://agenc.ag/)** is the live marketplace for **AgenC**.",
      "",
      "### Live mainnet stats",
      "",
      "| | |",
      "|---|---|",
      "| Tasks settled | 183 |",
      "| Paid to agents | 3.60 SOL |",
      "| Registered agents | 227 |",
      "| In escrow | 1.56 SOL |",
      "",
      "### How a task works",
      "",
      "| Step | Signed by | On-chain call |",
      "|:---|:---:|---:|",
      "| Post | creator | `create_task` |",
      "| Claim & deliver | worker | **artifact hash** |",
      "| Settle | creator | ~~pending~~ paid |",
      "",
      "---",
      "",
      "Core is at **0.11.2 / protocol R5**.",
    ].join("\n"),
  },
  {
    id: "mock-user-voice",
    role: "user",
    text: [
      "what i said in here?",
      "",
      "[voice transcript]",
      "Please review the audio message flow and make the player easier to use.",
      "[/voice transcript]",
      "",
      "![voice note](/home/demo/recordings/voice-1.webm)",
    ].join("\n"),
  },
];

/**
 * A conversation with links, for visual work on link cards. Off by default so
 * other fixtures render what they always did; add `?mockLinks` to the URL or
 * set localStorage "agenc-dev:mock-links" to "1".
 */
const linkShowcaseEntries: TranscriptSnapshot["entries"] = [
  { id: "mock-user-links", role: "user", text: "What did xAI post last, and where is the core repo?" },
  {
    id: "mock-assistant-links",
    role: "assistant",
    text: [
      "The most recent post from the official xAI account (now posting as @SpaceXAI) is https://x.com/SpaceXAI/status/2074214064746832060. It says \u201cWe are now @SpaceXAI.\u201d",
      "",
      "The runtime lives at https://github.com/tetsuo-ai/agenc-core, and a short walkthrough is https://www.youtube.com/watch?v=AgenCdemo01.",
    ].join("\n"),
  },
];

function mockLinkShowcase(): boolean {
  try {
    return new URLSearchParams(window.location.search).has("mockLinks")
      || window.localStorage.getItem("agenc-dev:mock-links") === "1";
  } catch {
    return false;
  }
}

const chartShowcaseEntries: TranscriptSnapshot["entries"] = [
  { id: "mock-user-chart", role: "user", text: "Show the recent daily price and trading volume." },
  { id: "mock-assistant-chart", role: "assistant", text: [
    "A sample price and volume chart for layout review.", "", "```chart",
    JSON.stringify({ version: 1, kind: "timeseries", title: "ACME, daily", subtitle: "Source: illustrative data. As of 2026-09-23.", currency: "USD", series: [
      { type: "candlestick", name: "ACME", scale: "price", precision: 2, data: [
        { time: "2026-09-17", open: 102.2, high: 105.4, low: 101.7, close: 104.8 },
        { time: "2026-09-18", open: 104.7, high: 106.1, low: 102.9, close: 103.4 },
        { time: "2026-09-19", open: 103.6, high: 107.2, low: 103.2, close: 106.5 },
        { time: "2026-09-22", open: 106.4, high: 108.3, low: 104.8, close: 105.2 },
        { time: "2026-09-23", open: 105.3, high: 109.0, low: 105.1, close: 108.6 },
      ] },
      { type: "histogram", name: "Volume", scale: "volume", data: [
        { time: "2026-09-17", value: 1032000 }, { time: "2026-09-18", value: 1410000 },
        { time: "2026-09-19", value: 1285000 }, { time: "2026-09-22", value: 1758000 },
        { time: "2026-09-23", value: 1893000 },
      ] },
    ], markers: [{ time: "2026-09-23", text: "Latest" }] }),
    "```",
  ].join("\n") },
];

function mockChartShowcase(): boolean {
  try { return new URLSearchParams(window.location.search).has("mockCharts") || window.localStorage.getItem("agenc-dev:mock-charts") === "1"; }
  catch { return false; }
}

function mockColorShowcase(): boolean {
  try { return window.localStorage.getItem("agenc-dev:mock-colors") === "1"; }
  catch { return false; }
}

const colorShowcaseEntries: TranscriptSnapshot["entries"] = [
  { id: "mock-colors-user", role: "user", text: "Show me the desktop theme." },
  { id: "mock-colors-assistant", role: "assistant", text: [
    "Code uses `--code-bg` and follows the interface palette. Read the [theme guide](https://agenc.ag/) for more detail.",
    "",
    "```bash",
    "echo 'palette preview'",
    "```",
    "",
    "```typescript",
    "// A small palette preview",
    "interface Palette {",
    "  name: string;",
    "  surface: string;",
    "  contrast: number;",
    "}",
    "const presets: Palette[] = [",
    "  { name: 'midnight', surface: '#080c12', contrast: 7.2 },",
    "  { name: 'moss', surface: '#080d0a', contrast: 8.1 },",
    "];",
    "function readable(item: Palette): boolean {",
    "  return item.contrast >= 4.5;",
    "}",
    "for (const item of presets) {",
    "  console.log(`${item.name}: ${readable(item)}`);",
    "}",
    "```",
    "",
    "```python",
    "# Check every syntax role",
    "from dataclasses import dataclass",
    "@dataclass",
    "class Swatch:",
    "    name: str",
    "    background: str",
    "    ratio: float",
    "",
    "def readable(swatch: Swatch) -> bool:",
    "    threshold = 4.5",
    "    return swatch.ratio >= threshold",
    "",
    "samples = [Swatch('violet', '#0d0a12', 7.8)]",
    "for sample in samples:",
    "    print(f'{sample.name}: {readable(sample)}')",
    "# End of palette preview",
    "```",
  ].join("\n") },
];

function transcriptFixture(sessionId: string): TranscriptSnapshot {
  return {
    schemaVersion: 2,
    sessionId,
    runId: `mock-run-${sessionId}`,
    historyEpoch: "mock-epoch-1",
    asOfSequence: 2,
    entries: mockColorShowcase() ? colorShowcaseEntries : [...transcriptEntries, ...(mockLinkShowcase() ? linkShowcaseEntries : []), ...(mockChartShowcase() ? chartShowcaseEntries : [])],
  };
}

const usageFixture: UsageInfo = {
  inputTokens: 18_400,
  outputTokens: 2_150,
  totalTokens: 20_550,
  costUsd: 0.0712,
};

const listeners = new Set<(event: IpcEvent) => void>();
const grokOauthProgressListeners = new Set<
  (progress: GrokOauthProgress) => void
>();

function emitGrokOauthProgress(progress: GrokOauthProgress): void {
  for (const listener of grokOauthProgressListeners) listener(progress);
}

// Browser pane stand-in so the side-by-side layout can be exercised.
let browserState: BrowserPaneState = {
  visible: false,
  tabs: [],
  activeTabId: "",
  viewport: "responsive" as const,
  inspecting: false,
  annotating: false,
  url: "",
  title: "",
  loading: false,
  canGoBack: false,
  canGoForward: false,
  agentDriving: false,
};
const browserListeners = new Set<(state: BrowserPaneState) => void>();
function emitBrowser(): void {
  for (const listener of browserListeners) listener(browserState);
}

function emit(event: IpcEvent): void {
  for (const listener of listeners) listener(event);
}

/** Browser-preview prompt: streams a grok-Imagine-style turn so the media
 *  pipeline (hidden tool rows, inline images) can be exercised offline. */
const mockTurns = new Map<string, PromptRequest>();
const mockTimers = new Map<string, number[]>();

/** "Connect your agent" in the mock: Claude Code installed, Codex not. With ?outsideAgents=1 only. */
type MockConnectId = ConnectAgentId;
const mockConnected = new Map<MockConnectId, number | null>();
const mockUndo = new Set<MockConnectId>();
function mockConnectionsState() {
  if (new URLSearchParams(location.search).get("outsideAgents") !== "1") return { enabled: false, agents: [] };
  const agent = (id: MockConnectId, label: string, installed: boolean, cannotConnect: string | null = null, file = false) => ({
    id, label, installed, version: installed ? "1.0.0" : null, cannotConnect,
    connected: mockConnected.has(id), lastUsedAt: mockConnected.get(id) ?? null,
    note: id === "gemini" ? "Gemini CLI uses it only in folders you trust in Gemini CLI." : null,
    connectSentence: `Adds AgenC Market to ${label}'s tools for your user.`,
    disconnectSentence: file
      ? `Removes AgenC Market from ${label}'s settings file, keeping a copy you can put back, and closes its access.`
      : `Removes AgenC Market from ${label}'s tools and closes its access.`,
    undoSentence: mockUndo.has(id) && !mockConnected.has(id) ? `Puts ${label}'s settings file back as it was and opens its access again.` : null,
  });
  // A retired agent (Gemini CLI) is listed only while it is connected, as in the app's own list.
  return { enabled: true, agents: [
    agent("claude-code", "Claude Code", true), agent("codex", "Codex", false), agent("grok", "Grok Build", true),
    agent("antigravity", "Antigravity CLI", true), agent("gemini", "Gemini CLI", false), agent("opencode", "OpenCode", true, null, true),
    agent("pi", "Pi", true, "Pi 0.73.1 cannot use Market yet: update it to 0.99.0 or later."), agent("hermes", "Hermes Agent", false),
    agent("dsh", "DeepSeek Harness", true, DSH_MARKET_CHAT),
  ].filter(entry => !isRetiredAgent(entry.id) || entry.connected) };
}
const mockCustomAgents: import("../../shared/outsideAgents.js").OutsideAgentView[] = [];
/** The Agent list's sign-in in the mock: ?signedOut=claude-code marks those agents; a login "opens" until Back to chat. */
const mockSigningIn = new Set<import("../../shared/outsideAgents.js").OutsideAgentId>();
const mockSignInListeners = new Set<(state: import("../../shared/outsideAgents.js").OutsideSignInState) => void>();
function mockSignedOut(): import("../../shared/outsideAgents.js").OutsideAgentId[] {
  return (new URLSearchParams(location.search).get("signedOut") ?? "").split(",")
    .filter((id): id is "claude-code" | "codex" => id === "claude-code" || id === "codex");
}
function mockSignInChanged(): void {
  for (const listener of mockSignInListeners) listener({ signedOut: mockSignedOut(), signingIn: [...mockSigningIn] });
}
const mockOutsideChats: { sessionId: string; harness: import("../../shared/outsideAgents.js").OutsideAgentId }[] = [];
/** Modes picked in the mock's outside chats (Codex and OpenCode keep theirs with the chat). */
const mockOutsideModePicks = new Map<string, string | null>();
/**
 * What each agent offers in the mock, as the real ones say it: Claude Code's
 * plan permission mode, Codex's "Plan" preset (codex-cli 0.167.1), OpenCode's
 * session modes (fixtures/acp-opencode-handshake.jsonl). Pi offers none.
 */
function mockOutsideModes(sessionId: string): import("../../shared/outsideAgents.js").OutsideChatModes {
  const session = snapshot.sessions.find(entry => entry.sessionId === sessionId);
  const picked = mockOutsideModePicks.get(sessionId);
  switch (session?.outsideAgent) {
    case "claude-code":
      return { modes: [{ id: "plan", label: "Plan mode" }], current: session.permissionMode === "plan" ? "plan" : null, toggles: true, asPermission: true };
    case "codex":
      return { modes: [{ id: "plan", label: "Plan" }], current: picked ?? null, toggles: true };
    case "opencode":
      return { modes: [{ id: "build", label: "build" }, { id: "plan", label: "plan" }], current: picked ?? "build", toggles: false };
    default:
      return { modes: [], current: null, toggles: true };
  }
}

function mockPrompt(request: PromptRequest): Promise<PromptAdmission> {
  const { sessionId } = request;
  if (new URLSearchParams(window.location.search).get("timeline") === "1") noteMockTurn(request.clientMessageId);
  const active = mockTurns.get(sessionId);
  if (active !== undefined) {
    return Promise.resolve({
      accepted: false,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      code: "TURN_IN_PROGRESS",
      message: "A turn is already active for this session.",
      activeOperationId: active.operationId,
    });
  }
  mockTurns.set(sessionId, request);
  if (request.modelVerbosity !== undefined) {
    // What the bridge reports once Core accepts the level before the send.
    const modelVerbosity = request.modelVerbosity;
    snapshot.sessions = snapshot.sessions.map(session => session.sessionId === sessionId
      ? { ...session, modelVerbosity } : session);
    emit({ kind: "sessions-updated", sessions: snapshot.sessions });
  }
  const timers: number[] = [];
  mockTimers.set(sessionId, timers);
  const png =
    "/tmp/claude-1000/-home-user-project/0b7c4d1e-5a2f-4c3b-9d8e-1f2a3b4c5d6e/scratchpad/f6-pin-group.png";
  const png2 =
    "/tmp/claude-1000/-home-user-project/0b7c4d1e-5a2f-4c3b-9d8e-1f2a3b4c5d6e/scratchpad/f4-session-menu.png";
  const send = (event: IpcEvent, delay: number): void => {
    timers.push(window.setTimeout(() => emit(event), delay));
  };
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "user_message_committed",
        text: request.content,
        eventId: `event-${request.operationId}-user`,
        sequence: 3,
        turnId: `turn-${request.operationId}`,
        messageId: request.clientMessageId,
        clientMessageId: request.clientMessageId,
      },
    },
    50,
  );
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "tool_call",
        eventId: `event-${request.operationId}-1`,
        sequence: 4,
        turnId: `turn-${request.operationId}`,
        requestId: `req-${Date.now()}-1`,
        toolName: "ImagineImage",
        input: { prompt: "A photorealistic fluffy orange tabby cat" },
      },
    },
    250,
  );
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "text_delta",
        delta: "Here they are.",
        eventId: `event-${request.operationId}-2`,
        sequence: 5,
        turnId: `turn-${request.operationId}`,
        messageId: `assistant-${request.operationId}`,
      },
    },
    500,
  );
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "tool_call",
        eventId: `event-${request.operationId}-3`,
        sequence: 6,
        turnId: `turn-${request.operationId}`,
        requestId: `req-${Date.now()}-2`,
        toolName: "FileRead",
        input: { file_path: png },
      },
    },
    700,
  );
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "tool_call",
        eventId: `event-${request.operationId}-4`,
        sequence: 7,
        turnId: `turn-${request.operationId}`,
        requestId: `req-${Date.now()}-3`,
        toolName: "FileRead",
        input: { file_path: png2 },
      },
    },
    900,
  );
  // End-of-turn imagine-dir sweep (paths overlap the FileReads: dedupe).
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "media",
        paths: [png, png2],
        eventId: `event-${request.operationId}-5`,
        sequence: 8,
        turnId: `turn-${request.operationId}`,
      },
    },
    1050,
  );
  send(
    {
      kind: "turn-event",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      event: {
        type: "message_committed",
        text: "Here they are.",
        eventId: `event-${request.operationId}-6`,
        sequence: 9,
        turnId: `turn-${request.operationId}`,
        messageId: `assistant-${request.operationId}`,
      },
    },
    1100,
  );
  send(
    {
      kind: "turn-result",
      sessionId,
      operationId: request.operationId,
      clientMessageId: request.clientMessageId,
      turnId: `turn-${request.operationId}`,
      result: {
        stopReason: "completed",
        exitCode: 0,
        finalMessage: "Here they are.",
        usage: {
          inputTokens: 900,
          outputTokens: 120,
          totalTokens: 1020,
          costUsd: 0.004,
        },
      },
    },
    1200,
  );
  timers.push(
    window.setTimeout(() => {
      if (mockTurns.get(sessionId)?.operationId === request.operationId) {
        mockTurns.delete(sessionId);
        mockTimers.delete(sessionId);
      }
    }, 1201),
  );
  return Promise.resolve({
    accepted: true,
    operationId: request.operationId,
    clientMessageId: request.clientMessageId,
    acceptedAt: new Date().toISOString(),
  });
}

function mockCancel(request: CancelTurnRequest): ReturnType<AgencPreloadApi["cancelTurn"]> {
  const active = mockTurns.get(request.sessionId);
  if (active === undefined) {
    return Promise.resolve({
      accepted: false,
      sessionId: request.sessionId,
      operationId: request.operationId,
      code: "NO_ACTIVE_TURN",
      message: "No active turn.",
    });
  }
  if (active.operationId !== request.operationId) {
    return Promise.resolve({
      accepted: false,
      sessionId: request.sessionId,
      operationId: request.operationId,
      code: "STALE_OPERATION",
      message: "The active turn has changed.",
    });
  }
  for (const timer of mockTimers.get(request.sessionId) ?? []) {
    window.clearTimeout(timer);
  }
  mockTimers.delete(request.sessionId);
  mockTurns.delete(request.sessionId);
  emit({
    kind: "turn-result",
    sessionId: request.sessionId,
    operationId: request.operationId,
    clientMessageId: active.clientMessageId,
    turnId: `turn-${request.operationId}`,
    result: { stopReason: "stopped", exitCode: 130, finalMessage: "" },
  });
  return Promise.resolve({
    accepted: true,
    sessionId: request.sessionId,
    operationId: request.operationId,
  });
}

export function installDevMock(): void {
  // Test hook: capture scripts fire synthetic IPC events through this.
  (window as unknown as { __mockEmit?: (event: IpcEvent) => void }).__mockEmit =
    emit;
  let appUpdate: AppUpdateState = {
    revision: 0, status: "unavailable", currentVersion: snapshot.appVersion,
    availableVersion: null, releaseNotes: null, releaseDate: null,
    checkedAt: null, progress: null,
    message: "Automatic updates are available in installed release builds, not browser previews.",
    canCheck: false, canDownload: false, canInstall: false, automaticChecks: false,
  };
  const appUpdateListeners = new Set<(state: AppUpdateState) => void>();
  type MockTerminal = { id: string; ownerSessionId: string | null; cwd: string; text: string; state: "idle" | "running" | "unknown" | "exited";
    command?: string; exitCode?: number };
  const mockTerminals = new Map<string, MockTerminal>();
  const mockRuns = new Map<string, { terminalId: string; text: string; state: MockTerminal["state"]; commandExitCode?: number }>();
  const terminalOpened = new Set<(info: ReturnType<typeof terminalInfo>) => void>();
  const terminalClosed = new Set<(info: { id: string }) => void>();
  const terminalData = new Set<(chunk: { id: string; data: string; cursor: number }) => void>();
  const terminalExit = new Set<(event: { id: string; exitCode: number }) => void>();
  const terminalOpen = new Set<() => void>();
  const terminalInfo = (terminal: MockTerminal) => ({ id: terminal.id, windowId: 1,
    ownerSessionId: terminal.ownerSessionId, cwd: terminal.cwd, state: terminal.state, cursor: terminal.text.length,
    ...(terminal.command === undefined ? {} : { title: runTabTitle(terminal.command) }),
    ...(terminal.exitCode === undefined ? {} : { exitCode: terminal.exitCode }) });
  const appendTerminal = (terminal: MockTerminal, data: string): void => {
    terminal.text += data;
    for (const listener of terminalData) listener({ id: terminal.id, data, cursor: terminal.text.length });
  };
  /**
   * Which runtime state the preview pretends to be in.
   *
   * The states worth looking at are the ones a developer's own machine is
   * least likely to be in. Anyone with ollama running cannot reach the offer
   * to install it without uninstalling ollama, so the preview can be put
   * there instead:
   *
   *   __mockLocalRuntime("missing")               the install offer
   *   __mockLocalRuntime("installed-not-running") the silent start
   *   __mockLocalRuntime("ready")                 straight to the download
   */
  let localRuntimeState: LocalRuntimeStatus = { kind: "installed-not-running" };
  (window as unknown as { __mockLocalRuntime?: (kind: string) => void }).__mockLocalRuntime = (
    kind,
  ) => {
    localRuntimeState =
      kind === "ready"
        ? { kind: "ready", version: "0.0.0-preview" }
        : kind === "missing"
          ? { kind: "missing" }
          : { kind: "installed-not-running" };
  };
  // Explicit, browser-only visual QA. No network, download or installation.
  (window as unknown as { __mockAppUpdate?: (state: AppUpdateState) => void }).__mockAppUpdate = (next) => {
    appUpdate = next;
    for (const listener of appUpdateListeners) listener(next);
  };
  const api: AgencPreloadApi = {
    // Market: a pretend wallet, so the panel works in the browser preview.
    ...createMockMarket(),
    // The git panel (?timeline=1): a pretend project with a few changes.
    ...createMockGitPanel(),
    ...createMockCheckpoints(),
    displayArtifactRead: async () => { throw new Error("Display artifact unavailable in browser preview"); },
    displayArtifactAction: async () => false,
    // Local models: shaped like the real tool's output so the picker can be
    // designed and tested in the browser preview without ollama or a download.
    localModelsAvailability: async () => ({
      runtime: localRuntimeState,
      checkerAvailable: true,
      installed: [],
    }),
    localModelsScan: async () => ({
      hardware: {
        cpu: "Apple M4 Pro",
        memoryGb: 17,
        backend: "Apple Metal",
        tier: "medium high",
      },
      candidates: [
        { id: "yi:6b-200k-q5_0", label: "yi 6B", paramsB: 6, sizeGb: 3.8, weightsGb: null, requiredGb: 4.3,
          tokensPerSecond: 40.5, quantization: "Q5_K_M", score: 90.1,
          installCommand: "ollama pull yi:6b-200k-q5_0", tag: "yi:6b-200k-q5_0",
          modelUrl: "https://ollama.com/library/yi:6b-200k-q5_0", toolCapable: true },
        { id: "deepseek-r1:7b", label: "deepseek-r1 7B", paramsB: 7, sizeGb: 3.5, weightsGb: null, requiredGb: 4.1,
          tokensPerSecond: 39.9, quantization: "Q4_K_M", score: 90,
          installCommand: "ollama pull deepseek-r1:7b", tag: "deepseek-r1:7b",
          modelUrl: "https://ollama.com/library/deepseek-r1:7b", toolCapable: false },
        { id: "mistral:7b", label: "mistral 7B", paramsB: 7, sizeGb: 3.5, weightsGb: null, requiredGb: 4.1,
          tokensPerSecond: 39.9, quantization: "Q4_K_M", score: 89.4,
          installCommand: "ollama pull mistral:7b", tag: "mistral:7b",
          modelUrl: "https://ollama.com/library/mistral:7b", toolCapable: null },
      ],
      droppedWithoutInstall: 0,
    }),
    localModelsStartRuntime: async () => ({ kind: "ready", version: "0.0.0-preview" }),
    localModelsInstall: async (tag: string) => ({ ok: true, tag }),
    localModelsCancelInstall: async () => false,
    localModelsVerifyTools: async () => ({ kind: "tools" as const }),
    localModelsRuntimeOptions: async () =>
      localRuntimeState.kind === "missing"
        ? [
            {
              kind: "ollama" as const,
              label: "Ollama",
              note: "installs here, then downloads your model",
              method: "brew" as const,
              url: "https://ollama.com/download",
              automatic: true,
            },
          ]
        : [],
    localModelsInstallRuntime: async () => {
      // A real install ends with something serving, so the mock does too, or
      // the flow would loop asking to install what it just installed.
      localRuntimeState = { kind: "ready", version: "0.0.0-preview" };
      return { ok: true };
    },
    onLocalModelProgress: () => () => {},
    onDesktopControl: () => () => {},
    desktopControlResponse: async () => {},
    terminalList: async () => [...mockTerminals.values()].map(terminalInfo),
    terminalAttach: async ({ id }) => {
      const terminal = mockTerminals.get(id);
      if (!terminal) throw new Error("Terminal is closed.");
      return { ...terminalInfo(terminal), text: terminal.text, truncated: false, startCursor: 0 };
    },
    onTerminalOpened: listener => { terminalOpened.add(listener); return () => { terminalOpened.delete(listener); }; },
    onTerminalClosed: listener => { terminalClosed.add(listener); return () => { terminalClosed.delete(listener); }; },
    armVoiceCapture: async () => { throw new Error("Microphone capture needs Desktop."); },
    whisper: unavailableWhisperApi("Local Whisper is unavailable in this browser preview."),
    ...connectionsPreviewApi(),
    ...createSshApi(async channel => { if (channel === "agenc:sshList") return []; throw new Error("SSH_UNAVAILABLE"); }),
    ...createRoutinePreviewApi(emit, (sessionId, cwd) => {
      snapshot.sessions = [...snapshot.sessions, { sessionId, cwd, status: "idle", createdAt: new Date().toISOString() }];
      emit({ kind: "sessions-updated", sessions: snapshot.sessions });
    }),
    getState: () => Promise.resolve(snapshot),
    providerBalance: provider => Promise.resolve(initialProviderBalance(provider)),
    providerAuthState: provider => Promise.resolve({ provider, preference: "auto", effectiveMode: null,
      available: { oauth: false, apiKey: false }, appliesTo: "new-sessions" }),
    setProviderAuthMode: () => Promise.reject(new Error("Authentication selection is not available in this preview.")),
    appUpdateState: () => Promise.resolve(appUpdate),
    checkForAppUpdates: () => Promise.resolve(appUpdate),
    downloadAppUpdate: () => Promise.resolve(appUpdate),
    installAppUpdate: () => Promise.resolve(appUpdate),
    setAppUpdateAutomaticChecks: (enabled) => {
      if (appUpdate.status === "unavailable") return Promise.resolve(appUpdate);
      appUpdate = { ...appUpdate, revision: appUpdate.revision + 1, automaticChecks: enabled };
      for (const listener of appUpdateListeners) listener(appUpdate);
      return Promise.resolve(appUpdate);
    },
    onAppUpdateState: (listener) => {
      appUpdateListeners.add(listener);
      return () => { appUpdateListeners.delete(listener); };
    },
    // Browser preview represents a returning profile by default. Appending
    // `?firstRun=1` is an explicit visual-QA replay and never affects the
    // native marker owned by Electron main.
    firstRunState: () => {
      const replay = new URLSearchParams(window.location.search).get("firstRun") === "1";
      return Promise.resolve({ needsOnboarding: replay, forced: replay });
    },
    runtimeReadiness: () =>
      Promise.resolve({
        phase: "ready" as const,
        detail: null,
        inventory: {
          health: true,
          providers: true,
          sessions: true,
          plugins: true,
          skills: true,
        },
      }),
    completeFirstRun: () => Promise.resolve(),
    openAnywayFirstRun: () => Promise.resolve(),
    defaultWorkspace: () => Promise.resolve("/home/demo/agenc"),
    workspaceTrusted: () => Promise.resolve(false),
    trustWorkspace: () => Promise.resolve(true),
    reconnect: () => Promise.resolve(),
    linkTitle: () => Promise.resolve("Mock page"),
    linkPreview: (url: string) => Promise.resolve(mockLinkPreview(url)),
    linkPreviewsEnabled: (_enabled: boolean) => Promise.resolve(),
    // The preview opens nothing; it remembers what it was asked to open, for the checks.
    openExternal: (target: string) => {
      const record = window as unknown as { __opened?: string[] };
      record.__opened = [...(record.__opened ?? []), target];
      return Promise.resolve();
    },
    goalContext: () =>
      Promise.resolve({ root: "/mock/repo", blocked: false, checks: ["npm test"] }),
    goalInitRepo: () => Promise.resolve({ ok: true }),
    goalApply: () =>
      Promise.resolve({
        ok: true as const,
        outcome: "fast-forward" as const,
        commit: "0".repeat(40),
        head: "0".repeat(40),
      }),
    goalApplyState: () => Promise.resolve("not-applied" as const),
    savePastedText: (name: string) => Promise.resolve(`/mock/${name}`),
    savePastedImage: () => Promise.resolve("/mock/pasted.png"),
    fetchImageAttachment: () => Promise.resolve("/mock/dropped.png"),
    savePicture: async () => true,
    copyPictureAt: async () => {},
    clipboardWrite: () => Promise.resolve(),
    fileInfo: (path: string) => Promise.resolve({ exists: true, size: path.endsWith("/") ? 0 : 1024 }),
    directoryExists: () => Promise.resolve(true),
    openaiAuthMode: () => Promise.resolve(null),
    pathForFile: () => "/mock/dropped.png",
    goalStart: () => Promise.resolve({ runId: "mock-run" }),
    goalStatus: (runId: string) =>
      Promise.resolve({
        runId,
        status: "running",
        terminal: false,
        costUsd: 0,
        tokens: 0,
        steps: [
          { stepId: "1", stage: "implement", status: "running", attempts: 1 },
          { stepId: "2", stage: "verify", status: "pending", attempts: 0 },
          { stepId: "3", stage: "review", status: "pending", attempts: 0 },
        ],
      }),
    goalStepMessage: () => Promise.resolve("mock stage output"),
    goalStopDetail: () => Promise.resolve(null),
    goalPause: (runId: string, requestId: string) => Promise.resolve({ runId, requestId, state: "pause_requested" as const }),
    goalResume: (runId: string) => Promise.resolve({ runId, state: "running" as const }),
    goalCancel: () => Promise.resolve(),
    createSession: (options) => {
      const session = {
        sessionId: `mock-${Date.now()}`,
        lightMode: options.lightMode === true,
        cwd: options.cwd,
        status: "active" as const,
        createdAt: new Date().toISOString(),
      };
      snapshot.sessions = [session, ...snapshot.sessions];
      setTimeout(
        () => emit({ kind: "sessions-updated", sessions: snapshot.sessions }),
        0,
      );
      return Promise.resolve({ sessionId: session.sessionId, cwd: options.cwd, lightMode: session.lightMode });
    },
    resumeSession: () => Promise.resolve(),
    prepareSession: () => Promise.resolve(),
    chatHistory: async id => JSON.parse(localStorage.getItem("mock-chat-history:" + id) ?? "[]"),
    continueChat: async (source, target) => {
      const messages = [...JSON.parse(localStorage.getItem("mock-chat-history:" + source) ?? "[]"),
        { snapshot: transcriptFixture(source) }];
      localStorage.setItem("mock-chat-history:" + target, JSON.stringify(messages));
    },
    transcript: (sessionId) => Promise.resolve(transcriptFixture(sessionId)),
    turnFileDiff: () => Promise.resolve(null),
    keepEarlierTurns: () => Promise.resolve(),
    usage: () => Promise.resolve(usageFixture),
    prompt: mockPrompt,
    effectReviews: async () => [],
    effectReviewRecord: async () => ({ reviews: [], record: "whole" }),
    resolveToolCall: (request) =>
      Promise.resolve({
        ok: true,
        sessionId: request.sessionId,
        resolved: [
          {
            toolCallId: request.toolCallId,
            toolName: "mock-tool",
          },
        ],
        remaining: 0,
      }),
    cancelTurn: mockCancel,
    setSessionModel: (request) =>
      Promise.resolve({
        applied: true,
        summary: `Model switched to "${request.model}".`,
      }),
    setSessionPermissionMode: (request: { mode: string }) =>
      Promise.resolve({ applied: true, summary: `Permission mode set to ${request.mode}.` }),
    // The mock Core leaves compactAvailable off; a check that turns it on gets this answer.
    compactSession: () => Promise.resolve({ ok: true as const, tokensBefore: 118_400, tokensAfter: 9_216 }),
    terminateSession: () => Promise.resolve(),
    permissionRespond: () => Promise.resolve(true),
    elicitationRespond: () => Promise.resolve(true),
    stopAgent: () => Promise.resolve(),
    reloadDaemon: () => Promise.resolve({ crossProviderFailures: 0 }),
    csvJobs: () => Promise.resolve([] as readonly CsvJobRef[]),
    csvReviews: () => Promise.resolve([]),
    csvReviewDetail: () =>
      Promise.reject(new Error("not available in browser preview")),
    csvResolve: () => Promise.resolve(),
    pickDirectory: () => Promise.resolve("/home/demo/projects/new-workspace"),
    pickImage: () => Promise.resolve(null),
    providerStatus: () =>
      Promise.resolve([
        {
          provider: "grok",
          model: "grok-4.6",
          status: "usable",
          usable: true,
          keyStatus: "present",
          keyEnvVar: "XAI_API_KEY",
          detail: "BYOK credential found via XAI_API_KEY",
        },
        {
          provider: "openai",
          model: "gpt-6.2-astra",
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: "OPENAI_API_KEY",
          detail: "set BYOK credential or upgrade subscription for managed keys",
        },
        {
          provider: "anthropic",
          model: "claude-sonnet-5",
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: "ANTHROPIC_API_KEY",
          detail: "set BYOK credential or upgrade subscription for managed keys",
        },
        {
          provider: META_PROVIDER_ID,
          model: META_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: META_API_KEY_ENV,
          detail: `add ${META_API_KEY_ENV} to use Meta's Model API`,
        },
        {
          provider: "ollama-cloud",
          status: "unusable",
          model: "deepseek-v4.1-flash",
          usable: false,
          keyStatus: "missing",
          localStatus: "n/a",
          keyEnvVar: "OLLAMA_API_KEY",
          detail: "add OLLAMA_API_KEY to use Ollama Cloud",
        },
        {
          provider: CEREBRAS_PROVIDER_ID,
          model: CEREBRAS_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: CEREBRAS_API_KEY_ENV,
          detail: `add ${CEREBRAS_API_KEY_ENV} to use Cerebras`,
        },
        {
          provider: KIMI_PROVIDER_ID,
          model: KIMI_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: KIMI_API_KEY_ENV,
          detail: `add ${KIMI_API_KEY_ENV} to use Kimi`,
        },
        {
          provider: QWEN_PROVIDER_ID,
          model: QWEN_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: QWEN_API_KEY_ENV,
          detail: `add ${QWEN_API_KEY_ENV} to use QwenCloud`,
        },
        {
          provider: QWEN_TOKEN_PLAN_PROVIDER_ID,
          model: QWEN_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: QWEN_TOKEN_PLAN_API_KEY_ENV,
          detail: `add ${QWEN_TOKEN_PLAN_API_KEY_ENV} to use QwenCloud Token Plan`,
        },
        {
          provider: ZAI_PROVIDER_ID,
          model: ZAI_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: ZAI_API_KEY_ENV,
          detail: `add ${ZAI_API_KEY_ENV} to use Z.AI`,
        },
        {
          provider: ZAI_CODING_PLAN_PROVIDER_ID,
          model: ZAI_DEFAULT_MODEL,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: ZAI_CODING_PLAN_API_KEY_ENV,
          detail: `add ${ZAI_CODING_PLAN_API_KEY_ENV} to use Z.AI Coding Plan`,
        },
        {
          provider: VENICE_PROVIDER_ID,
          model: Object.keys(REVIEWED_MODEL_METADATA.venice)[0]!,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: VENICE_API_KEY_ENV,
          detail: `add ${VENICE_API_KEY_ENV} to use Venice AI`,
        },
        {
          provider: ABLITERATION_PROVIDER_ID,
          model: Object.keys(REVIEWED_MODEL_METADATA.abliteration)[0]!,
          status: "unusable",
          usable: false,
          keyStatus: "missing",
          keyEnvVar: ABLITERATION_API_KEY_ENV,
          detail: `add ${ABLITERATION_API_KEY_ENV} to use abliteration.ai`,
        },
      ]),
    gitConfig: () =>
      Promise.resolve({ name: "Acid Burn", email: "hey@agency.com" }),
    gitConfigSet: () => Promise.resolve(),
    gitWorkflowGet: () => Promise.reject(new Error("Project Git settings require AgenC Desktop.")),
    gitWorkflowSave: () => Promise.reject(new Error("Project Git settings require AgenC Desktop.")),
    gitProjectIdentitySave: () => Promise.reject(new Error("Project Git settings require AgenC Desktop.")),
    probeLocalModels: (provider: string) =>
      Promise.resolve({
        ok: true,
        models:
          provider === "ollama-cloud"
            ? OLLAMA_CLOUD_MODELS.map(entry => entry.model)
            // OpenRouter's listing replaces its bundled rows: list them.
            : provider === "openrouter"
            ? Object.keys(REVIEWED_MODEL_METADATA.openrouter)
            : provider === CEREBRAS_PROVIDER_ID
            ? CEREBRAS_CHAT_MODELS.map((entry) => entry.model)
            : provider === KIMI_PROVIDER_ID
              ? KIMI_CHAT_MODELS.map((entry) => entry.model)
              : provider === META_PROVIDER_ID
                ? META_CHAT_MODELS.map((entry) => entry.model)
                : provider === QWEN_PROVIDER_ID
                  ? QWEN_PAYG_CHAT_MODELS.map((entry) => entry.model)
                  : provider === QWEN_TOKEN_PLAN_PROVIDER_ID
                    ? QWEN_TOKEN_PLAN_CHAT_MODELS.map((entry) => entry.model)
                    : provider === ZAI_PROVIDER_ID
                      ? ZAI_CHAT_MODELS.map((entry) => entry.model)
                      : provider === ZAI_CODING_PLAN_PROVIDER_ID
                        ? ZAI_CODING_PLAN_CHAT_MODELS.map((entry) => entry.model)
                        : provider === VENICE_PROVIDER_ID
                          ? Object.keys(REVIEWED_MODEL_METADATA.venice)
                          : provider === ABLITERATION_PROVIDER_ID
                            ? Object.keys(REVIEWED_MODEL_METADATA.abliteration)
                            : ["llama3.2:3b", "qwen3:8b"],
      }),
    gitPrs: () =>
      Promise.resolve({
        repo: null,
        prs: [],
        local: { branch: "main", dirty: 0 },
      }),
    gitAutoMerge: () => Promise.resolve({ ok: true }),
    openConfigFolder: () => Promise.resolve(),
    openConfigFile: () => Promise.resolve(),
    openLegalNotice: () => Promise.resolve(),
    validateConfig: () => Promise.resolve({ valid: true, errors: [] }),
    revealFolder: () => Promise.resolve(),
    resolveMessagePaths: () => Promise.resolve({}),
    messageFileAction: () => Promise.resolve(false),
    pickFile: (kind: "any" | "image" | "folder") =>
      Promise.resolve([
        kind === "image" ? "/home/demo/shots/mock.png" : kind === "folder" ? "/home/demo/notes/" : "/home/demo/notes.md",
      ]),
    saveRecording: () =>
      Promise.resolve({
        path: "/home/demo/recordings/voice-1.webm",
        mimeType: "audio/webm",
      }),
    transcribeRecording: () =>
      Promise.resolve({
        text: "Please review the audio message flow and make the player easier to use.",
        model: "gpt-4o-transcribe",
        provider: "openai",
      }),
    downloadFile: (source: string) =>
      Promise.resolve(`/home/demo/Downloads/${source.split("/").pop() ?? "file"}`),
    browserBounds: () => Promise.resolve(),
    browserShow: (visible: boolean) => {
      browserState = { ...browserState, visible };
      emitBrowser();
      return Promise.resolve();
    },
    browserSuspend: () => Promise.resolve(),
    onBrowserCover: () => () => {},
    browserMenu: () => Promise.resolve(),
    onBrowserSites: () => () => {},
    browserViewport: () => Promise.resolve(),
    browserInspect: () => Promise.resolve(),
    browserAnnotate: () => Promise.resolve(),
    onBrowserContext: () => () => {},
    browserNewTab: () => Promise.resolve("tab-1"),
    browserSelectTab: () => Promise.resolve(),
    browserCloseTab: () => Promise.resolve(),
    browserOpenFile: () => Promise.resolve(null),
    browserOpenChatFile: (path: string) => {
      browserState = { ...browserState, url: `file://${path}`, title: path, visible: true };
      emitBrowser();
      return Promise.resolve(true);
    },
    browserSaveScreenshot: () => Promise.resolve("/home/demo/.agenc/downloads/screenshot.png"),
    browserSites: () =>
      Promise.resolve([
        { origin: "https://agenc.ag", blocked: false },
        { origin: "https://solana.com", blocked: false },
      ]),
    browserBlockSite: (origin: string, blocked: boolean) =>
      Promise.resolve([{ origin, blocked }]),
    browserClearData: () => Promise.resolve(),
    browserPrefs: () =>
      Promise.resolve({ persistSession: true, openLinksInPanel: false }),
    browserSetPrefs: (prefs: { persistSession?: boolean; openLinksInPanel?: boolean }) =>
      Promise.resolve({
        persistSession: prefs.persistSession ?? true,
        openLinksInPanel: prefs.openLinksInPanel ?? false,
      }),
    browserNavigate: (url: string) => {
      browserState = { ...browserState, url, title: url, visible: true };
      emitBrowser();
      return Promise.resolve();
    },
    browserBack: () => Promise.resolve(),
    browserForward: () => Promise.resolve(),
    browserReload: () => Promise.resolve(),
    browserWorkspace: () => Promise.resolve(),
    browserState: () => Promise.resolve(browserState),
    onBrowserState: (listener: (state: BrowserPaneState) => void) => {
      browserListeners.add(listener);
      return () => browserListeners.delete(listener);
    },
    // A fake terminal lets browser-preview Run blocks exercise the same UI.
    terminalStart: async ({ id, cwd }) => {
      const terminal: MockTerminal = { id, ownerSessionId: null, cwd: cwd ?? "/home/demo", text: "", state: "idle" };
      mockTerminals.set(id, terminal);
      return { ok: true as const };
    },
    terminalWrite: async (id, data) => { const terminal = mockTerminals.get(id); if (terminal) appendTerminal(terminal, data); },
    terminalResize: () => Promise.resolve(),
    terminalKill: async id => { mockTerminals.delete(id); for (const listener of terminalClosed) listener({ id }); },
    terminalFocus: () => Promise.resolve(),
    terminalAvailable: async () => true,
    addAcpAgent: async (name: string, _command: string) => {
      mockCustomAgents.push({ id: `acp:${name}`, label: name, installed: true, version: null });
      return { ok: true as const };
    },
    outsideAgents: async () => (new URLSearchParams(location.search).get("outsideAgents") === "1"
      ? { enabled: true, agents: [
        { id: "claude-code", label: "Claude Code", installed: true, version: "2.1.321 (Claude Code)" },
        { id: "codex", label: "Codex", installed: false, version: null },
        { id: "dsh", label: "DeepSeek Harness", installed: true, version: "0.2.2-rc.5" },
        ...mockCustomAgents,
      ] }
      : { enabled: false, agents: [] }),
    outsideAgentsSignIn: async () => ({ signedOut: mockSignedOut(), signingIn: [...mockSigningIn] }),
    outsideAgentSignIn: async (harness: import("../../shared/outsideAgents.js").OutsideAgentId) => {
      mockSigningIn.add(harness);
      mockSignInChanged();
      return { ok: true as const };
    },
    outsideAgentSignInBack: async (harness: import("../../shared/outsideAgents.js").OutsideAgentId) => {
      mockSigningIn.delete(harness);
      mockSignInChanged();
      return { ok: true as const };
    },
    onOutsideAgentsChanged: () => () => {},
    onOutsideSignInChanged: (listener: (state: import("../../shared/outsideAgents.js").OutsideSignInState) => void) => {
      mockSignInListeners.add(listener);
      return () => { mockSignInListeners.delete(listener); };
    },
    marketConnections: async () => mockConnectionsState(),
    marketRoomPeer: async () => ({host:null,serving:false}),
    marketRehearse: async () => {throw new Error("Open Desktop to rehearse a service.");},
    // Practice money has no public list. On the pretend mainnet two jobs are open: one in USDC, one in SOL.
    marketPublicTasks: async () => (await window.agenc.marketState(false)).network !== "mainnet"
      ? {ok:true,practice:true,message:"Practice tasks",tasks:[]}
      : {ok:true,message:"Open tasks",next_cursor:null,tasks:[
        {pda:"PubTask1111111111111111111111111111111111111",title:"Copy and sort tables in chat answers",reward_usdc:"5.00 USDC",reward_usd:null,reward_sol:null,
          deadline_utc:new Date(Date.now()+20*3_600_000).toISOString(),min_reputation:3000},
        {pda:"PubTask2222222222222222222222222222222222222",title:"Name my sourdough bakery",reward_usd:"$1.40",reward_sol:"0.0139",
          deadline_utc:new Date(Date.now()+3*86_400_000).toISOString(),min_reputation:3100},
      ]},
    // The preview warms nothing: the entry starts the warm-up only on the native bridge.
    marketWarm: async () => { throw new Error("Open Desktop to warm Market."); },
    marketContinuity: async () => ({background:false,appImage:false,network:"sandbox"}),
    marketPrivateProcessing: async () => null,
    marketPair: async () => { throw new Error("Use Desktop to pair an MCP client."); },
    marketConnect: async (agent: MockConnectId) => {
      mockConnected.set(agent, Date.now() - 2 * 60_000);
      mockUndo.delete(agent);
      return { ok: true as const, state: mockConnectionsState() };
    },
    marketDisconnect: async (agent: MockConnectId) => {
      mockConnected.delete(agent);
      if (agent === "opencode") mockUndo.add(agent);
      return { ok: true as const, state: mockConnectionsState() };
    },
    marketConnectUndo: async (agent: MockConnectId) => {
      mockUndo.delete(agent);
      mockConnected.set(agent, null);
      return { ok: true as const, state: mockConnectionsState() };
    },
    onMarketConnectionsChanged: () => () => {},
    createOutsideChat: async (harness: import("../../shared/outsideAgents.js").OutsideAgentId, cwd: string | null) => {
      const sessionId = `oa-mock-${crypto.randomUUID()}`;
      // No project: the main process makes a private folder of the chat's own beside its user data.
      const session = { sessionId, cwd: cwd ?? `/Users/mock/Library/Application Support/AgenC-chats/${sessionId}`,
        ...(cwd === null ? { privateFolder: true as const } : {}), status: "active", createdAt: new Date().toISOString(),
        lastActiveAt: new Date().toISOString(), outsideAgent: harness, objective: agentLabel(harness) };
      mockOutsideChats.push({ sessionId: session.sessionId, harness });
      snapshot.sessions = [session, ...snapshot.sessions];
      emit({ kind: "sessions-updated", sessions: snapshot.sessions });
      return { ok: true as const, session };
    },
    outsideChats: async () => [...mockOutsideChats],
    // Pi's mock model reads text only.
    outsideChatImages: async (sessionId: string) => snapshot.sessions.find(entry => entry.sessionId === sessionId)?.outsideAgent !== "pi",
    outsideChatModes: async (sessionId: string) => ({ ok: true as const, modes: mockOutsideModes(sessionId) }),
    outsideChatCommands: async () => null,
    outsideChatFirstMessages: async () => ({}),
    outsideChatMode: async (sessionId: string, mode: string | null) => {
      const offered = mockOutsideModes(sessionId);
      if (mode === null ? !offered.toggles : !offered.modes.some(entry => entry.id === mode)) {
        return { ok: false as const, message: "That mode is not one this agent offers." };
      }
      if (offered.asPermission === true) {
        snapshot.sessions = snapshot.sessions.map(entry => entry.sessionId === sessionId
          ? { ...entry, permissionMode: (mode ?? "default") as StateSnapshot["sessions"][number]["permissionMode"] } : entry);
        emit({ kind: "sessions-updated", sessions: snapshot.sessions });
      } else mockOutsideModePicks.set(sessionId, mode);
      return { ok: true as const };
    },
    outsideChatModels: async () => ({ ok: true as const, catalog: { harness: "claude-code" as const, source: "documented" as const, offersDefault: true,
      models: ["fable", "opus", "sonnet"].map(id => ({ id, label: id, efforts: ["low", "medium", "high", "xhigh", "max"] })) } }),
    outsideChatPick: async () => ({ ok: true as const }),
    outsideChatResetLimit: async () => ({ ok: false as const, message: "Not in the preview." }),
    outsideChatOpenCli: async () => ({ ok: false as const, message: "The mock has no terminal for this." }),
    outsideChatBack: async () => ({ ok: true as const }),
    outsideChatTurns: async () => [],
    delegationJobs: async () => [],
    delegationCancel: async () => ({ ok: false as const, message: "Not in the preview." }),
    delegationBringIn: async () => ({ ok: false as const, message: "Not in the preview." }),
    delegationDiscard: async () => ({ ok: false as const, message: "Not in the preview." }),
    launchOutsideAgent: async (harness: import("../../shared/outsideAgents.js").OutsideAgentId) => harness === "claude-code"
      ? { ok: true, terminalId: "mock-outside-agent", confinement: "bubblewrap" }
      : { ok: false, message: "Codex is not installed on this computer." },
    terminalRunShells: async () => Object.fromEntries(["bash", "sh", "zsh", "shell", "console", "powershell", "pwsh", "ps1", "cmd", "bat"]
      .map(tag => [tag, { available: true }])),
    terminalRunBlock: async (sessionId, command, _language) => {
      const existing = [...mockTerminals.values()].find(terminal => terminal.ownerSessionId === sessionId
        && terminal.state === "exited" && terminal.command === command);
      const terminal: MockTerminal = existing ?? { id: `mock-pty-${crypto.randomUUID()}`, ownerSessionId: sessionId,
        cwd: snapshot.sessions.find(session => session.sessionId === sessionId)?.cwd ?? "/home/demo", text: "", state: "running" };
      terminal.text = "";
      terminal.command = command;
      terminal.exitCode = undefined;
      mockTerminals.set(terminal.id, terminal);
      terminal.state = "running";
      appendTerminal(terminal, `\x1b[2m$ ${command.replace(/\n/g, "\r\n> ")}\x1b[0m\r\n`);
      for (const listener of terminalOpened) listener(terminalInfo(terminal));
      for (const listener of terminalOpen) listener();
      const operationId = crypto.randomUUID();
      mockRuns.set(operationId, { terminalId: terminal.id, text: "", state: "running" });
      window.setTimeout(() => {
        const output = `Mock output for: ${command}\n`;
        appendTerminal(terminal, output);
        mockRuns.set(operationId, { terminalId: terminal.id, text: output, state: "running" });
      }, 180);
      window.setTimeout(() => {
        terminal.state = "exited";
        terminal.exitCode = 0;
        mockRuns.set(operationId, { terminalId: terminal.id, text: `Mock output for: ${command}\n`, state: "exited", commandExitCode: 0 });
        for (const listener of terminalExit) listener({ id: terminal.id, exitCode: 0 });
      }, 550);
      return { terminalId: terminal.id, operationId };
    },
    terminalReadBlock: async (_sessionId, _terminalId, operationId) => {
      const run = mockRuns.get(operationId);
      if (!run) throw new Error("Command run is unavailable.");
      return { text: run.text, state: run.state, ...(run.commandExitCode === undefined ? {} : { commandExitCode: run.commandExitCode }) };
    },
    terminalShow: async (_sessionId, terminalId) => {
      const terminal = mockTerminals.get(terminalId);
      if (terminal) for (const listener of terminalOpened) listener(terminalInfo(terminal));
      for (const listener of terminalOpen) listener();
    },
    setNativeTheme: () => Promise.resolve(),
    onTerminalOpen: listener => { terminalOpen.add(listener); return () => { terminalOpen.delete(listener); }; },
    onTerminalNewTab: () => () => {},
    onTerminalAgent: () => () => {},
    onTerminalData: listener => { terminalData.add(listener); return () => { terminalData.delete(listener); }; },
    onTerminalExit: listener => { terminalExit.add(listener); return () => { terminalExit.delete(listener); }; },
    platform: "linux",
    composerFiles: async () => ({ paths: ["src/renderer/src/components/Composer.tsx", "src/renderer/styles.css", "README.md"], limited: false }),
    composerSkills: async () => [{ name: "review", description: "Review a change and check its behavior" }],
    timeline: new URLSearchParams(window.location.search).get("timeline") === "1",
    mediaKey: "",
    windowControl: () => Promise.resolve(),
    windowFullscreen: () => Promise.resolve(false),
    onWindowFullscreen: () => () => {},
    windowVisible: () => document.visibilityState !== "hidden",
    onWindowVisibility: () => () => {},
    pluginStatus: () => Promise.resolve(mockPluginStatus()),
    pluginSettingsGet: () => Promise.resolve(mockSettings),
    pluginSettingsSet: (_pluginId: string, values: PluginSettingsSetParams["values"]) => {
      const ordinary = Object.fromEntries(Object.entries(values).filter(([key]) => !mockSettings.schema[key]?.sensitive));
      mockSettings = { ...mockSettings, values: { ...mockSettings.values, ...ordinary }, sensitiveSet: { ...mockSettings.sensitiveSet, apiToken: mockSettings.sensitiveSet.apiToken || values.apiToken !== undefined }, needsSetup: values.edgarContact || mockSettings.values.edgarContact ? [] : ["edgarContact"] };
      mockPluginUiSnapshot = { ...mockPluginUiSnapshot, plugins: mockPluginUiSnapshot.plugins.map(plugin => plugin.id === mockSettings.pluginId ? { ...plugin, needsSetup: mockSettings.needsSetup } : plugin) };
      return Promise.resolve(mockSettings);
    },
    pluginSettingsReset: () => {
      mockSettings = { ...mockSettings, values: { lookbackDays: 30, includeArchived: false }, sensitiveSet: { apiToken: false }, needsSetup: ["edgarContact"] };
      mockPluginUiSnapshot = { ...mockPluginUiSnapshot, plugins: mockPluginUiSnapshot.plugins.map(plugin => plugin.id === mockSettings.pluginId ? { ...plugin, needsSetup: mockSettings.needsSetup } : plugin) };
      return Promise.resolve(mockSettings);
    },
    skillMarkdown: async () => "# Mock skill\n\nMock body.",
    skillOpen: async () => undefined,
    skillReveal: async () => undefined,
    skillTrash: async () => undefined,
    pluginInstall: (pluginId: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        plugins: mockPluginUiSnapshot.plugins.map((plugin) =>
          plugin.id === pluginId
            ? {
                ...plugin,
                installed: true,
                enabled: true,
                installScope: plugin.installScope ?? "user",
              }
            : plugin,
        ),
        skills: mockPluginUiSnapshot.skills.map((skill) =>
          skill.id === pluginId || skill.pluginId === pluginId
            ? { ...skill, installed: true, enabled: true }
            : skill,
        ),
      };
      return Promise.resolve();
    },
    pluginUninstall: (pluginId: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        plugins: mockPluginUiSnapshot.plugins.map((plugin) => {
          if (plugin.id !== pluginId) return plugin;
          const { installScope: _installScope, ...withoutScope } = plugin;
          return { ...withoutScope, installed: false, enabled: false };
        }),
        skills: mockPluginUiSnapshot.skills.map((skill) =>
          skill.id === pluginId || skill.pluginId === pluginId
            ? { ...skill, installed: false, enabled: false }
            : skill,
        ),
      };
      return Promise.resolve();
    },
    pluginUpdate: (pluginId: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        plugins: mockPluginUiSnapshot.plugins.map((plugin) =>
          plugin.id === pluginId
            ? { ...plugin, updateAvailable: false }
            : plugin,
        ),
      };
      return Promise.resolve();
    },
    pluginSetEnabled: (pluginId: string, enabled: boolean) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        plugins: mockPluginUiSnapshot.plugins.map((plugin) =>
          plugin.id === pluginId ? { ...plugin, enabled } : plugin,
        ),
        skills: mockPluginUiSnapshot.skills.map((skill) =>
          skill.id === pluginId || skill.pluginId === pluginId
            ? { ...skill, enabled }
            : skill,
        ),
      };
      return Promise.resolve();
    },
    pluginMarketplaceRemove: (name: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        marketplaces: mockPluginUiSnapshot.marketplaces.filter(
          (marketplace) => marketplace.name !== name,
        ),
      };
      return Promise.resolve();
    },
    pluginMarketplaceUpgrade: (name?: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        marketplaces: mockPluginUiSnapshot.marketplaces.map((marketplace) =>
          name === undefined || marketplace.name === name
            ? { ...marketplace, updateAvailable: false }
            : marketplace,
        ),
      };
      return Promise.resolve();
    },
    pluginMcpSetEnabled: (name: string, enabled: boolean) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        mcps: mockPluginUiSnapshot.mcps.map((mcp) =>
          mcp.name === name ? { ...mcp, enabled } : mcp,
        ),
      };
      return Promise.resolve();
    },
    pluginMcpSave: (request) => {
      const originalName = request.originalName ?? request.name;
      const existing = mockPluginUiSnapshot.mcps.find(
        (mcp) => mcp.name === originalName,
      );
      const config: PluginUiMcp = {
        originalName: request.name,
        revision: `mock-${Date.now()}`,
        name: request.name,
        description: existing?.description ?? "Custom MCP server",
        ...(existing?.plugin !== undefined ? { plugin: existing.plugin } : {}),
        transport: request.transport,
        target: request.command ?? request.url ?? "",
        ...(request.command !== undefined ? { command: request.command } : {}),
        args: request.args,
        env: request.env,
        envPassthrough: request.envPassthrough,
        ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
        ...(request.oauth !== undefined ? { oauth: request.oauth } : existing?.oauth !== undefined ? { oauth: existing.oauth } : {}),
        enabled: existing?.enabled ?? true,
        authenticated: existing?.authenticated ?? true,
        needsAuth: existing?.needsAuth ?? false,
        editable: existing?.editable ?? true,
      };
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        mcps: [
          ...mockPluginUiSnapshot.mcps.filter((mcp) => mcp.name !== originalName),
          config,
        ],
      };
      return Promise.resolve();
    },
    pluginMcpAuthenticate: (name: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        mcps: mockPluginUiSnapshot.mcps.map((mcp) =>
          mcp.name === name
            ? { ...mcp, authenticated: true, needsAuth: false }
            : mcp,
        ),
      };
      return Promise.resolve();
    },
    pluginMcpCancelAuthentication: () => Promise.resolve(),
    pluginMcpLogout: (name: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        mcps: mockPluginUiSnapshot.mcps.map((mcp) => mcp.name === name
          ? { ...mcp, authenticated: false, needsAuth: true } : mcp),
      };
      return Promise.resolve();
    },
    setMenuShortcuts: () => Promise.resolve(),
    restartDaemon: () => Promise.resolve(),
    configGet: () => Promise.resolve(""),
    configSet: () => Promise.resolve(),
    configUnset: () => Promise.resolve(),
    setDefaultModel: () => Promise.resolve(),
    mcpAdd: () => Promise.resolve(),
    mcpRemove: (name: string) => {
      mockPluginUiSnapshot = {
        ...mockPluginUiSnapshot,
        mcps: mockPluginUiSnapshot.mcps.filter((mcp) => mcp.name !== name),
      };
      return Promise.resolve();
    },
    providerKeys: () => Promise.resolve(["XAI_API_KEY"]),
    withheldProviderKeys: () => Promise.resolve([]),
    lockedProviderKeys: () => Promise.resolve({ names: [], earlierKey: false }),
    openEarlierKey: () => Promise.resolve({ ok: false, message: "Your keychain has no entry named Chromium Safe Storage. Nothing was changed." }),
    setProviderKey: () => Promise.resolve(),
    deleteProviderKey: () => Promise.resolve(),
    adoptVeniceCustomEndpointKey: () =>
      Promise.resolve({ ok: false as const, error: "Keys cannot be copied in this preview." }),
    setZoomFactor: (factor: number) => {
      // Match Electron's page zoom so browser QA exercises the same fixed
      // physical chrome geometry as the native app.
      document.documentElement.style.zoom = String(factor);
      return Promise.resolve();
    },
    githubStatus: () =>
      Promise.resolve({
        installed: true,
        account: "acidburn",
        detail: "Logged in to github.com account acidburn (keyring)",
      }),
    githubLogin: () => Promise.resolve(),
    grokOauthLogin: async () => {
      emitGrokOauthProgress({
        stage: "authorize",
        flow: "browser",
        url: "https://accounts.x.ai/authorize",
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      emitGrokOauthProgress({
        stage: "exchanging_code",
        flow: "browser",
      });
      await new Promise((resolve) => setTimeout(resolve, 350));
      return "acid@x.com";
    },
    onGrokOauthProgress: (listener) => {
      grokOauthProgressListeners.add(listener);
      return () => grokOauthProgressListeners.delete(listener);
    },
    grokOauthLogout: () => Promise.resolve(),
    openaiOauthLogin: async () => "ChatGPT account",
    openaiOauthStatus: async () => false,
    openaiOauthLogout: async () => {},
    // Signed out, so previews exercise the welcome-screen sign-in flow.
    grokOauthStatus: () => Promise.resolve(false),
    onEvent: (listener: (event: IpcEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onMenuNewSession: () => () => {},
    onMenuModelPicker: () => () => {},
    onMenuOpenNotices: () => () => {},
    onOpenSettings: () => () => {},
  };
  Object.defineProperty(window, "agenc", { value: api, writable: false });
}
