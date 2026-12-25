import {
  imageId,
  imageGroupOf,
  type AgentImageId,
  type ImageAction,
} from "../../../../shared/agentRoomImage.js";
import { AgentImageRow } from "./AgentImageRow.js";
import {
  paidRoomAgents,
  paidAgentProviders,
  isPaidRoomAgent,
  type PaidAgentChoice,
  type PaidRoomAgent,
} from "../../../../shared/paidRoomAgents.js";
import { useId, useState, type FormEvent } from "react";
import { Select, type SelectOption } from "../Select.js";
import { LockedSetting } from "./LockedSetting.js";
import { businessRefusalView, roomMissing, usesOwnCredential } from "./paidAgentChoice.js";
import { PaidCoreEffortRow, PaidModelRows } from "./PaidModelRows.js";
import { MARKET_ROWS } from "./MarketSettings.js";
import { settingAttrs } from "../../settingsSearch.js";
import type { MarketEarningState } from "../../../../shared/market.js";
import { CODEX_PLAN_UNAVAILABLE, paidJobsOff } from "../../../../shared/paidAgent.js";

/** Agents that use the seller's own login on this computer. */
const OWN_LOGIN = {
  "claude-code": { line: "Uses your Claude Code login on this computer." },
  "codex-plan": { line: "Uses your Codex login on this computer (ChatGPT plan)." },
} as const;
type OwnLogin = keyof typeof OWN_LOGIN;
const ownLogin = (v: unknown): v is OwnLogin => v === "claude-code" || v === "codex-plan";
export function notSignedInLine(agent: OwnLogin, saved: boolean): string {
  const program = agent === "codex-plan" ? "Codex" : "Claude Code";
  const choice = agent === "codex-plan" ? "the ChatGPT plan" : "Claude Code";
  return saved
    ? `Paid jobs could not use your saved ${program} login. Open ${program} and sign in. If ${program} is not installed, install it first. Then pick another agent here, then ${choice} again.`
    : `${program} is not signed in on this computer. Open ${program} and sign in. After you sign in, click Check again.`;
}

/** In place of what the row says about a login: what the choice holds does not open, so nothing read that login. */
export const LOCKED_CHOICE_LINE =
  "What AgenC saved for this choice does not open, so this agent takes no paid jobs now. Nothing was deleted. You can choose AgenC Core here, then this agent again.";

/** The agents the row offers. One that cannot be picked yet is listed but disabled, as the native list did. */
export function paidAgentOptions(
  state: NonNullable<MarketEarningState["paidAgent"]>,
  canGet: (image: AgentImageId) => boolean | undefined,
): SelectOption[] {
  const options: SelectOption[] = [
    { value: "core", label: "AgenC Core (API key)" },
    { value: "claude-code", label: "Claude Code", disabled: !state.available && !canGet("claude-code") },
    { value: "codex-api", label: "Codex (OpenAI API key)", disabled: !state.codexAvailable && !canGet("codex") },
    { value: "codex-plan", label: paidRoomAgents["codex-plan"],
      disabled: (!state.codexAvailable && !canGet("codex")) || !state.chatgptConfigured },
  ];
  for (const p of state.profiles ?? []) options.push({ value: p.id, label: paidRoomAgents[p.id] });
  if (state.choice !== "core" && !options.some((option) => option.value === state.choice)) options.push({ value: state.choice, label: paidRoomAgents[state.choice], disabled: true });
  return options;
}

