import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { TelegramAgentStatus } from "../../../../shared/connections.js";
import { connectionErrorMessage } from "../../../../shared/connections.js";
import { useBrowserSuspension } from "../../useBrowserSuspension.js";
import { Select } from "../Select.js";
import { PROVIDER_CATALOG } from "../../providerCatalog.js";
import { spellOutHidden } from "../../../../shared/exactText.js";
import { modelsForProvider } from "../../modelCatalog.js";
import closeAsset from "./assets/telegram-close.svg";
import telegramMark from "./assets/telegram-mark.svg";
import "./telegram-agents.css";

type Mode = "detail" | "new" | "replace" | "remove" | "relink";
interface Fields { name: string; instructions: string; workspacePath: string; provider: string; model: string }
const emptyFields = (projectCwd: string | null): Fields => ({ name: "", instructions: "", workspacePath: projectCwd ?? "", provider: "", model: "" });
const fieldsFor = (agent: TelegramAgentStatus): Fields => ({ name: agent.name, instructions: agent.instructions, workspacePath: agent.workspacePath, provider: agent.provider ?? "", model: agent.model ?? "" });
const stateLabel: Record<TelegramAgentStatus["state"], string> = {
  unlinked: "Needs linking", linking: "Linking account", awaiting_confirmation: "Confirm account", stopped: "Stopped",
  connecting: "Connecting", running: "Running", error: "Needs attention",
};
function publicError(cause: unknown): string {
  const text = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  if (/TELEGRAM_AGENTS_UNAVAILABLE|does not support|not a function/iu.test(text)) return "This Core version does not support Telegram agents. Update Core, then retry.";
  const code = text.match(/TELEGRAM_[A-Z_]+/u)?.[0];
  return code ? connectionErrorMessage(code) ?? "The Telegram request could not be completed." : "The Telegram request could not be completed. Check Core and try again.";
}
function telegramUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.hostname !== "t.me" || url.port || url.username || url.password || url.hash || !/^\/[A-Za-z0-9_]{5,32}$/u.test(url.pathname)) return null;
    if ([...url.searchParams.keys()].some(key => key !== "start")) return null;
    return url.href;
  } catch { return null; }
}
function qrImage(value: string | undefined): string | null {
  return value && value.length < 256_000 && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u.test(value) ? value : null;
}

