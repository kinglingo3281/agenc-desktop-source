import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { Routine, RoutineCapabilities, RoutineRun } from "../../../../shared/routines.js";
import { routineRunIsActive } from "../../../../shared/routines.js";
import { cleanIpcError } from "../../settingsData.js";
import { OverflowIcon, PencilIcon, TrashIcon } from "../ActionIcons.js";
import { Select } from "../Select.js";
import { RoutinesIcon } from "../RoutinesIcon.js";
import { RoutineDesktopToolsNote } from "./RoutineDesktopToolsNote.js";
import { RoutineHistoryIcon, RoutinePauseIcon, RoutineRunIcon, RoutineScheduleIcon, RoutineTemplateIcon } from "./RoutineTemplateIcon.js";
import { createInputFromDraft, draftForRoutine, inputFromDraft, modelKey, ROUTINE_TEMPLATES, routinePermissionLabel, routinePermissionOptions, SCHEDULE_PRESETS, type RoutineDraft, type RoutineDraftPermissionMode, type RoutineModelOption, type RoutineTemplate } from "./routineForm.js";
import "../../../routines.css";

const dateLabel = (value: string | null): string => value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "Not set";
const statusLabel = (run: RoutineRun): string => run.status === "waiting_permission" ? "Needs permission" : run.status.replaceAll("_", " ");
const scheduleLabel = (routine: Routine): string => {
  if (!routine.enabled) return "Paused";
  if (routine.schedule.kind === "manual") return "Runs manually";
  return routine.nextRunAt ? `Next: ${dateLabel(routine.nextRunAt)}` : "No upcoming run";
};
const enabledMenuItems = (menu: HTMLDivElement | null): HTMLButtonElement[] => Array.from(menu?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
  .filter(item => !item.disabled && !item.hasAttribute("disabled"));
export type RoutineEditorState = { routine?: Routine; draft: RoutineDraft; initial: string };

export function RoutinesPane({ cwd, models = [], defaultModel, outsideDefault, onChooseModel, notificationsEnabled, onOpenSession, initialEditor = null, onEditorChange, listRequest = 0 }: {
  readonly cwd: string;
  readonly models?: readonly RoutineModelOption[];
  readonly defaultModel?: Pick<RoutineModelOption, "provider" | "model"> | null;
  readonly outsideDefault?: boolean;
  readonly onChooseModel?: () => void;
  readonly notificationsEnabled: boolean;
  readonly onOpenSession: (routine: Routine, run: RoutineRun) => Promise<void>;
  readonly initialEditor?: RoutineEditorState | null;
  readonly onEditorChange?: (editor: RoutineEditorState | null) => void;
  /** Goes up each time the sidebar's Routines is pressed: an open history or form goes back to the list, as the heading's Routines does. */
  readonly listRequest?: number;
}) {
  const [capabilities, setCapabilities] = useState<RoutineCapabilities | null>(null);
  const [routines, setRoutines] = useState<readonly Routine[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const refreshEpoch = useRef(0);
  /** The newest refresh whose answer is on screen. Older answers that arrive later are dropped. */
  const refreshShown = useRef(0);
  /** The error a refresh put on screen, which a later successful refresh takes down again. */
  const refreshError = useRef("");
  const [request, setRequest] = useState("");
  const [editor, setEditor] = useState<RoutineEditorState | null>(initialEditor);
  const [tab, setTab] = useState<"behavior" | "notifications">("behavior");
  const [history, setHistory] = useState<Routine | null>(null);
  const [runs, setRuns] = useState<readonly RoutineRun[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyEpoch = useRef(0);
  /* Five buttons per row never lined up and turned the list into a wall of
     controls. One trigger opens the same actions as a menu instead. */
  const [rowMenu, setRowMenu] = useState<{ routine: Routine; top: number; right: number } | null>(null);
  const rowMenuRef = useRef<HTMLDivElement>(null);
  const rowMenuOpener = useRef<HTMLButtonElement | null>(null);
  const [confirmation, setConfirmation] = useState<{ kind: "delete"; routine: Routine } | { kind: "discard" } | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => { onEditorChange?.(editor); }, [editor, onEditorChange]);
  useLayoutEffect(() => {
    if (rowMenu) enabledMenuItems(rowMenuRef.current)[0]?.focus();
  }, [rowMenu]);

  const refresh = useCallback(async (): Promise<void> => {
    // Every routine.updated starts a new refresh. Waiting for the newest one to
    // answer kept "Loading routines…" up for as long as updates came faster
    // than Core answered, so the newest answer that arrives is shown instead.
    const epoch = ++refreshEpoch.current;
    try {
      const caps = await window.agenc.routineCapabilities();
      if (!caps.available || caps.version !== 1) throw Error("This Core does not support local routines. Update Core and retry.");
      const result = await window.agenc.routineList();
      if (epoch <= refreshShown.current) return;
      refreshShown.current = epoch;
      setCapabilities(caps); setRoutines(result.routines);
      const stale = refreshError.current;
      if (stale) { refreshError.current = ""; setError(current => current === stale ? "" : current); }
    } catch (cause) {
      if (epoch <= refreshShown.current) return;
      refreshShown.current = epoch;
      refreshError.current = cleanIpcError(cause);
      setError(refreshError.current);
    }
    setLoading(false);
  }, []);
  const refreshRuns = useCallback(async (id: string): Promise<void> => {
    const epoch = ++historyEpoch.current;
    setHistoryLoading(true);
    try {
      const result = await window.agenc.routineRuns({ id, limit: 50 });
      if (epoch === historyEpoch.current) setRuns(result.runs);
    } catch (cause) { if (epoch === historyEpoch.current) setError(cleanIpcError(cause)); }
    finally { if (epoch === historyEpoch.current) setHistoryLoading(false); }
  }, []);
  useEffect(() => {
    // Answers to refreshes started before this mount are not shown, and none after unmount.
    refreshShown.current = refreshEpoch.current;
    void refresh();
    return () => { refreshShown.current = Number.MAX_SAFE_INTEGER; };
  }, [refresh]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = window.agenc.onEvent(event => {
      if (event.kind !== "routine-updated") return;
      clearTimeout(timer);
      timer = setTimeout(() => { void refresh(); if (history) void refreshRuns(history.id); }, 100);
    });
    return () => { unsubscribe(); clearTimeout(timer); };
  }, [refresh, refreshRuns, history]);
  useEffect(() => {
    if (confirmation) dialogRef.current?.showModal();
    else dialogRef.current?.close();
  }, [confirmation]);
  useEffect(() => {
    if (!editor || JSON.stringify(editor.draft) === editor.initial) return;
    const prevent = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [editor]);

  const mutate = async (action: () => Promise<void>): Promise<void> => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(""); setNotice("");
    try { await action(); await refresh(); }
    catch (cause) { setError(cleanIpcError(cause)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const openRowMenu = (routine: Routine, opener: HTMLButtonElement): void => {
    rowMenuOpener.current = opener;
    const box = opener.getBoundingClientRect();
    setRowMenu({ routine, top: box.bottom + 4, right: window.innerWidth - box.right });
  };
  const closeRowMenu = (restoreFocus = false): void => {
    setRowMenu(null);
    if (restoreFocus) rowMenuOpener.current?.focus();
  };
  const onRowMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeRowMenu(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Down", "Up", "Home", "End"].includes(event.key)) return;
    const items = enabledMenuItems(rowMenuRef.current);
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const backwards = event.key === "ArrowUp" || event.key === "Up";
    const next = event.key === "Home" ? 0
      : event.key === "End" ? items.length - 1
      : current < 0 ? (backwards ? items.length - 1 : 0)
      : (current + (backwards ? -1 : 1) + items.length) % items.length;
    items[next]?.focus();
  };
  const openEditor = (routine?: Routine, template?: RoutineTemplate, instructions?: string): void => {
    const draft = draftForRoutine(cwd, routine, defaultModel);
    if (template) Object.assign(draft, { name: template.name, description: template.description, instructions: template.instructions, preset: template.preset });
    if (instructions) Object.assign(draft, { instructions: instructions.trim(), name: instructions.trim().split(/\n/)[0]!.slice(0, 72) });
    setEditor({ routine, draft, initial: JSON.stringify(draft) }); setTab("behavior"); setError(""); setNotice("");
  };
  const updateDraft = (patch: Partial<RoutineDraft>): void => setEditor(current => current ? { ...current, draft: { ...current.draft, ...patch } } : null);
  const closeEditor = (): void => {
    if (busy) return;
    if (editor && JSON.stringify(editor.draft) !== editor.initial) setConfirmation({ kind: "discard" });
    else setEditor(null);
  };
  const backToList = (): void => {
    if (editor) closeEditor();
    else { setHistory(null); historyEpoch.current++; }
  };
  const shownListRequest = useRef(listRequest);
  useEffect(() => {
    if (listRequest === shownListRequest.current) return;
    shownListRequest.current = listRequest;
    if (!busy && (editor || history)) backToList();
    // Only a new press acts; the form and history it reads are this render's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listRequest]);
  const save = (): void => { void mutate(async () => {
    if (!editor) return;
    // Picking Bypass is the trust decision, as it is for a session: Core runs a
    // Bypass routine only in a trusted folder. Failure stays quiet; the run
    // then says why it could not start.
    if (editor.draft.permissionMode === "bypassPermissions") await window.agenc.trustWorkspace(editor.draft.cwd).catch(() => false);
    const selected = editor.draft.modelChoice === "" ? { ...editor.draft, modelChoice } : editor.draft;
    if (editor.routine) await window.agenc.routineUpdate({ id: editor.routine.id, expectedUpdatedAt: editor.routine.updatedAt, patch: inputFromDraft(selected) });
    else await window.agenc.routineCreate(createInputFromDraft(selected));
    setNotice(editor.routine ? "Routine updated." : "Routine created."); setEditor(null); setRequest("");
  }); };
  const runRoutine = async (routine: Routine): Promise<boolean> => {
    let selected = routine;
    if (!routine.provider && !routine.model) {
      if (!defaultModel) {
        onChooseModel?.();
        return false;
      }
      // A routine saved with the old default has no provider or model. Give
      // Core the current pair before dispatch rather than race a config reload.
      const result = await window.agenc.routineUpdate({
        id: routine.id, expectedUpdatedAt: routine.updatedAt,
        patch: { provider: defaultModel.provider, model: defaultModel.model },
      });
      selected = result.routine;
    }
    await window.agenc.routineRun({ id: selected.id, expectedUpdatedAt: selected.updatedAt });
    return true;
  };
  const activeHistory = routines.find(item => item.id === history?.id) ?? history;
  const draft = editor?.draft;
  // The modes a user can pick for a session and the connected Core can run.
  const permissionOptions = routinePermissionOptions(capabilities?.permissionModes ?? ["default"]);
  const permission = permissionOptions.find(option => option.value === draft?.permissionMode) ?? permissionOptions[0];
  const modelChoice = draft?.modelChoice || (defaultModel ? modelKey(defaultModel.provider, defaultModel.model) : "");
  const modelOptions = models.map(item => ({ value: modelKey(item.provider, item.model), label: item.label }));
  if (!modelChoice && modelOptions.length > 0) modelOptions.unshift({ value: "", label: "Choose a model" });
  if (draft?.modelChoice && !modelOptions.some(item => item.value === draft.modelChoice)) {
    const [provider, model] = JSON.parse(draft.modelChoice) as [string, string];
    modelOptions.push({ value: draft.modelChoice, label: [model, provider].filter(Boolean).join(" · ") });
  }

  return <div className="routines-workspace">
    <header className="routines-header">
      <div className="routines-heading">{editor || history ? <><button type="button" disabled={busy} onClick={backToList}>Routines</button><span className="routines-muted">/ {editor ? editor.routine ? "Edit routine" : "New local routine" : "Run history"}</span></> : <h1>Routines</h1>}</div>
      {!editor && !history && <button className="routine-button" disabled={!capabilities || busy || routines.length >= capabilities.maxRoutines} onClick={() => openEditor()}>New routine <span aria-hidden="true">+</span></button>}
    </header>
    {error && <div className="routine-feedback routine-error" role="alert"><span>{error}</span><button className="routine-button" disabled={busy} onClick={() => { setError(""); void refresh(); }}>Retry</button></div>}
    {notice && <p className="routine-feedback" role="status">{notice}</p>}

    {draft && editor ? <section className="routine-editor" aria-label="Routine editor">
      <div className="routine-local-notice"><RoutinesIcon size={15} /><span>Local routines run while this computer is awake and Core is running.</span></div>
      <p className="routines-muted routine-note">A run can use Desktop browser, terminal and window tools when a Desktop window is available.</p>
      {window.agenc.platform === "win32" && <p className="routines-muted routine-note">Desktop controls for agents are unavailable on Windows. Routines can use Core tools.</p>}
      <fieldset disabled={busy} className="routine-fields">
        <label className="routine-field">Name <span className="routine-required">*</span><input autoFocus maxLength={120} value={draft.name} onChange={event => updateDraft({ name: event.target.value })} placeholder="daily-code-review" /></label>
        <label className="routine-field">Description <span className="routines-muted">optional</span><input maxLength={500} value={draft.description} onChange={event => updateDraft({ description: event.target.value })} placeholder="A short summary of what this routine does" /></label>
        <div className="routine-field"><label htmlFor="routine-instructions">Instructions <span className="routine-required">*</span></label>
          <div className="routine-composer"><textarea id="routine-instructions" value={draft.instructions} onChange={event => updateDraft({ instructions: event.target.value })} placeholder="What should AgenC do during each run?" rows={8} />
            <div className="routine-composer-controls">
              <span>{routinePermissionLabel(draft.permissionMode)}</span>
              {modelOptions.length > 0 && <Select ariaLabel="Routine model" value={modelChoice} options={modelOptions} onChange={modelChoice => updateDraft({ modelChoice })} />}
              {onChooseModel && (models.length === 0 || outsideDefault) && <span className="routine-model-note">
                {models.length === 0 ? "No models are available for routines." : "Routines use AgenC models."}
                <button type="button" className="routine-button" onClick={onChooseModel}>Choose a model</button>
              </span>}
            </div>
            <button className="routine-folder" type="button" title={draft.cwd || "Select a project folder"} onClick={() => { void mutate(async () => { const selected = await window.agenc.pickDirectory(); if (selected) updateDraft({ cwd: selected }); }); }}><span aria-hidden="true">⌑</span><span>{draft.cwd || "Select a project folder"}</span><span className="routines-muted">Change</span></button>
          </div>
        </div>
        <div className="routine-field"><span>Schedule</span><div className="routine-segments" role="group" aria-label="Schedule preset">{SCHEDULE_PRESETS.map(preset => <button type="button" key={preset} aria-pressed={draft.preset === preset} onClick={() => updateDraft({ preset })}>{preset}</button>)}</div>
          {draft.preset === "hourly" ? <label className="routine-schedule-controls">At minute <input type="number" min="0" max="59" aria-label="Minute of the hour" value={draft.minute} onChange={event => updateDraft({ minute: event.target.value })} /></label> : draft.preset === "custom" ? <label className="routine-field routine-cron">Cron expression<input aria-label="Cron expression" value={draft.cron} onChange={event => updateDraft({ cron: event.target.value })} spellCheck={false} /><small>minute · hour · day · month · weekday</small></label> : draft.preset !== "manual" ? <div className="routine-schedule-controls">{draft.preset === "weekly" && <Select ariaLabel="Day of week" value={draft.day} options={["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((label, index) => ({ label, value: String(index) }))} onChange={day => updateDraft({ day })} />}<label>At <input type="time" aria-label="Run time" value={draft.time} onChange={event => updateDraft({ time: event.target.value })} /></label></div> : null}
          <small>{draft.preset === "manual" ? "Runs only when you choose Run now." : `Timezone: ${capabilities?.timezone ?? "Core local time"}. Missed runs are not replayed while Core is offline.`}</small>
        </div>
        <div className="routine-options"><div className="routine-segments" role="tablist" aria-label="Routine options">{(["behavior", "notifications"] as const).map(value => <button key={value} type="button" role="tab" id={`routine-tab-${value}`} aria-controls={`routine-panel-${value}`} aria-selected={tab === value} tabIndex={tab === value ? 0 : -1} onKeyDown={event => { if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) { event.preventDefault(); const next = event.key === "Home" ? "behavior" : event.key === "End" ? "notifications" : tab === "behavior" ? "notifications" : "behavior"; setTab(next); document.getElementById(`routine-tab-${next}`)?.focus(); } }} onClick={() => setTab(value)}>{value}</button>)}</div>
          <div role="tabpanel" id={`routine-panel-${tab}`} aria-labelledby={`routine-tab-${tab}`}>
            {tab === "behavior" ? <>{/* The modes a session could use, described as a scheduled run with nobody
    attached experiences them: nothing can ask for approval, so whatever
    the mode would ask about is refused and the run says so in its report. */}
<div className="routine-setting"><div><span>Permissions</span><small>{permission?.description}</small></div>{permissionOptions.length > 1 ? <Select ariaLabel="Routine permissions" value={draft.permissionMode} options={permissionOptions.map(option => ({ value: option.value, label: option.label }))} onChange={permissionMode => updateDraft({ permissionMode: permissionMode as RoutineDraftPermissionMode })} /> : <span className="routines-muted">Read-only</span>}</div><label className="routine-setting"><div><span>Enabled</span><small>Paused routines do not start scheduled runs.</small></div><input className="routine-toggle" type="checkbox" role="switch" checked={draft.enabled} onChange={event => updateDraft({ enabled: event.target.checked })} /></label><p className="routines-muted routine-note">Uses Core’s configured tools and plugins. Each run starts a fresh session in the selected folder.</p></> : <><label className="routine-setting"><div><span>Notify when a run finishes</span><small>Show a desktop notification when AgenC is in the background.</small></div><input className="routine-toggle" type="checkbox" role="switch" checked={draft.notifyOnCompletion} onChange={event => updateDraft({ notifyOnCompletion: event.target.checked })} /></label>{!notificationsEnabled && <p className="routines-muted routine-note">Desktop notifications are off in Settings. Enable them there to receive routine alerts.</p>}</>}
          </div>
        </div>
      </fieldset>
      <footer className="routine-form-actions"><button className="routine-button" disabled={busy} onClick={closeEditor}>Cancel</button><button className="routine-button routine-button-primary" disabled={busy || !capabilities || !draft.name.trim() || !draft.instructions.trim() || !draft.cwd || !modelChoice} onClick={save}>{busy ? "Saving…" : editor.routine ? "Save changes" : "Create"}</button></footer>
    </section> : history && activeHistory ? <section className="routine-history" aria-label="Run history"><div className="routine-section-title"><div><h2>{activeHistory.name}</h2><p className="routines-muted">{scheduleLabel(activeHistory)}</p></div><button className="routine-button" disabled={busy || routineRunIsActive(activeHistory.lastRun?.status ?? "")} onClick={() => { void mutate(async () => { if (await runRoutine(activeHistory)) await refreshRuns(activeHistory.id); }); }}>Run now</button></div>
      {historyLoading && <p className="routines-muted" role="status">Loading history…</p>}
      {!historyLoading && runs.length === 0 && <div className="routine-empty"><RoutinesIcon size={25} /><p>No runs yet.</p></div>}
      {runs.map(run => <article className="routine-run" key={run.id}><div><span className={`routine-status routine-status-${run.status}`}>{statusLabel(run)}</span><p>{dateLabel(run.startedAt)} <span className="routines-muted">· {run.trigger === "manual" ? "Manual" : "Scheduled"}</span></p>{run.finishedAt && <small className="routines-muted">Finished {dateLabel(run.finishedAt)}</small>}<RoutineDesktopToolsNote run={run} />{run.error && <p className="routine-error-text">{run.error}</p>}</div><div className="routine-actions">{run.sessionId && <button className="routine-button" disabled={busy} onClick={() => { void mutate(() => onOpenSession(activeHistory, run)); }}>{run.status === "waiting_permission" ? "Review request" : "Open session"}</button>}{routineRunIsActive(run.status) && <button className="routine-button" disabled={busy} onClick={() => { void mutate(async () => { await window.agenc.routineCancel({ id: activeHistory.id, runId: run.id }); await refreshRuns(activeHistory.id); }); }}>Cancel run</button>}</div></article>)}
    </section> : <>
      <p className="routines-subtitle">Set up tasks to run on your schedule, or start them anytime.</p>
      <section className="routine-drafter" aria-label="Draft a routine"><label className="sr-only" htmlFor="routine-request">What do you want automated?</label><textarea id="routine-request" rows={2} value={request} onChange={event => setRequest(event.target.value)} placeholder="What do you want automated?" /><div className="routine-draft-footer"><div className="routine-suggestions">{["Summarize recent commits every weekday", "Review open PRs each morning", "Check dependencies every Monday"].map(text => <button key={text} onClick={() => setRequest(text)}>{text}</button>)}</div><button className="routine-button routine-button-primary" disabled={!request.trim() || !capabilities || busy} onClick={() => openEditor(undefined, undefined, request)}>Draft routine</button></div></section>
      {loading ? <div className="routine-empty" role="status">Loading routines…</div> : routines.length === 0 ? (capabilities ? null : <div className="routine-empty"><RoutinesIcon size={25} /><p>Routines need a compatible, connected Core.</p></div>) : <section className="routine-list" aria-label="Your routines">{routines.map(routine => <article className="routine-card" key={routine.id} title={routine.description || undefined}><div className="routine-card-main"><button className="routine-title-button" onClick={() => { setHistory(routine); setRuns([]); void refreshRuns(routine.id); }}><RoutinesIcon size={17} /><h2>{routine.name}</h2></button><small>{scheduleLabel(routine)} · <span className="routine-mode" title="Permission mode of scheduled runs">{routinePermissionLabel(routine.permissionMode)}</span>{routine.lastRun && <> · <span className={`routine-status-${routine.lastRun.status}`}>{statusLabel(routine.lastRun)}</span></>}</small></div><button className="routine-row-menu-btn" type="button" aria-haspopup="menu" aria-expanded={rowMenu?.routine.id === routine.id} aria-label={`Options for ${routine.name}`} disabled={busy} onClick={event => openRowMenu(routine, event.currentTarget)} onKeyDown={event => { if (["Enter", " ", "ArrowDown", "Down", "ArrowUp", "Up"].includes(event.key)) { event.preventDefault(); openRowMenu(routine, event.currentTarget); } }}><OverflowIcon /></button></article>)}</section>}
      <section className="routine-templates" aria-label="Routine templates">
        <h2>Or start from a template</h2>
        <div className="routine-template-grid">{ROUTINE_TEMPLATES.map(template => <button className="routine-template" key={template.name} disabled={!capabilities || busy} onClick={() => openEditor(undefined, template)}>
          <span className="routine-template-title"><RoutineTemplateIcon name={template.icon} />{template.name}</span>
          <span>{template.description}</span>
          <small><RoutineScheduleIcon manual={template.preset === "manual"} />{template.preset === "manual" ? "Runs manually" : template.preset === "weekdays" ? "Weekdays at 09:00" : template.preset === "weekly" ? "Mondays at 09:00" : "Daily at 09:00"}</small>
        </button>)}</div>
        <p className="routine-note routines-muted">Scheduled times use {capabilities?.timezone ?? "Core’s timezone"}. Review the instructions and folder before creating.</p>
      </section>
    </>}
    {rowMenu && createPortal(<>
      <div className="routine-row-menu-scrim" onPointerDown={() => closeRowMenu()} />
      <div className="session-menu session-actions-menu routine-row-menu" role="menu" aria-label={`Options for ${rowMenu.routine.name}`}
        ref={rowMenuRef}
        style={{ position: "fixed", top: rowMenu.top, right: rowMenu.right }}
        onKeyDown={onRowMenuKeyDown}>
        {([
          [<RoutineRunIcon key="i" />, "Run now", () => { void mutate(async () => { if (await runRoutine(rowMenu.routine)) setNotice("Run started. Open History to follow its progress."); }); }, routineRunIsActive(rowMenu.routine.lastRun?.status ?? "")],
          [<PencilIcon key="i" />, "Edit", () => openEditor(rowMenu.routine), false],
          [rowMenu.routine.enabled ? <RoutinePauseIcon key="i" /> : <RoutineRunIcon key="i" />, rowMenu.routine.enabled ? "Pause" : "Resume", () => { void mutate(async () => { await window.agenc.routineUpdate({ id: rowMenu.routine.id, expectedUpdatedAt: rowMenu.routine.updatedAt, patch: { enabled: !rowMenu.routine.enabled } }); }); }, false],
          [<RoutineHistoryIcon key="i" />, "History", () => { setHistory(rowMenu.routine); setRuns([]); void refreshRuns(rowMenu.routine.id); }, false],
        ] as const).map(([icon, label, run, disabled]) => <button key={label} className="cwd-menu-item session-menu-action" type="button" role="menuitem" disabled={busy || disabled} onClick={() => { closeRowMenu(); run(); }}>{icon}<span>{label}</span></button>)}
        <button className="cwd-menu-item session-menu-action routine-delete" type="button" role="menuitem"
          disabled={busy || routineRunIsActive(rowMenu.routine.lastRun?.status ?? "")}
          onClick={() => { const routine = rowMenu.routine; setRowMenu(null); setConfirmation({ kind: "delete", routine }); }}><TrashIcon /><span>Delete</span></button>
      </div></>, document.body)}
    <dialog className="routine-confirm" ref={dialogRef} aria-labelledby="routine-confirm-title" onCancel={event => { event.preventDefault(); if (!busy) setConfirmation(null); }} onClick={event => { if (event.target === event.currentTarget && !busy) { const rect = event.currentTarget.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) setConfirmation(null); } }}>
      <h2 id="routine-confirm-title">{confirmation?.kind === "delete" ? "Delete routine?" : "Discard changes?"}</h2><p>{confirmation?.kind === "delete" ? `“${confirmation.routine.name}” and its run history will be removed. Session transcripts are kept.` : "Your unsaved changes will be lost."}</p><div className="routine-form-actions"><button autoFocus className="routine-button" disabled={busy} onClick={() => setConfirmation(null)}>Keep {confirmation?.kind === "delete" ? "routine" : "editing"}</button><button className="routine-button routine-delete" disabled={busy} onClick={() => { if (confirmation?.kind === "delete") { const routine = confirmation.routine; void mutate(async () => { await window.agenc.routineDelete({ id: routine.id, expectedUpdatedAt: routine.updatedAt }); setConfirmation(null); }); } else { setEditor(null); setConfirmation(null); } }}>{confirmation?.kind === "delete" ? "Delete" : "Discard"}</button></div>
    </dialog>
  </div>;
}
