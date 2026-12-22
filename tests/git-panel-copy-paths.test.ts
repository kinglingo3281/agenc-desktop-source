import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniDom, type MiniElement } from "./helpers/mini-dom.js";
import { copyablePaths } from "../src/renderer/src/gitPanelModel.js";
import type { GitActionResult, GitChangedFile, GitChangeKind, GitCommitRequest, GitPanelStatus } from "../src/shared/gitPanel.js";

let dom: MiniDom;
let currentStatus: GitPanelStatus;
let clipboardWrite: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
let gitPanelCommit: ReturnType<typeof vi.fn<(request: GitCommitRequest) => Promise<GitActionResult>>>;
let roots: (() => void)[];

const file = (path: string, kind: GitChangeKind = "modified", staged = false): GitChangedFile => ({
  path, kind, added: 2, removed: 1, staged,
});

function statusWith(files: readonly GitChangedFile[]): GitPanelStatus {
  return {
    cwd: "/project", root: "/project", projectRoot: "/project", projectName: "project",
    branch: "feature", head: "abc1234", headSubject: "Fixture", isolated: false,
    upstream: null, ahead: 0, behind: 0, remotes: [], files, truncated: false, worktrees: [],
    setup: { script: null, run: null },
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  roots = [];
  dom = installMiniDom();
  Object.assign(dom.window, { setInterval, clearInterval });
  const memory = new Map<string, string>();
  dom.window.localStorage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => { memory.set(key, value); },
    removeItem: (key: string) => { memory.delete(key); },
  };
  Object.assign(dom.document, {
    compatMode: "CSS1Compat",
    getElementById: (id: string) => dom.document.querySelectorAll("[id]").find(node => node.getAttribute("id") === id) ?? null,
  });
  const create = dom.document.createElement.bind(dom.document);
  dom.document.createElement = tag => {
    const node = create(tag);
    if (tag === "textarea") Object.defineProperty(node, "defaultValue", { set(value) { node.value = value; } });
    return node;
  };
  vi.stubGlobal("HTMLButtonElement", class HTMLButtonElement {});
});

afterEach(async () => {
  await act(async () => roots.splice(0).forEach(unmount => unmount()));
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function installBridge(files: readonly GitChangedFile[]): void {
  currentStatus = statusWith(files);
  clipboardWrite = vi.fn(async () => {});
  gitPanelCommit = vi.fn(async () => ({ ok: true, message: "Committed." }));
  dom.window.agenc = {
    timeline: true,
    windowVisible: () => true,
    clipboardWrite,
    gitPanelStatus: vi.fn(async () => currentStatus),
    gitPanelDiff: vi.fn(async (_cwd: string, path: string) => ({ path, diff: "", binary: false, truncated: false })),
    gitPanelGenerateMessage: vi.fn(async () => ({ message: "Generated fixture", stagedRevision: "revision-1" })),
    gitPanelCommit,
    gitPanelPush: vi.fn(async () => ({ ok: true, message: "Pushed." })),
    gitPanelGitHub: vi.fn(async () => ({ installed: false, signedIn: false, message: "No GitHub" })),
    gitPanelOpenPr: vi.fn(async () => ({ ok: true, message: "Opened." })),
    gitPanelEditors: vi.fn(async () => []),
    gitPanelOpenEditor: vi.fn(async () => ({ ok: true, message: "Opened." })),
    gitPanelCleanupPlan: vi.fn(async () => ({ remove: [], keep: [] })),
    gitPanelCleanup: vi.fn(async () => ({ removed: [], branchesKept: [], failed: [] })),
    gitPrs: vi.fn(async () => ({ prs: [] })),
  };
}

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let index = 0; index < 5; index++) await Promise.resolve();
  });
};

async function mountPanel(): Promise<{ readonly box: MiniElement }> {
  const { createRoot } = await import("react-dom/client");
  const { GitPanel } = await import("../src/renderer/src/components/GitPanel.js");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  roots.push(() => root.unmount());
  await act(async () => {
    root.render(createElement(GitPanel, { cwd: "/project", keepFolders: [], onClose: () => {}, onOpenUrl: () => {} }));
  });
  await settle();
  return { box };
}

const click = async (node: MiniElement): Promise<void> => {
  await act(async () => { node.dispatchEvent(new MiniEvent("click")); });
  await settle();
};
const copyButton = (box: MiniElement): MiniElement | undefined =>
  box.querySelectorAll("button").find(node => node.getAttribute("aria-label") === "Copy selected paths");
const pickBox = (box: MiniElement, path: string): MiniElement =>
  box.querySelectorAll("input").find(node => node.getAttribute("aria-label") === `Pick ${path}`)!;
const checked = (node: MiniElement): boolean => (node as MiniElement & { checked?: boolean }).checked === true;
const copyFeedback = (box: MiniElement): MiniElement | undefined =>
  box.querySelectorAll("p").find(node => (node.getAttribute("class") ?? "").includes("gitp-result"));
const buttonWithText = (box: MiniElement, text: string): MiniElement | undefined =>
  box.querySelectorAll("button").find(node => node.textContent.trim() === text);
const diffRegion = (box: MiniElement, path: string): MiniElement | undefined =>
  box.querySelectorAll("div").find(node => node.getAttribute("aria-label") === `Diff for ${path}`);

describe("copyable paths", () => {
  it("keeps displayed order, spaces and Unicode, and excludes conflicts and stale selections", () => {
    const files = [
      file("src/z last.ts"),
      file("src/conflicted.ts", "conflicted"),
      file("src/ünïcödé β first.ts", "added"),
    ];
    const selected = new Set([
      "src/ünïcödé β first.ts",
      "src/conflicted.ts",
      "src/z last.ts",
      "src/no longer in status.ts",
    ]);
    expect(copyablePaths(files, selected)).toEqual(["src/z last.ts", "src/ünïcödé β first.ts"]);
  });
});

