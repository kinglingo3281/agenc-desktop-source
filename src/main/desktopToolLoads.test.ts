import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DesktopToolLoads,
  TOOL_LOADS_CHATS_SAVED,
  desktopToolReloadNote,
  desktopToolsNamedIn,
  desktopToolsOfCall,
} from "./desktopToolLoads.js";

const find = "mcp.agenc-desktop-control.market_find";
const post = "mcp.agenc-desktop-control.market_post";
/** Core's own pattern for a tool a message names (agenc-core run-turn-sampling-request.ts). */
const CORE_NAMED_TOOL = /\bmcp\.[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+\b/gu;

let folders: string[] = [];
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });
function file(): string {
  const folder = mkdtempSync(join(tmpdir(), "desktop-tool-loads-"));
  folders.push(folder);
  return join(folder, "userData", "desktop-tool-loads.json");
}

describe("the Desktop tools a call loaded", () => {
  it("counts what system.searchTools loaded, as Core reads its selections", () => {
    // The two calls DeepSeek made in a real chat: a bare name, which Core loads since 0.1.44's Core, then the exact one.
    expect(desktopToolsOfCall("system.searchTools", { query: "market_find", select: "market_find" })).toEqual([find]);
    expect(desktopToolsOfCall("system.searchTools", { select: find, query: "market_find" })).toEqual([find]);
    expect(desktopToolsOfCall("system.searchTools", { select: [`mcp__agenc-desktop-control__market_post`, find] })).toEqual([post, find]);
    expect(desktopToolsOfCall("system.searchTools", { select: `${post}, ${find}` })).toEqual([post, find]);
    expect(desktopToolsOfCall("system.searchTools", { query: `select:${find},${post} services` })).toEqual([find, post]);
    expect(desktopToolsOfCall("system.searchTools", { select: "mcp.agenc-market.market_hire" })).toEqual(["mcp.agenc-market.market_hire"]);
    expect(desktopToolsOfCall("system.searchTools", { select: ["mcp.github.create_issue", "exec_command", "mcp.agenc-desktop-control.bad name"] })).toEqual([]);
    // A group, as the chat's instructions name one, and a name that is none of Desktop's.
    expect(desktopToolsOfCall("system.searchTools", { select: "terminal_*, market_post" })).toEqual([
      ...["list", "open", "read", "run", "type", "close"].map(name => `mcp.agenc-desktop-control.terminal_${name}`), post]);
    expect(desktopToolsOfCall("system.searchTools", { select: "desktop_routine_*" })).toHaveLength(8);
    expect(desktopToolsOfCall("system.searchTools", { select: ["br*", "*", "spawn_agent", "browser_fly"] })).toEqual([]);
    expect(desktopToolsOfCall("system.searchTools", undefined)).toEqual([]);
    expect(desktopToolsOfCall("system.searchTools", "select:" + find)).toEqual([]);
  });

  it("counts a Desktop tool the chat called, and nothing else", () => {
    expect(desktopToolsOfCall(find, { query: "writes a haiku" })).toEqual([find]);
    expect(desktopToolsOfCall("mcp__agenc-desktop-control__browser_navigate", {})).toEqual(["mcp.agenc-desktop-control.browser_navigate"]);
    expect(desktopToolsOfCall("exec_command", { cmd: `echo ${find}` })).toEqual([]);
    expect(desktopToolsOfCall("mcp.github.create_issue", {})).toEqual([]);
  });
});

describe("the Desktop tools a message names", () => {
  it("reads them the way Core does: the message, or its first text part", () => {
    expect(desktopToolsNamedIn(`Try ${find}, then ${post}.`)).toEqual([find, post]);
    expect(desktopToolsNamedIn("Use market_find again")).toEqual([]);
    expect(desktopToolsNamedIn([{ type: "image_url" }, { type: "text", text: `Use ${find}` }, { type: "text", text: post }])).toEqual([find]);
    expect(desktopToolsNamedIn([{ type: "text", text: "" }, { type: "text", text: post }])).toEqual([post]);
  });

  it("writes the names so that Core loads exactly those", () => {
    expect(desktopToolReloadNote([])).toBeUndefined();
    const note = desktopToolReloadNote([find, post])!;
    expect(note).toBe(`Desktop tools this chat has loaded: ${find}, ${post}.`);
    expect([...note.matchAll(CORE_NAMED_TOOL)].map(match => match[0])).toEqual([find, post]);
    expect(desktopToolsNamedIn(`${note}\n\nFind another service`)).toEqual([find, post]);
  });
});

describe("DesktopToolLoads", () => {
  it("keeps each chat's tools across app runs, in a private file", () => {
    const path = file();
    const first = new DesktopToolLoads(path);
    first.record("conv-a", [find, find]);
    first.record("conv-a", [find, post, post]);
    first.record("conv-b", ["mcp.github.create_issue"]);
    expect(first.loaded("conv-a")).toEqual([find, post]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    const next = new DesktopToolLoads(path);
    expect(next.loaded("conv-a")).toEqual([find, post]);
    expect(next.loaded("conv-b")).toEqual([]);
    next.forget("conv-a");
    expect(new DesktopToolLoads(path).loaded("conv-a")).toEqual([]);
  });

  it("starts over from a damaged file and keeps only Desktop tools from a saved one", () => {
    const path = file();
    new DesktopToolLoads(path).record("conv-a", [find]);
    writeFileSync(path, "{not json");
    expect(new DesktopToolLoads(path).loaded("conv-a")).toEqual([]);
    writeFileSync(path, JSON.stringify({ version: 1, chats: { "conv-a": { tools: ["mcp.github.create_issue", find, 7], at: 1 }, "conv-b": { tools: "x", at: 1 } } }));
    const read = new DesktopToolLoads(path);
    expect(read.loaded("conv-a")).toEqual([find]);
    expect(read.loaded("conv-b")).toEqual([]);
  });

  it("keeps the most recently changed chats when the file is full", () => {
    const path = file();
    const loads = new DesktopToolLoads(path);
    for (let index = 0; index <= TOOL_LOADS_CHATS_SAVED; index += 1) loads.record(`conv-${index}`, [find]);
    expect(loads.loaded("conv-0")).toEqual([]);
    expect(loads.loaded(`conv-${TOOL_LOADS_CHATS_SAVED}`)).toEqual([find]);
    const saved = JSON.parse(readFileSync(path, "utf8")) as { chats: Record<string, unknown> };
    expect(Object.keys(saved.chats)).toHaveLength(TOOL_LOADS_CHATS_SAVED);
    expect(new DesktopToolLoads(path).loaded("conv-1")).toEqual([find]);
  });

  it("keeps the chats for the run only without a file, or when the file cannot be written", () => {
    const memory = new DesktopToolLoads();
    memory.record("conv-a", [find]);
    expect(memory.loaded("conv-a")).toEqual([find]);
    const folder = mkdtempSync(join(tmpdir(), "desktop-tool-loads-"));
    folders.push(folder);
    writeFileSync(join(folder, "userData"), ""); // a file where the folder would go
    const lines: string[] = [];
    const unwritable = new DesktopToolLoads(join(folder, "userData", "desktop-tool-loads.json"), line => lines.push(line));
    unwritable.record("conv-a", [find]);
    expect(unwritable.loaded("conv-a")).toEqual([find]);
    expect(lines).toEqual([expect.stringContaining("could not keep the loaded tools")]);
  });
});
