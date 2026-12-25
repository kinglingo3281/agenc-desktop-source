/**
 * Settings > Market, under "Agent for paid jobs": the model and the effort the agent does its paid jobs with. AgenC's own
 * jobs run on the default model of Settings > Providers, so for it there is only the effort.
 *
 * A choice counts from the next job on. The main process checks a model with the agent's own account before it is saved.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CHOOSE_MODEL_AGAIN, coreJobLine, effortFor, jobTimeLine, paidModelLine } from "../../../../shared/paidAgent.js";
import { jobTime, listedProvider, modelsFor, type PaidEffort, type PaidModel, type PaidModelChoice } from "../../../../shared/paidModels.js";
import type { PaidAgentChoice, PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import type { MarketEarningSaveResult, MarketEarningState } from "../../../../shared/market.js";
import { EFFORT_LEVELS, effortLevelsFor } from "../../effort.js";
import { settingAttrs } from "../../settingsSearch.js";
import { Select, type SelectOption } from "../Select.js";
import { MARKET_ROWS } from "./MarketSettings.js";

/** A list with more entries than this gets a search field. */
const LONG_LIST = 12;
/** AgenC's own effort when nothing is chosen: what the model does by itself. */
const OWN_EFFORT = "";
/** What was saved for it cannot be read: an entry that only says so. */
const AGAIN = "again";

export const effortOptions = (efforts: readonly string[]): SelectOption[] =>
  EFFORT_LEVELS.filter((level) => efforts.includes(level.value)).map(({ value, label }) => ({ value, label }));

/** What was picked and is being saved: the lists show it meanwhile, keep the focus, and take no other choice. */
interface Picked { readonly model: string | undefined; readonly effort: PaidEffort | undefined }

function useSave(agent: PaidAgentChoice, onSaved: (state: MarketEarningState) => void) {
  const [picked, setPicked] = useState<Picked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const here = useRef(true), saving = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const save = async (model: string | undefined, effort: PaidEffort | undefined): Promise<void> => {
    if (saving.current) return;
    saving.current = true;
    setPicked({ model, effort });
    setError(null);
    let result: MarketEarningSaveResult | undefined;
    try { result = await window.agenc.marketSetPaidModel(agent, model, effort); }
    catch { /* said below */ }
    saving.current = false;
    if (!here.current) return;
    setPicked(null);
    if (result === undefined) setError("The model could not be saved. Try again.");
    else if (result.ok) onSaved(result.state);
    else setError(result.message);
  };
  return { picked, error, save };
}

const Problem = ({ text }: { readonly text: string | null }): ReactNode =>
  text === null ? null : <p role="alert" className="settings-feedback is-error">{text}</p>;

