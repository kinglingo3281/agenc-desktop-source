/**
 * The workspace and git panel (AGENC_DESKTOP_TIMELINE=1): a chat's project
 * and branch, Open in editor, the uncommitted files with their diffs, and
 * Commit, Push and Open pull request. Every action waits for the person's
 * click; the main process does the git work (src/main/gitPanel.ts).
 */
import { isWindowVisible } from "../windowVisibility.js";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  CleanupPlan,
  EditorChoice,
  GitActionResult,
  GitChangedFile,
  GitFileDiff,
  GitHubCliReadiness,
  GitPanelStatus,
} from "../../../shared/gitPanel.js";
import { useChatMenuButton, usePaneFocus } from "../chatKeyboard.js";
import { BranchIcon, FolderIcon } from "./ActionIcons.js";
import { ReviewDraft } from "./DiffReview.js";
import { GitDiffPane, type ReviewChat } from "./GitDiffPane.js";
import { PullRequests } from "./GitRail.js";
import { DiffView } from "./DiffView.js";
import { filePatch } from "./timeline/changesDiff.js";
import {
  changeLabel,
  cleanupReason,
  copyablePaths,
  pushState,
  rememberEditor,
  rememberedEditor,
  splitPath,
  syncLine,
  worktreeName,
} from "../gitPanelModel.js";

export interface GitPanelProps {
  /** The chat's folder: its worktree when it has one. */
  readonly chat?: ReviewChat;
  readonly cwd: string;
  /** Folders of chats in use now; cleanup never removes them. */
  readonly keepFolders: readonly string[];
  /** A turn is running: the panel refreshes when it ends. */
  readonly running?: boolean;
  readonly onClose: () => void;
  readonly onOpenUrl: (url: string) => void;
}

type Busy = "generate" | null | "commit" | "push" | "pr" | "cleanup";

const storage = (): Storage | null => {
  try { return window.localStorage; } catch { return null; }
};

function errorText(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  // Electron prefixes IPC errors with the channel; the sentence after it is ours.
  return text.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");
}

