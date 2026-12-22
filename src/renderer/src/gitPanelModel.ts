/**
 * Words and small decisions for the workspace and git panel
 * (AGENC_DESKTOP_TIMELINE=1). Pure, so tests can hold them.
 */
import type { CleanupCandidate, CleanupKept, EditorChoice, EditorId, GitChangedFile, GitChangeKind, GitPanelStatus } from "../../shared/gitPanel.js";

const EDITOR_KEY = "agenc-git-panel-editor";

/** Lowercase chip label for a change. */
export function changeLabel(kind: GitChangeKind): string {
  switch (kind) {
    case "added": return "new";
    case "untracked": return "new";
    case "deleted": return "deleted";
    case "renamed": return "renamed";
    case "conflicted": return "conflict";
    case "typechange": return "type";
    default: return "edited";
  }
}

/** "src/app/" and "main.ts": the folder is drawn dimmer than the name. */
export function splitPath(file: string): { folder: string; name: string } {
  const cut = file.lastIndexOf("/");
  return cut < 0 ? { folder: "", name: file } : { folder: file.slice(0, cut + 1), name: file.slice(cut + 1) };
}

export function copyablePaths(files: readonly GitChangedFile[], selected: ReadonlySet<string>): readonly string[] {
  return files.filter((file) => file.kind !== "conflicted" && selected.has(file.path)).map((file) => file.path);
}

/** One line about where the branch stands against its remote. */
export function syncLine(status: Pick<GitPanelStatus, "branch" | "upstream" | "ahead" | "behind" | "remotes" | "head">): string {
  if (status.head === null) return "No commits";
  if (status.branch === null) return "Detached HEAD";
  if (status.upstream === null) return status.remotes.length === 0 ? "Local only" : "Unpublished";
  const parts: string[] = [];
  if (status.ahead > 0) parts.push(`${status.ahead} ${status.ahead === 1 ? "commit" : "commits"} to push`);
  if (status.behind > 0) parts.push(`${status.behind} new on ${status.upstream}`);
  return parts.length === 0 ? `Up to date with ${status.upstream}` : parts.join(", ");
}

/** What the Push button may do right now, and why not. */
export function pushState(status: Pick<GitPanelStatus, "branch" | "upstream" | "ahead" | "remotes" | "head">): { enabled: boolean; reason?: string } {
  if (status.head === null) return { enabled: false, reason: "Commit something first." };
  if (status.branch === null) return { enabled: false, reason: "Detached HEAD" };
  if (status.remotes.length === 0) return { enabled: false, reason: "This project has no remote." };
  if (status.upstream !== null && status.ahead === 0) return { enabled: false, reason: "Nothing new to push." };
  return { enabled: true };
}

export function cleanupReason(item: CleanupCandidate | CleanupKept): string {
  switch (item.reason) {
    case "merged": return "merged";
    case "old": return "unused for 14 days";
    case "uncommitted": return "has uncommitted work";
    case "terminal": return "a terminal is open in it";
    case "in-use": return "this chat uses it";
    default: return "in use lately";
  }
}

/** The editor the person picked last, if it is still installed. */
export function rememberedEditor(editors: readonly EditorChoice[], storage: Pick<Storage, "getItem"> | null): EditorChoice | null {
  let saved: string | null = null;
  try { saved = storage?.getItem(EDITOR_KEY) ?? null; } catch { saved = null; }
  return editors.find((editor) => editor.id === saved) ?? editors[0] ?? null;
}

export function rememberEditor(id: EditorId, storage: Pick<Storage, "setItem"> | null): void {
  try { storage?.setItem(EDITOR_KEY, id); } catch { /* storage blocked: the choice just is not kept */ }
}

/** A short name for a worktree row: the branch, or the folder name. */
export function worktreeName(item: { path: string; branch: string | null }): string {
  return item.branch ?? item.path.split(/[\\/]/).filter(Boolean).pop() ?? item.path;
}