describe("Copy selected paths", () => {
  it("copies a mixed selection once, in displayed order, with success feedback and unchanged checkboxes", async () => {
    installBridge([
      file("src/alpha file.ts"),
      file("src/ünïcödé β.ts", "added"),
      file("src/conflicted.ts", "conflicted"),
      file("src/unpicked.ts"),
    ]);
    const { box } = await mountPanel();
    await click(pickBox(box, "src/unpicked.ts"));

    const before = ["src/alpha file.ts", "src/ünïcödé β.ts", "src/unpicked.ts"].map(path => checked(pickBox(box, path)));
    expect(before).toEqual([true, true, false]);
    expect(copyButton(box)?.hasAttribute("disabled")).toBe(false);
    await click(copyButton(box)!);

    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(clipboardWrite).toHaveBeenCalledWith("src/alpha file.ts\nsrc/ünïcödé β.ts");
    expect(copyFeedback(box)?.textContent).toBe("Copied 2 selected paths.");
    expect(copyFeedback(box)?.getAttribute("role")).toBe("status");
    expect(["src/alpha file.ts", "src/ünïcödé β.ts", "src/unpicked.ts"].map(path => checked(pickBox(box, path)))).toEqual(before);
    expect(gitPanelCommit).not.toHaveBeenCalled();
  });

  it("uses the refreshed file list, excluding stale selections, conflicts and new unreviewed files", async () => {
    installBridge([
      file("src/removed.ts"),
      file("src/becomes conflict.ts"),
      file("src/still selected.ts"),
    ]);
    const { box } = await mountPanel();
    currentStatus = statusWith([
      file("src/becomes conflict.ts", "conflicted"),
      file("src/still selected.ts"),
      file("src/new unreviewed.ts", "untracked"),
    ]);
    await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
    await settle();

    expect(checked(pickBox(box, "src/still selected.ts"))).toBe(true);
    expect(checked(pickBox(box, "src/new unreviewed.ts"))).toBe(false);
    await click(copyButton(box)!);
    expect(clipboardWrite).toHaveBeenCalledWith("src/still selected.ts");
    expect(copyFeedback(box)?.textContent).toBe("Copied 1 selected path.");
  });

  it("is disabled with an empty selection or no changes and never writes to the clipboard", async () => {
    installBridge([file("src/only.ts")]);
    const { box } = await mountPanel();
    await click(pickBox(box, "src/only.ts"));
    expect(checked(pickBox(box, "src/only.ts"))).toBe(false);
    expect(copyButton(box)?.hasAttribute("disabled")).toBe(true);
    await click(copyButton(box)!);
    expect(clipboardWrite).not.toHaveBeenCalled();

    currentStatus = statusWith([]);
    await act(async () => { dom.window.dispatchEvent(new MiniEvent("focus")); });
    await settle();
    expect(box.textContent).toContain("No changes");
    expect(copyButton(box)?.hasAttribute("disabled")).toBe(true);
    await click(copyButton(box)!);
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(copyFeedback(box)).toBeUndefined();
  });

  it("keeps an opened file diff open after copying", async () => {
    installBridge([file("src/alpha.ts"), file("src/beta.ts")]);
    const { box } = await mountPanel();
    const row = box.querySelectorAll("button").find(node => node.getAttribute("title") === "src/alpha.ts")!;
    await click(row);
    expect(diffRegion(box, "src/alpha.ts")).toBeDefined();
    await click(copyButton(box)!);
    expect(diffRegion(box, "src/alpha.ts")).toBeDefined();
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
  });

  it("is hidden in revision mode", async () => {
    installBridge([file("src/staged.ts", "modified", true)]);
    const { box } = await mountPanel();
    expect(copyButton(box)).toBeDefined();
    await click(buttonWithText(box, "Draft from staged files")!);
    expect(buttonWithText(box, "Use selected files")).toBeDefined();
    expect(copyButton(box)).toBeUndefined();
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it("leaves the commit request unchanged after copying", async () => {
    installBridge([file("src/alpha.ts"), file("src/beta folder/gamma.ts")]);
    const { box } = await mountPanel();
    await click(copyButton(box)!);
    const textarea = box.querySelector("textarea")!;
    textarea.value = "Fixture commit message";
    await act(async () => { textarea.dispatchEvent(new MiniEvent("input")); });
    await settle();
    await click(buttonWithText(box, "Commit 2 files")!);
    expect(gitPanelCommit).toHaveBeenCalledWith({
      cwd: "/project",
      paths: ["src/alpha.ts", "src/beta folder/gamma.ts"],
      message: "Fixture commit message",
      stagedRevision: undefined,
    });
  });

  it("reports clipboard rejection without disturbing the selected files", async () => {
    installBridge([file("src/alpha.ts"), file("src/beta.ts")]);
    clipboardWrite.mockRejectedValueOnce(new Error("clipboard unavailable"));
    const { box } = await mountPanel();
    const before = ["src/alpha.ts", "src/beta.ts"].map(path => checked(pickBox(box, path)));
    await click(copyButton(box)!);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(copyFeedback(box)?.textContent).toBe("Could not copy the selected paths.");
    expect(copyFeedback(box)?.getAttribute("role")).toBe("alert");
    expect(["src/alpha.ts", "src/beta.ts"].map(path => checked(pickBox(box, path)))).toEqual(before);
  });
});
