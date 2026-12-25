import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DELEGATE_TOOL_NAMES } from "./delegation/delegateTools.js";
import { MARKET_TOOL_NAMES } from "./market/marketTools.js";

/**
 * The Desktop tools each chat has loaded, kept across app runs.
 *
 * A Core chat loads Desktop's tools on demand (system.searchTools, or a message
 * that names one), and Core keeps what it loaded only in the chat's runtime. What
 * it last told the model about them is saved with the chat. So a runtime made
 * again (the app relaunched, a chat revived) starts with none of them loaded,
 * and the chat's next request tells the model they "are no longer available
 * (their MCP server disconnected). Do not search for them". The model then
 * refuses Market and other Desktop work although Desktop attached the tools
 * again before the message was sent.
 *
 * Core loads a tool that the message names exactly before it builds that
 * request (agenc-core run-turn discoverDirectMcpToolMentions), so the first
 * message after Desktop attaches its tools to a chat again names the ones the
 * chat had loaded: the request then carries them, as before the relaunch.
 */

/** The servers Desktop attaches to a chat: its control server, and the Windows market server. */
const DESKTOP_SERVERS = ["agenc-desktop-control", "agenc-market"] as const;
const TOOL_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
/** Core's own pattern for a tool a message names (run-turn-sampling-request.ts). */
const NAMED_TOOL = /\bmcp\.[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+\b/gu;
const SEARCH_TOOLS = "system.searchTools";
/** Safety bounds on the file only. */
export const TOOL_LOADS_CHATS_SAVED = 500;
const TOOLS_PER_CHAT = 64;

/**
 * Every tool of the control server (tests/desktop-instructions-size.test.ts holds this list to it). The chat's
 * instructions name them without the server, or as a group, and Core loads them so (agenc-core tool-search.ts).
 */
export const DESKTOP_TOOL_NAMES: readonly string[] = [
  ...["tabs", "open_tab", "select_tab", "close_tab", "navigate", "snapshot", "read_text", "click", "type", "press_key", "scroll", "back",
    "forward", "reload", "screenshot", "evaluate", "wait_for", "downloads", "console"].map(name => `browser_${name}`),
  ...["list", "open", "read", "run", "type", "close"].map(name => `terminal_${name}`),
  ...["state", "settings_update", "settings_open", "session_open", "session_update", "project_select", "window_state", "window", "routines_open"].map(name => `desktop_${name}`),
  ...["list", "get", "create", "update", "delete", "run", "runs", "cancel"].map(name => `desktop_routine_${name}`),
  ...MARKET_TOOL_NAMES, ...DELEGATE_TOOL_NAMES,
];
/** A group as Core reads one: at least three characters before the star. */
const GROUP = /^([A-Za-z][A-Za-z0-9_-]{2,})\*$/u;

/** `mcp.<server>.<tool>` for one of Desktop's own tools, in Core's name or its function name; otherwise undefined. */
function desktopToolName(name: string): string | undefined {
  for (const server of DESKTOP_SERVERS) {
    for (const prefix of [`mcp.${server}.`, `mcp__${server}__`]) {
      if (!name.startsWith(prefix)) continue;
      const tool = name.slice(prefix.length);
      return TOOL_NAME.test(tool) ? `mcp.${server}.${tool}` : undefined;
    }
  }
  return undefined;
}

const unique = (names: readonly (string | undefined)[]): string[] =>
  [...new Set(names.filter((name): name is string => name !== undefined))];

/** The Desktop tools one selection names: an exact name, a name without its server (`market_find`), or a group (`browser_*`). */
function selected(pick: string): (string | undefined)[] {
  const exact = desktopToolName(pick);
  if (exact !== undefined) return [exact];
  const server = process.platform === "win32" ? DESKTOP_SERVERS[1] : DESKTOP_SERVERS[0];
  const group = GROUP.exec(pick)?.[1];
  return DESKTOP_TOOL_NAMES.filter(name => group === undefined ? name === pick : name.startsWith(group)).map(name => `mcp.${server}.${name}`);
}

/**
 * Desktop tools a call loaded or used: a Desktop tool itself, or the names a
 * system.searchTools call selected (`select`, or `select:` in `query`, as Core
 * reads them).
 */
export function desktopToolsOfCall(toolName: string, input: unknown): string[] {
  const own = desktopToolName(toolName);
  if (own !== undefined) return [own];
  if (toolName !== SEARCH_TOOLS || typeof input !== "object" || input === null || Array.isArray(input)) return [];
  const args = input as { readonly query?: unknown; readonly select?: unknown };
  const picks: string[] = [];
  if (typeof args.query === "string") {
    for (const token of args.query.split(/\s+/u)) {
      if (token.toLowerCase().startsWith("select:")) picks.push(...token.slice("select:".length).split(","));
    }
  }
  if (typeof args.select === "string") picks.push(...args.select.split(","));
  else if (Array.isArray(args.select)) picks.push(...args.select.filter((pick): pick is string => typeof pick === "string"));
  return unique(picks.flatMap(pick => selected(pick.trim())));
}

type MessageContent = string | readonly { readonly type: string; readonly text?: unknown }[];

/**
 * Desktop tools a message names the way Core loads them from it: in the
 * message, or in its first text part, the only one Core reads for this
 * (run-turn-attachments.ts extractLastUserText).
 */
export function desktopToolsNamedIn(content: MessageContent): string[] {
  const text = typeof content === "string" ? content
    : content.find((part): part is { type: string; text: string } =>
      part.type === "text" && typeof part.text === "string" && part.text.length > 0)?.text ?? "";
  return unique([...text.matchAll(NAMED_TOOL)].map(match => desktopToolName(match[0])));
}

/** The line a chat's first message after its tools were attached again carries; undefined when it loaded none. */
export function desktopToolReloadNote(tools: readonly string[]): string | undefined {
  return tools.length === 0 ? undefined : `Desktop tools this chat has loaded: ${tools.join(", ")}.`;
}

interface ChatTools { readonly tools: readonly string[]; readonly at: number }

/** The chats in a file of the app's own data (0600). A missing or damaged file holds none. */
function readSaved(path: string): Map<string, ChatTools> {
  const chats = new Map<string, ChatTools>();
  try {
    const data = JSON.parse(readFileSync(path, "utf8")) as { version?: unknown; chats?: unknown };
    if (data.version !== 1 || typeof data.chats !== "object" || data.chats === null || Array.isArray(data.chats)) return chats;
    const saved = Object.entries(data.chats as Record<string, unknown>).flatMap(([chat, value]) => {
      if (chat.length === 0 || chat.length > 256 || typeof value !== "object" || value === null) return [];
      const { tools, at } = value as { tools?: unknown; at?: unknown };
      if (!Array.isArray(tools) || typeof at !== "number" || !Number.isFinite(at)) return [];
      const names = unique(tools.map(tool => typeof tool === "string" ? desktopToolName(tool) : undefined)).slice(0, TOOLS_PER_CHAT);
      return names.length === 0 ? [] : [[chat, { tools: names, at }] as const];
    });
    for (const [chat, value] of saved.sort((a, b) => a[1].at - b[1].at).slice(-TOOL_LOADS_CHATS_SAVED)) chats.set(chat, value);
  } catch {
    // Nothing saved yet, or a damaged file: the chats start over.
  }
  return chats;
}

export class DesktopToolLoads {
  /** Least recently changed first. */
  readonly #chats: Map<string, ChatTools>;
  readonly #path: string | undefined;
  readonly #log: ((line: string) => void) | undefined;

  /** Without a path the chats are kept for this run only. */
  constructor(path?: string, log?: (line: string) => void) {
    this.#path = path;
    this.#log = log;
    this.#chats = path === undefined ? new Map() : readSaved(path);
  }

  /** The Desktop tools this chat has loaded, in the order it loaded them. */
  loaded(chat: string): readonly string[] {
    return this.#chats.get(chat)?.tools ?? [];
  }

  /** Adds tools the chat loaded; saved only when one is new. */
  record(chat: string, tools: readonly string[]): void {
    if (chat.length === 0 || chat.length > 256) return;
    const known = this.loaded(chat);
    const added = unique(tools).filter(tool => desktopToolName(tool) === tool && !known.includes(tool));
    if (added.length === 0) return;
    this.#chats.delete(chat);
    this.#chats.set(chat, { tools: [...known, ...added].slice(0, TOOLS_PER_CHAT), at: Date.now() });
    while (this.#chats.size > TOOL_LOADS_CHATS_SAVED) this.#chats.delete(this.#chats.keys().next().value!);
    this.#save();
  }

  /** A chat that was deleted. */
  forget(chat: string): void {
    if (this.#chats.delete(chat)) this.#save();
  }

  #save(): void {
    const path = this.#path;
    if (path === undefined) return;
    const temp = `${path}.${process.pid}.tmp`;
    try {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(temp, JSON.stringify({ version: 1, chats: Object.fromEntries(this.#chats) }), { mode: 0o600 });
      chmodSync(temp, 0o600);
      renameSync(temp, path);
    } catch (error) {
      this.#log?.(`desktop tools: could not keep the loaded tools for the next run: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      try { rmSync(temp, { force: true }); } catch { /* left for the next save */ }
    }
  }
}