export function GitPanel({ cwd, chat, keepFolders, running = false, onClose, onOpenUrl }: GitPanelProps): ReactNode {
  usePaneFocus("chat-git-pane", ".gitp-icon-btn");
  const [status, setStatus] = useState<GitPanelStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [diff, setDiff] = useState<GitFileDiff | null>(null);
  const [message, setMessage] = useState("");
  const [revision, setRevision] = useState<string | undefined>();
  const [busy, setBusy] = useState<Busy>(null);
  const [result, setResult] = useState<GitActionResult | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<{ readonly ok: boolean; readonly message: string } | null>(null);
  const [editors, setEditors] = useState<readonly EditorChoice[] | null>(null);
  const [editor, setEditor] = useState<EditorChoice | null>(null);
  const [editorMenu, setEditorMenu] = useState(false);
  const editorPicker = useChatMenuButton(true, editorMenu, () => setEditorMenu(false));
  const [github, setGithub] = useState<GitHubCliReadiness | null>(null);
  const [cleanup, setCleanup] = useState<CleanupPlan | null>(null);
  const loaded = useRef(false);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await window.agenc.gitPanelStatus(cwd);
      if (mine !== generation.current) return;
      setStatus(next);
      setLoadError(null);
      // Every file starts picked when the panel first reads the project. A file
      // that appears later (the agent wrote it) starts unpicked, so a commit
      // never takes a file the person did not look at.
      setSelected((current) => {
        const paths = new Set(next.files.map((file) => file.path));
        const kept = new Set([...current].filter((file) => paths.has(file)));
        if (!loaded.current) for (const file of next.files) if (file.kind !== "conflicted") kept.add(file.path);
        loaded.current = true;
        return kept;
      });
    } catch (error) {
      if (mine !== generation.current) return;
      setStatus(null);
      setLoadError(errorText(error));
    }
  }, [cwd]);

  useEffect(() => {
    loaded.current = false;
    setSelected(new Set());
    setOpen(null);
    setDiff(null);
    setResult(null);
    setCopyFeedback(null);
    setCleanup(null);
    setMessage("");
    setRevision(undefined);
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => { if (isWindowVisible()) void refresh(); }, 10_000);
    return () => { window.removeEventListener("focus", onFocus); window.clearInterval(timer); };
  }, [refresh]);

  // A turn just ended: the agent may have changed files.
  const wasRunning = useRef(running);
  useEffect(() => {
    if (wasRunning.current && !running) void refresh();
    wasRunning.current = running;
  }, [running, refresh]);

  useEffect(() => {
    let live = true;
    void window.agenc.gitPanelEditors().then((found) => {
      if (!live) return;
      setEditors(found);
      setEditor(rememberedEditor(found, storage()));
    }).catch(() => { if (live) setEditors([]); });
    return () => { live = false; };
  }, []);

  const hasRemote = (status?.remotes.length ?? 0) > 0;
  useEffect(() => {
    setGithub(null);
    if (!hasRemote) return;
    let live = true;
    void window.agenc.gitPanelGitHub().then((ready) => { if (live) setGithub(ready); }).catch(() => {
      if (live) setGithub({ installed: false, signedIn: false, message: "GitHub status unavailable" });
    });
    return () => { live = false; };
  }, [hasRemote, cwd]);

  useEffect(() => {
    if (open === null) { setDiff(null); return; }
    let live = true;
    // A refresh of the same file keeps the diff on screen until the new one arrives.
    setDiff((current) => current?.path === open ? current : null);
    void window.agenc.gitPanelDiff(cwd, open).then((next) => { if (live) setDiff(next); })
      .catch(() => { if (live) setDiff({ path: open, diff: "", binary: false, truncated: false }); });
    return () => { live = false; };
  }, [cwd, open, status?.files]);

  const picked = useMemo(() => (status?.files ?? []).filter((file) => selected.has(file.path)), [status, selected]);
  const copyable = useMemo(() => copyablePaths(status?.files ?? [], selected), [status, selected]);

  const copySelectedPaths = async () => {
    if (status === null || copyable.length === 0) return;
    try {
      await window.agenc.clipboardWrite(copyable.join("\n"));
      setCopyFeedback({ ok: true, message: `Copied ${copyable.length} selected ${copyable.length === 1 ? "path" : "paths"}.` });
    } catch {
      setCopyFeedback({ ok: false, message: "Could not copy the selected paths." });
    }
  };

  const act = async (kind: Exclude<Busy, null>, action: () => Promise<GitActionResult>) => {
    setBusy(kind);
    setResult(null);
    try {
      const outcome = await action();
      setResult(outcome);
      if (outcome.ok && kind === "commit") { setMessage(""); setRevision(undefined); }
    } catch (error) {
      setResult({ ok: false, message: errorText(error) });
    } finally {
      setBusy(null);
      void refresh();
    }
  };

  const header = (
    <header className="gitp-head">
      <span className="gitp-title">
        <FolderIcon />
        <strong title={status?.projectRoot ?? cwd}>{status?.projectName ?? cwd.split(/[\\/]/).filter(Boolean).pop()}</strong>
      </span>
      <button type="button" className="gitp-icon-btn" aria-label="Close the git panel" title="Close" onClick={onClose}>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
      </button>
    </header>
  );

  if (status === null) {
    return (
      <aside id="chat-git-pane" className="gitp" aria-label="Workspace and git">
        {header}
        {loadError && chat && <><GitDiffPane cwd={cwd} chat={chat} running={running}><p className="gitp-note" role="alert">{loadError}</p></GitDiffPane><ReviewDraft /></>}
        {!(loadError && chat) && <p className={loadError ? "gitp-note gitp-warn" : "gitp-note"} role={loadError ? "alert" : "status"}>{loadError ?? "Reading project…"}</p>}
        {loadError !== null && <button type="button" className="gitp-btn" onClick={() => void refresh()}>Try again</button>}
      </aside>
    );
  }

  const push = pushState(status);
  const allPicked = status.files.length > 0 && picked.length === status.files.length;
  const canCommit = (revision !== undefined || picked.length > 0) && message.trim().length > 0 && busy === null;
  const prBlocked = !github ? "Checking GitHub" : !github.signedIn ? github.message
    : status.upstream === null ? "Push this branch first."
    : status.ahead > 0 ? "Push your latest commits first."
    : null;
  const ourWorktrees = status.worktrees.filter((item) => item.ours);

  return (
    <aside id="chat-git-pane" className="gitp" aria-label="Workspace and git">
      {header}
      <div className="gitp-scroll">
        <section className="gitp-section gitp-where" aria-label="Branch">
          <div className="gitp-branch-row">
            <span className="gitp-branch" title={status.branch ?? "detached"}>
              <BranchIcon />
              <span>{status.branch ?? "detached"}</span>
            </span>
            {status.isolated && <span className="gitp-chip" title="This chat runs in its own worktree. The project folder is not changed.">worktree</span>}
          </div>
          <p className="gitp-note">{syncLine(status)}</p>
          <div className="gitp-editor">
            {editors !== null && editor !== null && (
              <div className="gitp-split" onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setEditorMenu(false); }}>
                <button type="button" className="gitp-btn" onClick={() => void window.agenc.gitPanelOpenEditor(status.root, editor.id).then((outcome) => { if (!outcome.ok) setResult(outcome); }).catch((error: unknown) => setResult({ ok: false, message: errorText(error) }))}>
                  Open in {editor.label}
                </button>
                {editors.length > 1 && (
                  <button type="button" className="gitp-btn gitp-split-more" aria-label="Pick an editor" ref={editorPicker.triggerRef} {...editorPicker.triggerProps} onClick={() => setEditorMenu((value) => !value)}>
                    <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true"><path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
                  </button>
                )}
                {editorMenu && (
                  <div className="gitp-menu" ref={editorPicker.menuRef} {...editorPicker.menuProps} aria-label="Editors">
                    {editors.map((choice) => (
                      <button key={choice.id} type="button" role="menuitemradio" aria-checked={choice.id === editor.id} className="gitp-menu-item" tabIndex={-1}
                        onClick={() => { setEditor(choice); rememberEditor(choice.id, storage()); setEditorMenu(false); editorPicker.triggerRef.current?.focus(); }}>
                        {choice.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>

        <GitDiffPane cwd={cwd} chat={chat} head={status.head} running={running}>
          <div className="gitp-section-head">
            <label className="gitp-check">
              <input type="checkbox" checked={revision ? status.files.every(file => file.staged) : allPicked} disabled={!!revision || status.files.length === 0}
                aria-label={allPicked ? "Unpick all files" : "Pick all files"}
                onChange={() => setSelected(allPicked ? new Set() : new Set(status.files.filter((file) => file.kind !== "conflicted").map((file) => file.path)))} />
              <span>{revision ? "Staged files" : "Files to commit"}</span>
            </label>
            <span className="gitp-file-tools">
              {!revision && (
                <button type="button" className="gitp-btn gitp-copy-paths" aria-label="Copy selected paths" title="Copy selected paths"
                  disabled={copyable.length === 0} onClick={() => void copySelectedPaths()}>
                  Copy paths
                </button>
              )}
              <span className="gitp-count">{status.files.length}{status.truncated ? "+" : ""}</span>
            </span>
          </div>
          {!revision && copyFeedback !== null && (
            <p className={`gitp-result ${copyFeedback.ok ? "ok" : "warn"}`} role={copyFeedback.ok ? "status" : "alert"}>{copyFeedback.message}</p>
          )}
          {status.files.length === 0 ? <p className="gitp-note">No changes</p> : (
            <ul className="gitp-files">
              {status.files.map((file) => <FileRow key={file.path} file={file} locked={!!revision} picked={revision ? file.staged : selected.has(file.path)} open={open === file.path}
                onPick={() => setSelected((current) => { const next = new Set(current); if (next.has(file.path)) next.delete(file.path); else next.add(file.path); return next; })}
                onOpen={() => setOpen(open === file.path ? null : file.path)}
                diff={open === file.path ? diff : null} />)}
            </ul>
          )}
          {status.truncated && <p className="gitp-note">First 500 files</p>}
        </GitDiffPane>
        <ReviewDraft />
        <PullRequests cwd={cwd} />

        <section className="gitp-section gitp-commit" aria-label="Commit">
          <div className="gitp-section-head"><span>Commit message</span>
            {status.files.some(file => file.staged) && <button type="button" className="gitp-btn" disabled={busy !== null}
              title="Draft a message from staged files" onClick={async () => {
                setBusy("generate"); setResult(null);
                try {
                  const draft = await window.agenc.gitPanelGenerateMessage(cwd);
                  setMessage(draft.message); setRevision(draft.stagedRevision);
                } catch (error) { setResult({ ok: false, message: errorText(error) }); }
                finally { setBusy(null); }
              }}>{busy === "generate" ? "Generating" : "Draft from staged files"}</button>}
          </div>
          <textarea className="gitp-message" readOnly={busy === "generate"} aria-label="Commit message" rows={2} value={message} placeholder="Describe the change"
            onChange={(event) => { setMessage(event.target.value); }} />
          <div className="gitp-actions">
            <button type="button" className="gitp-btn gitp-primary" disabled={!canCommit}
              title="Commit without running hooks" onClick={() => void act("commit", () => window.agenc.gitPanelCommit({ cwd: status.root, paths: picked.map((file) => file.path), message, stagedRevision: revision }))}>
              {busy === "commit" ? "Committing" : revision ? "Commit staged" : picked.length === 0 ? "Commit" : `Commit ${picked.length} ${picked.length === 1 ? "file" : "files"}`}
            </button>
            {revision && <button type="button" className="gitp-btn" disabled={busy !== null}
              onClick={() => { setRevision(undefined); setMessage(""); }}>Use selected files</button>}
            {hasRemote && <><button type="button" className="gitp-btn" disabled={!push.enabled || busy !== null} title={push.reason}
              onClick={() => void act("push", () => window.agenc.gitPanelPush(status.root))}>
              {busy === "push" ? "Pushing" : "Push"}
            </button>
            <button type="button" className="gitp-btn" disabled={prBlocked !== null || busy !== null} title={prBlocked ?? undefined}
              onClick={() => void act("pr", () => window.agenc.gitPanelOpenPr(status.root))}>
              {busy === "pr" ? "Opening" : "Open pull request"}
            </button></>}
          </div>
          <div aria-live="polite">
            {result !== null && (
              <p className={`gitp-result ${result.ok ? "ok" : "warn"}`}>
                <span>{result.message}</span>
                {result.url !== undefined && <button type="button" className="gitp-link" onClick={() => onOpenUrl(result.url!)}>View it</button>}
              </p>
            )}
          </div>
        </section>

        {ourWorktrees.length > 0 && <section className="gitp-section" aria-label="Worktrees">
          <div className="gitp-section-head">
            <span>Worktrees</span>
            <span className="gitp-count">{ourWorktrees.length}</span>
          </div>
          <ul className="gitp-worktrees">
            {ourWorktrees.map((item) => (
              <li key={item.path} className={item.current ? "current" : ""} title={item.path}>
                <BranchIcon /><span>{worktreeName(item)}</span>{item.current && <span className="gitp-chip">this chat</span>}
              </li>
            ))}
          </ul>
          {cleanup === null ? (
            <button type="button" className="gitp-btn" disabled={busy !== null}
              onClick={() => { setBusy("cleanup"); void window.agenc.gitPanelCleanupPlan(status.root, keepFolders).then(setCleanup)
                .catch((error: unknown) => setResult({ ok: false, message: errorText(error) })).finally(() => setBusy(null)); }}>
              Clean up
            </button>
          ) : (
            <div className="gitp-cleanup">
              {cleanup.remove.length === 0 ? <p className="gitp-note">Nothing to clean up</p> : (
                <>
                  <p className="gitp-note">Remove worktrees and merged branches</p>
                  <ul>{cleanup.remove.map((item) => <li key={item.path}>{worktreeName(item)} <span className="gitp-dim">{cleanupReason(item)}</span></li>)}</ul>
                </>
              )}
              {cleanup.keep.length > 0 && (
                <>
                  <p className="gitp-note">Keep</p>
                  <ul>{cleanup.keep.map((item) => <li key={item.path}>{worktreeName(item)} <span className="gitp-dim">{cleanupReason(item)}</span></li>)}</ul>
                </>
              )}
              <div className="gitp-actions">
                {cleanup.remove.length > 0 && (
                  <button type="button" className="gitp-btn gitp-primary" disabled={busy !== null}
                    onClick={() => { setBusy("cleanup"); void window.agenc.gitPanelCleanup(status.root, keepFolders, cleanup.remove.map((item) => item.path)).then((done) => {
                      const parts = [`Removed ${done.removed.length} ${done.removed.length === 1 ? "worktree" : "worktrees"}.`];
                      if (done.branchesKept.length) parts.push(`Kept ${done.branchesKept.length} unmerged ${done.branchesKept.length === 1 ? "branch" : "branches"}.`);
                      if (done.failed.length) parts.push(`${done.failed.length} could not be removed.`);
                      setResult({ ok: done.failed.length === 0, message: parts.join(" ") });
                      setCleanup(null);
                    }).catch((error: unknown) => setResult({ ok: false, message: errorText(error) })).finally(() => { setBusy(null); void refresh(); }); }}>
                    Remove {cleanup.remove.length}
                  </button>
                )}
                <button type="button" className="gitp-btn" onClick={() => setCleanup(null)}>Cancel</button>
              </div>
            </div>
          )}
        </section>}
      </div>
    </aside>
  );
}

export function FileRow({ file, picked, locked, open, onPick, onOpen, diff }: {
  readonly file: GitChangedFile;
  readonly picked: boolean;
  readonly locked?: boolean;
  readonly open: boolean;
  readonly onPick: () => void;
  readonly onOpen: () => void;
  readonly diff: GitFileDiff | null;
}): ReactNode {
  const { folder, name } = splitPath(file.path);
  const patch = open && diff !== null && diff.diff ? filePatch(diff, file.path) : undefined;
  return (
    <li className={`gitp-file${open ? " open" : ""}`}>
      <div className="gitp-file-row">
        <input type="checkbox" checked={picked} disabled={locked || file.kind === "conflicted"} onChange={onPick} aria-label={`Pick ${file.path}`} />
        <button type="button" className="gitp-file-btn" aria-expanded={open} onClick={onOpen} title={file.from ? `${file.from} to ${file.path}` : file.path}>
          <span className="gitp-path"><span className="gitp-name">{name}</span>{folder && <span className="gitp-dim gitp-folder">{folder.replace(/\/$/, "")}</span>}</span>
          {file.staged && <span className="gitp-chip">staged</span>}
          <span className={`gitp-kind ${file.kind}`}>{changeLabel(file.kind)}</span>
          {file.added === null ? <span className="gitp-dim">binary</span> : <>
            <span className="gitp-added" aria-label={`${file.added} lines added`}>+{file.added}</span>
            <span className="gitp-removed" aria-label={`${file.removed} lines removed`}>−{file.removed}</span>
          </>}
        </button>
      </div>
      {open && (
        <div className="gitp-diff" role="region" aria-label={`Diff for ${file.path}`}>
          {diff === null ? <p className="gitp-note">Loading diff</p>
            : diff.binary ? <p className="gitp-note">Binary file</p>
            : patch ? <><DiffView patch={patch} scope="uncommitted" />{diff.truncated && <p className="gitp-note">Diff truncated</p>}</>
            : <p className="gitp-note">No diff</p>}
        </div>
      )}
    </li>
  );
}
