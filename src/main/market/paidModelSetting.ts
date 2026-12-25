// Settings > Market's Model and Effort for paid jobs: what can be chosen, and a choice checked with the agent's own
// account before it is saved. The file is `paidModelChoice.ts`'s. A chat's setup saves through here too.
import { CHOOSE_MODEL_AGAIN, effortFor, MODEL_UNCHECKED, roomLoginWords, type NamedPaidModel, type RoomLoginReason } from "../../shared/paidAgent.js";
import { isPaidModelChoice, listedProvider, modelsFor, reviewedModels, type PaidEffort, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import { paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { providerFetch } from "./jobRoom/connected/upstream.js";
import { ModelRefused, MODELS_UNREAD } from "./marketHost.js";
import { unparkPaidEntitlement } from "./paidAgent.js";
import { paidModelChoice, savePaidCoreEffort, savePaidModelChoice, settlePaidModels } from "./paidModelChoice.js";
import { listedModels } from "./paidModelLists.js";
import { modelProblem } from "./verifyRoomProvider.js";

/** The provider's list has it no more, or not at that effort. */
export const MODEL_GONE = "This model is not offered any more. Choose another one.";
/** The provider's list was read again between a card's yes and this, and the model has other figures now. */
export const MODEL_REPRICED = "The figures for this model changed, so it was not chosen.";
const OTHER_AGENT = "Another agent does your paid jobs now. Choose the model again.";

/** Lower case, and one space between words: "GPT-6.2 Sol" and "gpt 6.2 sol" are the same name. */
const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ").trim();
/** The models that these words can mean: the one with that name or id, else every one that has each of the words. */
function meant(models: readonly PaidModel[], text: string): readonly PaidModel[] {
  const said = plain(text), exact = models.filter(({ id, name }) => plain(name) === said || plain(id) === said);
  if (exact.length > 0 || said === "") return exact;
  return models.filter(({ id, name }) => { const words = plain(`${name} ${id}`).split(" "); return said.split(" ").every(word => words.includes(word)); });
}
/** At most this many models are named to a chat. */
const NAMED = 12;
const names = (models: readonly PaidModel[]): string => models.slice(0, NAMED).map(({ name }) => name).join(", ") + (models.length > NAMED ? ` and ${models.length - NAMED} more` : "");

export interface PaidModelSetting {
  models(agent: PaidRoomAgent): Promise<readonly PaidModel[]>;
  /** The choice a person named in a chat, by the rules of the two lists in Settings. Throws a `ModelRefused` that names what there is. Nothing is saved. */
  named(agent: PaidRoomAgent, said: NamedPaidModel): Promise<PaidModelChoice>;
  /**
   * Throws a `ModelRefused` with what to say, and then nothing was changed. `shown`: the model as the card had it that the
   * person said yes to. With other figures it is not kept.
   */
  save(agent: PaidAgentChoice, model: string | undefined, effort: PaidEffort | undefined, shown?: PaidModel): Promise<void>;
}

export function paidModelSetting(deps: {
  readonly folder: string;
  /** The agent for paid jobs now. */
  readonly agent: () => PaidAgentChoice;
  /** Its login, or why there is none. */
  readonly login: () => Promise<{ readonly id: PaidRoomAgent; readonly token: string | null; readonly reason?: RoomLoginReason } | undefined>;
  /** The provider that the saved Hermes login is for. */
  readonly hermesProvider: () => string | null;
  readonly list?: typeof listedModels;
  readonly send?: typeof fetch;
}): PaidModelSetting {
  const { folder, list = listedModels, send = providerFetch } = deps;
  /** `fresh`: a person opened the list, or asks for it again. */
  async function models(agent: PaidRoomAgent, fresh = false): Promise<readonly PaidModel[]> {
    if (listedProvider(agent) === null) return modelsFor(agent);
    // The person's Hermes can use DeepSeek with a key of its own. Its models are not on Nous's list.
    if (agent === "hermes" && deps.hermesProvider() === "deepseek") return reviewedModels.deepseek;
    // By the agent, not by its provider: OpenCode's Go plan has a list and prices of its own.
    const listed = await list(agent, folder, send, { fresh });
    // Never read, and none kept from before: the model that jobs start with is not all there is.
    if (listed.length === 0) throw new ModelRefused(MODELS_UNREAD);
    // What the list says now counts at once for the model that was chosen from it.
    settlePaidModels(folder, "core", { agent, models: listed });
    return listed;
  }
  return {
    models: agent => models(agent, true),
    async named(agent, said) {
      const now = paidModelChoice(folder, agent);
      let model = now?.model;
      // The model that the agent has needs no list.
      if (said.model !== undefined && said.model !== model?.id) {
        const all = await models(agent).catch((): never => { throw new ModelRefused(MODELS_UNREAD); }), found = meant(all, said.model);
        if (found.length === 0) throw new ModelRefused(`${paidRoomAgents[agent]} has no such model for paid jobs. It has ${names(all)}.`);
        if (found.length > 1) throw new ModelRefused(`More than one model has that name: ${names(found)}. Ask the person which one.`);
        model = found[0];
      }
      if (model === undefined) throw new ModelRefused(CHOOSE_MODEL_AGAIN);
      const effort = said.effort ?? effortFor(model, now?.effort);
      if (effort !== undefined && !model.efforts.includes(effort))
        throw new ModelRefused(model.efforts.length === 0 ? `${model.name} has no effort to choose.` : `${model.name} has these efforts: ${model.efforts.join(", ")}.`);
      return { model, ...(effort !== undefined && { effort }) };
    },
    async save(agent, id, effort, shown) {
      if (agent === "core") return savePaidCoreEffort(folder, effort);
      const now = paidModelChoice(folder, agent);
      // The same model at another effort: the account was asked about it when it was chosen.
      const model = now?.model.id === id ? now?.model : (await models(agent)).find(row => row.id === id);
      const choice = { model, ...(effort !== undefined && { effort }) };
      if (!isPaidModelChoice(choice)) throw new ModelRefused(MODEL_GONE);
      if (shown !== undefined && JSON.stringify(model) !== JSON.stringify(shown)) throw new ModelRefused(MODEL_REPRICED);
      if (now?.model.id !== id) await ask(agent, choice);
      if (deps.agent() !== agent) throw new ModelRefused(OTHER_AGENT);
      savePaidModelChoice(folder, agent, choice);
      unparkPaidEntitlement(folder);
    },
  };

  async function ask(agent: PaidRoomAgent, choice: PaidModelChoice): Promise<void> {
    const login = await deps.login();
    if (login?.id !== agent) throw new ModelRefused(OTHER_AGENT);
    if (!login.token) throw new ModelRefused(login.reason ? roomLoginWords(login.reason) : MODEL_UNCHECKED);
    const problem = await modelProblem(agent, login.token, choice, send);
    if (problem !== null) throw new ModelRefused(problem);
  }
}