/** Model and Effort of a connected agent. `choice` null: what was saved cannot be read, or its provider has it no more. */
export function PaidModelRows({ agent, choice, onSaved }: {
  readonly agent: PaidRoomAgent;
  readonly choice: PaidModelChoice | null;
  readonly onSaved: (state: MarketEarningState) => void;
}): ReactNode {
  const { picked, error, save } = useSave(agent, onSaved);
  const own = listedProvider(agent) === null;
  const [listed, setListed] = useState<readonly PaidModel[] | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  const [look, setLook] = useState(0);
  useEffect(() => {
    if (own) return undefined;
    let current = true;
    setUnread(null);
    void window.agenc.marketPaidModels(agent)
      .then((result) => { if (current) { if (result.ok) setListed(result.models); else setUnread(result.message); } })
      .catch(() => { if (current) setUnread("The list of models could not be read."); });
    return () => { current = false; };
  }, [agent, own, look]);
  const models = own ? modelsFor(agent) : listed ?? [];
  // The chosen one stands in the list even while the list is read, or when the provider left it out.
  const all = choice === null || models.some((model) => model.id === choice.model.id) ? models : [choice.model, ...models];
  const options: SelectOption[] = [
    ...(choice === null ? [{ value: "", label: "Choose a model", disabled: true }] : []),
    ...all.map((model) => ({ value: model.id, label: model.name })),
  ];
  const pickModel = (id: string): void => {
    const model = all.find((one) => one.id === id);
    if (model !== undefined && id !== choice?.model.id) void save(id, effortFor(model, choice?.effort));
  };
  const efforts = choice?.model.efforts ?? [];
  const line = choice === null ? <p className="setting-desc" role="status">{CHOOSE_MODEL_AGAIN}</p>
    : <p className="setting-desc">{paidModelLine(agent, choice)}</p>;
  return (
    <>
      <div className="setting-row form-row market-paid-model" {...settingAttrs(MARKET_ROWS.paidModel)}>
        <div className="setting-text">
          <div className="setting-title">Model</div>
          <p className="setting-desc">A change counts from the next job on.</p>
          {picked !== null && picked.model !== choice?.model.id && <p className="setting-desc" role="status">Checking this model with your account…</p>}
          {efforts.length === 0 && line}
          {unread !== null && (
            <p className="setting-desc" role="status">
              {unread}{" "}
              <button type="button" className="market-take-jobs-retry" onClick={() => setLook((n) => n + 1)}>Try again</button>
            </p>
          )}
        </div>
        <div className="setting-control">
          <Select ariaLabel="Model for paid jobs" value={picked?.model ?? choice?.model.id ?? ""} options={options}
            onChange={pickModel} {...(options.length > LONG_LIST && { search: "Search models" })} />
        </div>
        <Problem text={error} />
      </div>
      {choice !== null && efforts.length > 0 && (
        <div className="setting-row form-row market-paid-effort" {...settingAttrs(MARKET_ROWS.paidEffort)}>
          <div className="setting-text">
            <div className="setting-title">Effort</div>
            {line}
          </div>
          <div className="setting-control">
            <Select ariaLabel="Effort for paid jobs" value={(picked?.model === choice.model.id ? picked.effort : choice.effort) ?? ""} options={effortOptions(efforts)}
              onChange={(effort) => { if (effort !== choice.effort) void save(choice.model.id, effort as PaidEffort); }} />
          </div>
        </div>
      )}
    </>
  );
}

/** The effort of AgenC's own paid jobs. Hidden when the default model has none that can be chosen. */
export function PaidCoreEffortRow({ core, onSaved }: {
  readonly core: NonNullable<NonNullable<MarketEarningState["paidAgent"]>["core"]>;
  readonly onSaved: (state: MarketEarningState) => void;
}): ReactNode {
  const { picked, error, save } = useSave("core", onSaved);
  const levels = effortLevelsFor(core.model, core.provider);
  if (levels.length === 0) return null;
  const chosen = core.effort != null && levels.some((level) => level.value === core.effort) ? core.effort : undefined;
  const now = core.effort === null ? AGAIN : chosen ?? OWN_EFFORT;
  return (
    <div className="setting-row form-row market-paid-effort" {...settingAttrs(MARKET_ROWS.paidEffort)}>
      <div className="setting-text">
        <div className="setting-title">Effort</div>
        <p className="setting-desc">Paid jobs use the default model of Settings &gt; Providers. {core.leastCents !== undefined && `${coreJobLine(core.leastCents)} `}{jobTimeLine(jobTime({ effort: chosen } as PaidModelChoice))}</p>
        {now === AGAIN && <p className="setting-desc" role="status">Choose the effort for paid jobs again.</p>}
      </div>
      <div className="setting-control">
        <Select ariaLabel="Effort for paid jobs" value={picked === null ? now : picked.effort ?? OWN_EFFORT}
          options={[...(now === AGAIN ? [{ value: AGAIN, label: "Choose an effort", disabled: true }] : []),
            { value: OWN_EFFORT, label: "The model's own" }, ...effortOptions(levels.map((level) => level.value))]}
          onChange={(effort) => { if (effort !== now) void save(undefined, effort === OWN_EFFORT ? undefined : effort as PaidEffort); }} />
      </div>
      <Problem text={error} />
    </div>
  );
}