export function TelegramAgentsDialog({ projectCwd, onClose, onOpenSettings }: {
  projectCwd: string | null; onClose: () => void; onOpenSettings?: () => void;
}): ReactNode {
  const dialogRef = useRef<HTMLDialogElement>(null), menuRef = useRef<HTMLDivElement>(null);
  const outsidePress = useRef(false), mounted = useRef(true), flight = useRef(false), mutation = useRef(false), revision = useRef(0);
  const pollError = useRef<string | null>(null);
  const [agents, setAgents] = useState<TelegramAgentStatus[]>([]), [selectedId, setSelectedId] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("detail"), [menu, setMenu] = useState(false);
  const [fields, setFields] = useState<Fields>(() => emptyFields(projectCwd)), [dirty, setDirty] = useState(false), [token, setToken] = useState("");
  const [busy, setBusy] = useState(false), [available, setAvailable] = useState(false), [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null), [now, setNow] = useState(Date.now());
  const [openaiAuthMode, setOpenaiAuthMode] = useState<"chatgpt" | "apiKey" | null>(null);
  const [openaiAuthModeKnown, setOpenaiAuthModeKnown] = useState(false);
  useEffect(() => {
    if (fields.provider !== "openai") return;
    let active = true;
    setOpenaiAuthModeKnown(false);
    void window.agenc.openaiAuthMode().then(mode => {
      if (active) { setOpenaiAuthMode(mode); setOpenaiAuthModeKnown(true); }
    }).catch(() => {});
    return () => { active = false; };
  }, [fields.provider]);
  const chatgptOnly = fields.provider === "openai" && openaiAuthMode === "chatgpt";
  const authPending = fields.provider === "openai" && !openaiAuthModeKnown;
  const incompatibleModel = chatgptOnly && modelsForProvider("openai").some(model => model.model === fields.model.trim() && model.chatgpt !== true);
  const invalidSelection = authPending || incompatibleModel || !PROVIDER_CATALOG.some(provider => provider.id === fields.provider);
  const modelOptions = authPending ? [] : modelsForProvider(fields.provider, { chatgptOnly });
  const selected = agents.find(agent => agent.agentId === selectedId) ?? null;
  const pairing = selected?.pairing ?? null;
  const expired = !!pairing && (!Number.isFinite(Date.parse(pairing.expiresAt)) || Date.parse(pairing.expiresAt) <= now);
  const pairedUrl = pairing && !expired ? telegramUrl(pairing.url) : null;
  const pairedQr = pairing && pairedUrl ? qrImage(pairing.qrDataUrl) : null;
  useBrowserSuspension(true);
  useLayoutEffect(() => {
    const dialog = dialogRef.current, trigger = document.activeElement;
    dialog?.showModal();
    return () => { dialog?.close(); if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (!selected) return;
    setFields(fieldsFor(selected)); setDirty(false); setToken(""); setMode("detail"); setMenu(false); setNotice(null);
    // Selection is the editor identity; polling must never overwrite unsaved role text.
  }, [selectedId]);
  useEffect(() => { if (mode === "detail" && !dirty && selected) setFields(fieldsFor(selected)); },
    [selectedId, selected?.name, selected?.instructions, selected?.workspacePath, selected?.provider, selected?.model, mode, dirty]);
  const accept = useCallback((agent: TelegramAgentStatus): void => {
    if (!mounted.current) return;
    setAgents(current => current.some(value => value.agentId === agent.agentId)
      ? current.map(value => value.agentId === agent.agentId ? agent : value) : [...current, agent]);
  }, []);
  const refresh = useCallback(async (): Promise<void> => {
    if (flight.current || mutation.current) return;
    flight.current = true; const current = revision.current;
    try {
      const capabilities = await window.agenc.telegramCapabilities();
      if (!capabilities.providerSelection || Number(capabilities.contractVersion) < 2 || !("multiAgent" in capabilities) || !capabilities.multiAgent) throw Error("TELEGRAM_AGENTS_UNAVAILABLE");
      const result = await window.agenc.telegramAgentsList();
      if (mounted.current && current === revision.current) {
        setAgents(result.agents); setAvailable(true); setLoaded(true);
        const previous = pollError.current; pollError.current = null; setError(value => value === previous ? null : value);
        setSelectedId(previous => previous && result.agents.some(agent => agent.agentId === previous) ? previous : result.agents[0]?.agentId ?? null);
      }
    } catch (cause) { if (mounted.current && current === revision.current) { pollError.current = publicError(cause); setError(pollError.current); setAvailable(false); setLoaded(true); } }
    finally { flight.current = false; }
  }, []);
  useEffect(() => {
    mounted.current = true;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const poll = async (): Promise<void> => { await refresh(); if (!stopped) timer = setTimeout(() => { void poll(); }, 2500); };
    void poll();
    return () => { stopped = true; mounted.current = false; revision.current += 1; clearTimeout(timer); };
  }, [refresh]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer);
  }, [pairing?.challengeId]);
  useEffect(() => {
    if (!menu) return;
    const close = (event: PointerEvent): void => { if (event.target instanceof Node && !menuRef.current?.contains(event.target)) setMenu(false); };
    document.addEventListener("pointerdown", close); return () => document.removeEventListener("pointerdown", close);
  }, [menu]);
  const act = async (operation: () => Promise<void>, success?: string): Promise<void> => {
    if (mutation.current) return;
    mutation.current = true; revision.current += 1; setBusy(true); setError(null); setNotice(null); setMenu(false);
    try { await operation(); if (mounted.current && success) setNotice(success); }
    catch (cause) { if (mounted.current) setError(publicError(cause)); }
    finally { mutation.current = false; if (mounted.current) setBusy(false); }
  };
  const beginPair = async (agent: TelegramAgentStatus): Promise<void> => {
    const result = await window.agenc.telegramAgentsPairBegin({ agentId: agent.agentId });
    accept({ ...agent, enabled: false, state: "linking", ownerUserId: null, ownerUsername: null,
      pairing: { challengeId: result.challengeId, url: result.url, qrDataUrl: result.qrDataUrl, expiresAt: result.expiresAt, candidate: null } });
    if (mounted.current) { setMode("detail"); setNow(Date.now()); }
  };
  const close = (): void => { setToken(""); setMenu(false); onClose(); };
  const select = (agent: TelegramAgentStatus): void => {
    if (mutation.current || agent.agentId === selectedId && mode === "detail") return;
    if (dirty || token) { setError("Save or discard your changes before switching agents."); return; }
    setSelectedId(agent.agentId); setFields(fieldsFor(agent)); setMode("detail"); setMenu(false); setError(null); setNotice(null); setToken("");
  };
  const create = (): void => {
    if (mutation.current) return;
    if (dirty || token) { setError("Save or discard your changes before creating another agent."); return; }
    setMode("new"); setFields(emptyFields(projectCwd)); setToken(""); setMenu(false); setError(null); setNotice(null); setDirty(false);
  };
  // Nothing to browse means nothing to show, so the form takes the place of the
  // empty screen. This re-arms rather than running once: cancelling the form or
  // removing the last agent lands back here with nothing to browse either.
  useEffect(() => {
    if (!loaded || agents.length || mode !== "detail" || busy) return;
    create();
  }, [loaded, agents.length, mode, busy]);
  // With no agents there is nothing to go back to, so Cancel leaves the dialog
  // rather than returning to a screen that has nothing on it.
  const discard = (): void => {
    if (!agents.length) { close(); return; }
    setToken(""); setDirty(false); setFields(selected ? fieldsFor(selected) : emptyFields(projectCwd)); setMode("detail"); setError(null);
  };
  const field = (key: keyof Fields, value: string): void => { setFields(previous => ({ ...previous, [key]: value })); setDirty(true); };
  const chooseFolder = (): void => { void act(async () => { const path = await window.agenc.pickDirectory(); if (path && mounted.current) field("workspacePath", path); }); };
  const open = (url: string | null): void => { if (url) void act(async () => { await window.agenc.openExternal(url); }); };
  const outside = (event: { target: EventTarget; clientX: number; clientY: number }): boolean => {
    const dialog = dialogRef.current; if (!dialog || event.target !== dialog) return false;
    const rect = dialog.getBoundingClientRect(); return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
  };
  // Each setting is its own card: what it is on the left, the control on the
  // right, matching the panels the connect dialog uses.
  const renderFields = (disabled: boolean): ReactNode => <div className="telegram-fields">
    <div className="telegram-card">
      <div className="telegram-card-copy"><h4>Name</h4><p>Shown in the agent list and in Telegram.</p></div>
      <input aria-label="Agent name" value={fields.name} onChange={event => field("name", event.target.value)} disabled={disabled} maxLength={80} required placeholder="Code assistant" />
    </div>
    <div className="telegram-card">
      <div className="telegram-card-copy"><h4>Workspace access</h4><p>This agent can use this folder.</p></div>
      <button type="button" disabled={disabled} onClick={chooseFolder} title={fields.workspacePath || "Choose a project folder"}>{fields.workspacePath ? fields.workspacePath.split(/[\\/]/u).filter(Boolean).at(-1) : "Choose folder"}</button>
    </div>
    <fieldset className="telegram-card telegram-provider" disabled={disabled}>
      <div className="telegram-card-copy"><h4>Provider</h4><p>Uses the credential connected in AgenC Settings.</p></div>
      <Select ariaLabel="Agent provider" value={fields.provider} options={[{ value: "", label: "Choose provider" }, ...PROVIDER_CATALOG.map(provider => ({ value: provider.id, label: provider.name }))]}
        onChange={provider => { setFields(previous => ({ ...previous, provider, model: "" })); setDirty(true); }} />
    </fieldset>
    <fieldset className="telegram-card telegram-provider" disabled={disabled || !fields.provider}>
      <div className="telegram-card-copy"><h4>Model</h4><p>Choose a model or enter its ID.</p></div>
      <div className="telegram-card-control"><Select ariaLabel="Agent model" value={fields.model} options={[{ value: "", label: "Choose model" }, ...modelOptions.map(model => ({ value: model.model, label: model.label })), ...(fields.model && !incompatibleModel && !authPending && !modelOptions.some(model => model.model === fields.model) ? [{ value: fields.model, label: fields.model }] : [])]} onChange={model => field("model", model)} />
      <input aria-label="Model ID" disabled={disabled || !fields.provider} value={fields.model} onChange={event => field("model", event.target.value)} maxLength={256} placeholder="Model ID" /></div>
    </fieldset>
    {incompatibleModel && <p className="telegram-feedback" role="alert">This model requires an OpenAI API key. Choose a ChatGPT model or change authentication in Settings.</p>}
    <div className="telegram-card is-stacked telegram-instructions">
      <div className="telegram-card-copy"><h4>Instructions</h4><p>What this agent should do when it is messaged.</p></div>
      <textarea aria-label="Instructions" value={fields.instructions} onChange={event => field("instructions", event.target.value)} disabled={disabled} maxLength={4000} rows={5} placeholder="What should this agent do?" />
    </div>
  </div>;
  return createPortal(<dialog ref={dialogRef} className="telegram-agents-dialog" aria-labelledby="telegram-agents-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onPointerDown={event => { outsidePress.current = outside(event); }} onClick={event => { if (outsidePress.current && outside(event)) close(); outsidePress.current = false; }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape" && menu) { event.preventDefault(); setMenu(false); menuRef.current?.querySelector<HTMLButtonElement>("button")?.focus(); }
      if (event.key !== "Tab" || event.defaultPrevented) return;
      const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href],[tabindex="0"]')].filter(node => node.getClientRects().length > 0);
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (!items.length) { event.preventDefault(); return; }
      if (index < 0 || (event.shiftKey ? index === 0 : index === items.length - 1)) { event.preventDefault(); items[event.shiftKey ? items.length - 1 : 0]?.focus(); }
    }}>
    <header className="telegram-agents-header">
      <h2 id="telegram-agents-title">Telegram agents</h2>
      <button type="button" className="telegram-close" aria-label="Close Telegram agents" onClick={close} autoFocus><img src={closeAsset} width="16" height="16" alt="" /></button></header>
    <div className="telegram-manager-body">
      <aside className="telegram-agent-sidebar" aria-label="Telegram agents"><button type="button" className="telegram-new" disabled={busy || !available} onClick={create}>+ New agent</button>
        <p className="telegram-eyebrow">Agents · {agents.length}</p>
        <div className="telegram-agent-list">{agents.map(agent => <button type="button" key={agent.agentId} aria-pressed={agent.agentId === selectedId && mode !== "new"} aria-label={`${agent.name}, ${stateLabel[agent.state]}`} disabled={busy} onClick={() => select(agent)}>
          <img src={telegramMark} width="22" height="22" alt="" />
          <span className="telegram-agent-copy"><span>{agent.name}</span><small>Telegram</small></span>
          <i className={`telegram-agent-dot is-${agent.state}`} aria-hidden="true" /></button>)}
          {mode === "new" && <button type="button" aria-pressed="true" className="telegram-draft" disabled>
            <img src={telegramMark} width="22" height="22" alt="" />
            <span className="telegram-agent-copy"><span>New agent</span><small>Draft</small></span>
            <i className="telegram-agent-dot" aria-hidden="true" /></button>}</div>
        <footer className="telegram-sidebar-footer">
          {onOpenSettings && <button type="button" className="telegram-settings-link" onClick={() => { close(); onOpenSettings(); }}>Settings <span aria-hidden="true">↗</span></button>}
          <p className="telegram-online-hint">Keep this computer online and AgenC open. After restarting AgenC, start the agent again.</p>
        </footer>
      </aside>
      <main className="telegram-agent-detail" aria-busy={busy}>
        {error && <div className="telegram-feedback" role="alert"><p>{error}</p>{!available && <button type="button" disabled={busy} onClick={() => { setError(null); void refresh(); }}>Retry</button>}</div>}
        {notice && <p className="telegram-feedback" role="status">{notice}</p>}
        {mode === "new" ? <form className="telegram-setup" onSubmit={event => { event.preventDefault(); if (!available || !fields.name.trim() || !fields.workspacePath || invalidSelection || !fields.provider || !fields.model.trim() || !token.trim()) return; void act(async () => {
          const submittedToken = token.trim(); setToken("");
          const agent = await window.agenc.telegramAgentsCreate({ ...fields, name: fields.name.trim(), token: submittedToken });
          accept(agent); if (!mounted.current) return; setSelectedId(agent.agentId); setFields(fieldsFor(agent)); setDirty(false); setMode("detail");
          await beginPair(agent);
        }); }}><span className="telegram-eyebrow">Step 1 of 2 · Connect agent</span><h3>New agent</h3>
          <p>Paste your token from BotFather.</p>
          {renderFields(busy)}
          <div className="telegram-card">
            <div className="telegram-card-copy"><h4>BotFather token</h4><p>Stored securely on this computer.</p></div>
            <div className="telegram-card-control"><input aria-label="BotFather token" type="password" value={token} onChange={event => setToken(event.target.value)} autoComplete="new-password" spellCheck={false} maxLength={512} disabled={busy} required />
              <button type="button" disabled={busy} onClick={() => open("https://t.me/BotFather")}>Open BotFather</button></div>
          </div>
          <div className="telegram-actions is-end"><button type="button" disabled={busy} onClick={discard}>Cancel</button><button type="submit" className="is-primary" disabled={busy || !available || !fields.name.trim() || !fields.workspacePath || invalidSelection || !fields.provider || !fields.model.trim() || !token.trim()}>Continue</button></div>
        </form> : selected ? <>
          <div className="telegram-agent-identity"><img src={telegramMark} width="40" height="40" alt="" /><div><h3>{selected.name}</h3>
            <p className={`telegram-agent-state is-${selected.state}`}><i aria-hidden="true" />{selected.username ? `@${selected.username} · ` : ""}{stateLabel[selected.state]}</p></div>
            <button type="button" role="switch" className="telegram-run-switch" aria-checked={selected.enabled}
              aria-label={selected.enabled ? "Stop agent" : "Start agent"} title={selected.enabled ? "Stop to edit. Core tasks keep running." : "Stopping leaves Core tasks running."}
              disabled={busy || !available || dirty || !selected.ownerUserId || (!selected.enabled && (invalidSelection || !fields.model.trim()))}
              onClick={() => void act(async () => { accept(await (selected.enabled ? window.agenc.telegramAgentsStop({ agentId: selected.agentId }) : window.agenc.telegramAgentsStart({ agentId: selected.agentId }))); })}><span aria-hidden="true" /></button>
            <div className="telegram-manage" ref={menuRef}><button type="button" aria-haspopup="menu" aria-expanded={menu} disabled={busy} onClick={() => setMenu(value => !value)}>Manage</button>
              {menu && <div className="telegram-manage-menu" role="menu">{([ ["replace", "Replace token"], ["relink", "Relink account"], ["remove", "Remove agent"] ] as const).map(([next, label]) => <button role="menuitem" type="button" key={next} onClick={() => {
                if (dirty) { setError("Save or discard your changes first."); setMenu(false); return; }
                setMode(next); setToken(""); setMenu(false); setError(null); setNotice(null);
              }}>{label}</button>)}</div>}
            </div>
          </div>
          {mode === "remove" ? <section className="telegram-confirm" aria-label="Remove agent confirmation"><h3>Remove {selected.name}?</h3><p>This disconnects Telegram and removes the saved token and account link from this computer. Active Core tasks keep running.</p><p>Your Telegram account is not deleted.</p><div className="telegram-actions"><button type="button" disabled={busy} onClick={discard}>Cancel</button><button type="button" disabled={busy} onClick={() => void act(async () => {
            await window.agenc.telegramAgentsRemove({ agentId: selected.agentId });
            if (mounted.current) { setAgents(current => current.filter(agent => agent.agentId !== selected.agentId)); setSelectedId(agents.find(agent => agent.agentId !== selected.agentId)?.agentId ?? null); setMode("detail"); }
          }, "Agent removed from this computer.")}>Remove agent</button></div></section>
          : mode === "replace" ? <form className="telegram-confirm" onSubmit={event => { event.preventDefault(); if (!token.trim()) return; void act(async () => {
            const submittedToken = token.trim(); setToken(""); const agent = await window.agenc.telegramAgentsUpdate({ agentId: selected.agentId, token: submittedToken }); accept(agent); if (mounted.current) setMode("detail");
          }, "Token replaced. Link your account again before starting."); }}><h3>Replace token</h3><p>This stops Telegram access and requires a new account link. Active Core tasks keep running.</p><label>New BotFather token<input type="password" autoComplete="new-password" spellCheck={false} value={token} onChange={event => setToken(event.target.value)} maxLength={512} disabled={busy} required /></label><div className="telegram-actions"><button type="button" disabled={busy} onClick={discard}>Cancel</button><button type="submit" disabled={busy || !token.trim()}>Replace token</button></div></form>
          : mode === "relink" ? <section className="telegram-confirm" aria-label="Relink account confirmation"><h3>Link a different account?</h3><p>This disconnects the current account. Only the account you confirm locally can use this agent afterward.</p><div className="telegram-actions"><button type="button" disabled={busy} onClick={discard}>Cancel</button><button type="button" disabled={busy} onClick={() => void act(() => beginPair(selected))}>Create account link</button></div></section>
          : pairing ? <section className="telegram-account-setup"><span className="telegram-eyebrow">Step 2 of 2 · Link account</span>
            <h3>{expired ? "This account link expired" : pairing.candidate ? "Is this your Telegram account?" : "Link your Telegram account"}</h3>
            {expired ? <p>Create a new one-time link to continue. The previous link can no longer be confirmed.</p>
              : pairing.candidate ? <><p>Only confirm an account you recognize. It will be the only private account with access.</p><div className="telegram-candidate"><strong>{spellOutHidden(pairing.candidate.displayName)}</strong><p>{pairing.candidate.username ? `@${pairing.candidate.username} · ` : ""}Account ID {pairing.candidate.userId}</p></div></>
              : <><p>Open your agent in Telegram and tap Start, then confirm the account here.</p><div className="telegram-pairing">{pairedQr && <img src={pairedQr} width="120" height="120" alt="Scan to open this one-time Telegram account link" />}<div><strong>Waiting for your account…</strong><small>Expires in {Math.max(0, Math.ceil((Date.parse(pairing.expiresAt) - now) / 1000))} seconds</small><div className="telegram-actions"><button type="button" disabled={busy || !pairedUrl} onClick={() => open(pairedUrl)}>Open Telegram</button><button type="button" disabled={busy || !pairedUrl} onClick={() => void act(async () => { if (pairedUrl) await window.agenc.clipboardWrite(pairedUrl); }, "Account link copied.")}>Copy link</button></div></div></div></>}
            <div className="telegram-actions"><button type="button" disabled={busy} onClick={() => void act(async () => { accept(await window.agenc.telegramAgentsPairCancel({ agentId: selected.agentId, challengeId: pairing.challengeId })); }, "Account link cancelled.")}>{pairing.candidate && !expired ? "Reject account" : "Cancel link"}</button>
              {expired ? <button type="button" disabled={busy} onClick={() => void act(() => beginPair(selected))}>Create new link</button>
                : pairing.candidate ? <button type="button" className="is-primary" disabled={busy || !available} onClick={() => void act(async () => { accept(await window.agenc.telegramAgentsPairConfirm({ agentId: selected.agentId, challengeId: pairing.challengeId })); }, "Account linked. Start the agent when you are ready.")}>Confirm account</button> : null}</div>
          </section> : <>
            <form className="telegram-persona" onSubmit={event => { event.preventDefault(); if (!dirty || !fields.name.trim() || !fields.workspacePath || invalidSelection || !fields.provider || !fields.model.trim() || selected.enabled) return; void act(async () => {
              const result = await window.agenc.telegramAgentsUpdate({ agentId: selected.agentId, ...fields, name: fields.name.trim() }); accept(result); if (mounted.current) { setFields(fieldsFor(result)); setDirty(false); }
            }, "Agent changes saved."); }}>{renderFields(busy || selected.enabled)}
              {dirty && <div className="telegram-actions"><button type="button" disabled={busy} onClick={discard}>Discard changes</button><button type="submit" disabled={busy || !fields.name.trim() || !fields.workspacePath || invalidSelection || !fields.provider || !fields.model.trim()}>Save changes</button></div>}
            </form>
            <footer className="telegram-agent-footer">
              <div className="telegram-connection-row">
                <div className="telegram-linked-account"><span>Account <span className="telegram-account-scope">· Private chat</span></span><p title={selected.ownerUserId ? `Account ID ${selected.ownerUserId}` : undefined}>{selected.ownerUserId ? selected.ownerUsername ? `@${selected.ownerUsername}` : selected.ownerUserId : "Not linked"}</p></div>
                <div className="telegram-actions"><button type="button" className="is-primary" disabled={busy || !selected.username} onClick={() => open(selected.username ? telegramUrl(`https://t.me/${selected.username}`) : null)}>Open Telegram</button>
                  {!selected.ownerUserId && <button type="button" disabled={busy || !available || dirty} onClick={() => void act(() => beginPair(selected))}>Link account</button>}</div>
              </div>
              <small>{selected.enabled ? "Stop to edit. Core tasks keep running." : "Stopping leaves Core tasks running."}</small>
            </footer>
          </>}
          {selected.error && <p className="telegram-feedback" role="alert">{publicError(selected.error)}</p>}
        {/* Once loaded, no agents means the form is showing, so the only thing
           left for this branch is the wait before the first list arrives. */}
        </> : <section className="telegram-empty"><p>{loaded ? "" : "Loading agents…"}</p></section>}
      </main>
    </div>
  </dialog>, document.body);
}