export function PaidAgentRow({
  state,
  onSaved,
}: {
  state: NonNullable<MarketEarningState["paidAgent"]>;
  onSaved: (s: MarketEarningState) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState<PaidRoomAgent | null>(null);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<string | null>(null);
  // Set only when an own-login choice was refused for its login (not for a missing room or a room change).
  const [refusal, setRefusal] = useState<{ signIn: boolean } | null>(null);
  const [error, setError] = useState("");
  const choice = editing ?? state.choice;
  // The ChatGPT plan takes no paid jobs in this version (`paidJobsOff`). Picked, or chosen before, it shows one line
  // in place of its sign-in or login line, offers no room download, and is never saved: another agent can be picked.
  const planOff = paidJobsOff(choice);
  const focused = choice !== "core" && !planOff ? state.images?.find((image) => image.id === imageId(choice)) : undefined;
  const ready = !focused || (focused.installed && focused.progress?.phase !== "removing");
  const canGet = (id: AgentImageId) => state.images?.some((image) => image.id === id);
  const savedChoice = editing !== state.choice && state.profiles?.some(p => p.id === editing && p.saved);
  const ownKey = state.profiles?.find((p) => p.id === choice)?.own;
  const unavailable = state.profiles?.find((p) => p.id === choice)?.unavailable;
  const keyLabel = state.profiles?.find((p) => p.id === editing)?.keyLabel;
  const inUse = state.choice !== "core" ? imageGroupOf(state.choice) : null;
  const locked = state.choice !== "core" && !editing && !planOff ? state.locked : undefined;
  const rows = focused ? [focused] : [];
  for (const image of state.images ?? []) {
    if (
      (image.installed || image.hasFiles || image.have > 0 || image.progress || image.error) &&
      !rows.some((row) => row.group === image.group)
    )
      rows.push(image);
  }
  const imageAction = async (action: ImageAction, agent: AgentImageId) => {
    setBusy(true);
    setError("");
    try {
      const result = await window.agenc.marketAgentRoomImage(action, agent);
      onSaved(result.state);
      if (!result.ok) setError(result.message);
    } catch {
      setError("The room could not be changed.");
    } finally {
      setBusy(false);
    }
  };
  const checkLogin = async (agent: OwnLogin) => {
    setBusy(true);
    setError("");
    setRefusal(null);
    setReceipt(null);
    try {
      const result = await window.agenc.marketCheckPaidLogin(agent);
      if (result.ok) setReceipt(result.receipt);
      else setError(result.message);
    } catch { setError("The login could not be checked. Try again."); }
    finally { setBusy(false); }
  };
  const readAgain = async () => {
    const next = await window.agenc.marketEarning();
    onSaved(next);
    return next.paidAgent?.locked === undefined;
  };
  const cancel = () => {
    setEditing(null);
    setError("");
    setRefusal(null);
    setReceipt(null);
    setNeedsProject(false);
  };
  const save = async (choice: PaidAgentChoice, token?: string) => {
    if (ownLogin(choice) && !receipt) return;
    setBusy(true);
    setError("");
    setRefusal(null);
    try {
      const result = ownLogin(choice) && receipt
        ? await window.agenc.marketSetPaidAgent(choice, undefined, receipt)
        : await window.agenc.marketSetPaidAgent(choice, token);
      setReceipt(null);
      if (result.ok) {
        setEditing(null);
        onSaved(result.state);
      } else {
        setError(result.message);
        if (result.loginRefused && (ownLogin(choice) || choice === "antigravity-business")) {
          setRefusal(result.loginRefused);
          setEditing(choice);
          // agy's login holds no project: only now (and only for exactly that answer) the row asks for one.
          if (choice === "antigravity-business") setNeedsProject(businessRefusalView(result.message, result.loginRefused) === "project-form");
        }
      }
    } catch {
      setError("The job agent could not be saved.");
    } finally {
      setBusy(false);
    }
  };
  // Antigravity business: the project form shows only when agy's login holds no project (exactly that answer).
  const [needsProject, setNeedsProject] = useState(false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem("login") as HTMLInputElement;
    const token = field.value.trim();
    field.value = "";
    if (token && editing && !ownLogin(editing) && event.currentTarget.dataset.agent === editing) void save(editing, token);
  };
  return (
    <>
      <div className="setting-row form-row market-paid-agent" {...settingAttrs(MARKET_ROWS.paidAgent)}>
        <div className="setting-text">
          <div className="setting-title">Agent for paid jobs</div>
          <p className="setting-desc">Changing agents stops the current paid job.</p>
          {choice === "pi-opencode-go" && <p className="setting-desc">OpenCode applies your plan and any extra usage you enabled.</p>}
          {ready && ownKey && <p>{ownKey}</p>}
          {ready && unavailable && <p>{unavailable}</p>}
          {planOff && (
            <div>
              <p>{CODEX_PLAN_UNAVAILABLE}</p>
              {editing !== null && (
                <div className="setting-actions">
                  <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>
                    Cancel
                  </button>
                </div>
              )}
            </div>
          )}
          {(!ready || unavailable) && editing && !planOff && <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>Cancel</button>}
          {locked && <p className="setting-desc" role="status">{LOCKED_CHOICE_LINE}</p>}
          {locked?.earlierKey && <LockedSetting onOpened={readAgain} />}
          {ready && !planOff && !locked && state.choice !== "core" && ownLogin(state.choice) && !editing && !state.refused && <p>{OWN_LOGIN[state.choice].line}</p>}
          {/* Why the job room got no login the last time it asked, while that still applies (`loginLine`): never a silent refusal. */}
          {ready && !planOff && !locked && state.choice !== "core" && !editing && !state.refused && state.loginLine !== undefined && (
            <p className="market-paid-agent-login" role="status">{state.loginLine}</p>
          )}
          {ready && !planOff && !locked && state.choice !== "core" && ownLogin(state.choice) && !editing && state.refused && (
            // The login's own line when signing in cannot help (a keyring store, Claude Code's overflow); else plain words.
            <p>{state.refusedLine ?? notSignedInLine(state.choice, true)}</p>
          )}
          {ready && !planOff && editing && !unavailable && !needsProject &&
            (usesOwnCredential(state, editing) || savedChoice) && (
            <div>
              {ownLogin(editing) && refusal?.signIn && <p>{notSignedInLine(editing, false)}</p>}
              <div className="setting-actions">
                {ownLogin(editing) && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void checkLogin(editing)}>Check again</button>}
                {(!ownLogin(editing) || receipt) && <button type="button" className="btn-secondary" disabled={busy} onClick={() => void save(editing)}>Use</button>}
                <button type="button" className="btn-secondary" disabled={busy} onClick={cancel}>Cancel</button>
              </div>
            </div>
          )}
          {ready && state.choice !== "core" && state.choice !== "dsh" && !ownLogin(state.choice) && !ownKey && !editing && (
            <div className="setting-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (state.choice !== "core") setEditing(state.choice);
                }}
              >
                Replace login
              </button>
            </div>
          )}
        </div>
        <div className="setting-control">
          <Select
            ariaLabel="Agent for paid jobs"
            value={editing ?? state.choice}
            options={paidAgentOptions(state, canGet)}
            disabled={busy}
            onChange={(choice) => {
              setError("");
              setRefusal(null);
              setReceipt(null);
              setNeedsProject(false);
              if (isPaidRoomAgent(choice)) {
                setEditing(choice);
                if (ownLogin(choice) && !paidJobsOff(choice) && !roomMissing(state, choice)) void checkLogin(choice);
              } else {
                setEditing(null);
                if (state.choice !== "core") void save("core");
              }
            }}
          />
        </div>
        {/* The key form and what went wrong span the row, under the title, its description and the choice. */}
        {ready && editing && editing !== "dsh" && (!savedChoice || needsProject) && !ownLogin(editing) && (editing !== "antigravity-business" || needsProject) && !state.profiles?.some((p) => p.id === editing && (p.own || p.unavailable)) && (
          <form key={state.choice + ":" + paidAgentProviders[editing] + "/" + editing} data-agent={editing} onSubmit={submit} className="setting-form market-connection-form">
            <label htmlFor={`${id}-login`}>
              {editing === "antigravity-business" ? (
                "Enter your Google Cloud project ID. Paid jobs use your own Antigravity login on this computer. Your project pays for each call."
              ) : (
                "Enter " +
                {
                  "codex-api": "your OpenAI API key",
                  grok: "your xAI API key",
                  opencode: "your OpenCode API key",
                  "opencode-go": "your OpenCode Go plan key",
                  hermes: keyLabel ?? "your Nous Portal inference API key",
                  antigravity: "your Gemini API key",
                  "pi-anthropic": "your Anthropic API key",
                  "pi-openai": "your OpenAI API key",
                  "pi-opencode": "your OpenCode API key",
                  "pi-opencode-go": "your OpenCode Go plan key",
                }[editing] +
                "."
              )}{" "}
              Desktop keeps it outside the room.
            </label>
            <input
              id={`${id}-login`}
              name="login"
              type={editing === "antigravity-business" ? "text" : "password"}
              autoComplete="off"
              spellCheck={false}
              required
              maxLength={8192}
              disabled={busy}
            />
            <div className="setting-form-actions">
              <button type="submit" className="btn-secondary" disabled={busy}>
                {editing === "antigravity-business" ? "Use my Antigravity login" : "Save login"}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={cancel}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        {error && (
          <p role="alert" className="settings-feedback is-error">
            {error}
          </p>
        )}
      </div>
      {/* Model and effort belong to the agent that is saved, not to one that is only picked. */}
      {ready && !editing && !planOff && !locked && state.choice !== "core" && state.model !== undefined && (
        <PaidModelRows key={state.choice} agent={state.choice} choice={state.model} onSaved={onSaved} />
      )}
      {!editing && state.choice === "core" && state.core && <PaidCoreEffortRow core={state.core} onSaved={onSaved} />}
      {rows.map((image) => (
        <AgentImageRow
          key={image.group}
          image={image}
          inUse={inUse === image.group}
          busy={busy}
          onAction={(action) => void imageAction(action, image.id)}
        />
      ))}
    </>
  );
}
