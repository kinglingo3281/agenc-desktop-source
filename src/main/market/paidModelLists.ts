// The models of the two providers that publish their list with prices: OpenCode, with one list for its keys and one for the
// Go plan, and Nous Portal. Settings and the chat offer what stands here, and a job goes by the price that stands here.
//
// The lists are public: they are read without a login, once a day and when a person opens them. What was read is kept in a
// small file, and without a network the kept list counts. Everything in a list is somebody else's data: an entry is taken
// only when every field that a job's money or its request depends on has the form that is known here.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { isPaidModel, PAID_EFFORTS, type ListedProvider, type PaidEffort, type PaidModel, type PaidModelChoice, type PaidRates } from "../../shared/paidModels.js";
import { paidAgentProviders, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { boundedText } from "./boundedText.js";
import { providerFetch } from "./jobRoom/connected/upstream.js";

type ModelList = "opencode" | "opencode-go" | "nous";
const ADDRESSES: Readonly<Record<ModelList, string>> = {
  opencode: "https://opencode.ai/zen/v1/models",
  "opencode-go": "https://opencode.ai/zen/go/v1/models",
  nous: "https://inference-api.nousresearch.com/v1/models",
};
const LIST_BYTES = 4 * 1024 * 1024;
const LIST_MS = 15_000;
const DAY = 24 * 60 * 60_000;
/** After a try that failed the kept list counts for a minute, unless a person asks. */
const PAUSE = 60_000;

type Entry = Record<string, unknown>;
const object = (value: unknown): value is Entry => typeof value === "object" && value !== null && !Array.isArray(value);
const list = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);
/** Dollars for a million tokens in ticks for one, rounded up. NaN for anything that is no price. */
const ticks = (dollars: unknown): number => (typeof dollars === "number" && Number.isFinite(dollars) && dollars >= 0 ? Math.ceil(dollars * 10_000 - 1e-6) : NaN);
/** The model's efforts in our order. One that we do not know is not offered. */
const inOrder = (efforts: readonly unknown[]): PaidEffort[] => PAID_EFFORTS.filter(effort => efforts.includes(effort));
const model = (row: PaidModel): PaidModel | null => (isPaidModel(row) ? row : null);

// ---- OpenCode

/** A price for reading from the cache may be left out: then the cache is not cheaper. A price for writing may go by time: a
 * job asks for no longer than the shortest. */
function openCodeRates(input: Entry, output: Entry): PaidRates {
  const cache = object(input.cache) ? input.cache : {};
  const minutes = (time: string) => { const [, n, unit] = /^(\d+)([mh])$/.exec(time) ?? []; return n === undefined ? Infinity : Number(n) * (unit === "h" ? 60 : 1); };
  const write = object(cache.write) ? Object.entries(cache.write).sort(([a], [b]) => minutes(a) - minutes(b))[0]?.[1] : cache.write;
  return { input: ticks(input.price), cached: ticks(cache.read ?? input.price), write: ticks(write ?? input.price), output: ticks(output.price) };
}

/** A price that is higher at some times counts always. What holds only for a batch or a faster lane never holds for a job. */
function withMultipliers(rates: PaidRates, multipliers: readonly unknown[]): PaidRates {
  const most = { input: 1, cached: 1, write: 1, output: 1 };
  const count = (part: keyof PaidRates, factor: unknown) => { most[part] = typeof factor === "number" && factor >= 0 ? Math.max(most[part], factor) : NaN; };
  for (const row of multipliers) {
    const when = object(row) && object(row.when) ? row.when : null, factor = object(row) ? row.factor : undefined;
    if (when && ("batch" in when || "service_tier" in when)) continue;
    const text = object(factor) ? factor.text ?? 1 : factor;
    if (!object(text)) { for (const part of ["input", "cached", "write", "output"] as const) count(part, text); continue; }
    const input = object(text.input) ? text.input : { price: text.input ?? 1 }, cache = object(input.cache) ? input.cache : {};
    count("input", input.price ?? 1);
    count("cached", cache.read ?? input.price ?? 1);
    count("write", cache.write ?? input.price ?? 1);
    count("output", text.output ?? 1);
  }
  const times = (part: keyof PaidRates) => Math.ceil(rates[part] * most[part] - 1e-6);
  return { input: times("input"), cached: times("cached"), write: times("write"), output: times("output") };
}

/** The API that OpenCode recommends for a model, where a paid job can ask in it. */
const OPENCODE_APIS: Readonly<Record<string, PaidModel["api"]>> = { "chat-completions": "chat", responses: "responses", messages: "messages" };

/** One entry of OpenCode's lists, or null when a paid job cannot use it. */
export function openCodeModel(entry: unknown): PaidModel | null {
  if (!object(entry) || entry.type !== "chat" || typeof entry.id !== "string" || typeof entry.name !== "string") return null;
  if (entry.status !== undefined && entry.status !== "beta") return null;
  const api = typeof entry.recommended_api === "string" ? OPENCODE_APIS[entry.recommended_api] : undefined;
  const { capabilities, limit, cost, modalities } = entry;
  if (!api || !object(capabilities) || !object(capabilities.tools) || capabilities.tools.supported !== true) return null;
  if (!object(modalities) || !list(modalities.input).includes("text") || list(modalities.output).join() !== "text") return null;
  // The Go list says which of its models learn from what they are sent.
  if (object(entry.go) && entry.go.training !== false) return null;
  if (!object(limit) || !object(cost) || !object(cost.text) || !object(cost.text.input) || !object(cost.text.output)) return null;
  const { input, output } = cost.text, multipliers = list(cost.multipliers);
  // One step to a higher price for long requests is ours. More steps, or one that goes by something else, are not.
  const steps = [list(input.overrides), list(output.overrides)];
  if (steps.some(rows => rows.length > 1)) return null;
  const [longInput, longOutput] = steps.map(rows => rows[0]);
  let long: PaidModel["long"];
  if (longInput !== undefined || longOutput !== undefined) {
    const above = [longInput, longOutput].flatMap(row => row === undefined ? [] : [object(row) && object(row.when) && object(row.when.context) && Object.keys(row.when).length === 1 ? row.when.context.gt : null]);
    if (typeof above[0] !== "number" || above.some(at => at !== above[0])) return null;
    long = { above: above[0], rates: withMultipliers(openCodeRates(object(longInput) ? longInput : input, object(longOutput) ? longOutput : output), multipliers) };
  }
  const reasoning = object(capabilities.reasoning) ? capabilities.reasoning : {};
  const chat = object(entry.api) && object(entry.api["chat-completions"]) ? entry.api["chat-completions"] : {};
  let efforts = inOrder(list(reasoning.effort));
  let effort = object(reasoning.default) && reasoning.default.type === "effort" ? efforts.find(one => one === (reasoning.default as Entry).value) : undefined;
  // A model that thinks wants its thoughts back between two commands. The list names the field for them, or thinking stays off.
  if (api === "chat" && reasoning.supported === true && !(object(chat.compatibility) && chat.compatibility.reasoning_field === "reasoning_content")) {
    if (!efforts.includes("none")) return null;
    efforts = ["none"];
    effort = "none";
  }
  // In the Messages API an effort goes with adaptive thinking, which Claude has since 4.6, when it got the effort "max" too. The
  // others are told a number of tokens, and what the makers of other models take there stands on no page. They work without it.
  if (api === "messages" && !(entry.id.startsWith("claude-") && efforts.includes("max"))) {
    efforts = reasoning.toggle === true ? ["none"] : [];
    effort = efforts[0];
  }
  return model({
    id: entry.id, name: entry.name, context: limit.context as number, output: limit.output as number,
    rates: withMultipliers(openCodeRates(input, output), multipliers), ...(long && { long }),
    efforts, ...(effort && { effort }), api,
  });
}

// ---- Nous Portal

/** Prices that a paid job pays, and those of things it never asks for. A price for anything else is not known here. */
const NOUS_PRICES = ["prompt", "completion", "input_cache_read", "input_cache_write", "internal_reasoning"];
const NOUS_OTHER = ["web_search", "image", "audio", "input_audio_cache", "image_token", "image_output", "audio_output", "input_cache_write_1h", "original", "overrides"];
/** An answer of a model that names no limit for it. */
const NOUS_OUTPUT = 65_536;

/** Nous Portal writes dollars for one token, as text. */
function nousRates(price: Entry, base: Entry = price): PaidRates {
  const at = (name: string, instead?: string): number => {
    const value = price[name] ?? base[name] ?? (instead === undefined ? undefined : price[instead] ?? base[instead]);
    return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value) ? ticks(Number(value) * 1e6) : NaN;
  };
  // Thinking is paid as an answer is. Where it has a price of its own, the dearer one counts.
  return { input: at("prompt"), cached: at("input_cache_read", "prompt"), write: at("input_cache_write", "prompt"), output: Math.max(at("completion"), at("internal_reasoning", "completion")) };
}
const dearest = (a: PaidRates, b: PaidRates): PaidRates =>
  ({ input: Math.max(a.input, b.input), cached: Math.max(a.cached, b.cached), write: Math.max(a.write, b.write), output: Math.max(a.output, b.output) });

/** One entry of Nous Portal's list, or null when a paid job cannot use it. */
export function nousModel(entry: unknown, today = new Date().toISOString().slice(0, 10)): PaidModel | null {
  if (!object(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") return null;
  if (entry.id.startsWith("~") || /:(?:batch|free)$/.test(entry.id)) return null;
  if (typeof entry.expiration_date === "string" && entry.expiration_date <= today) return null;
  const { pricing, top_provider: provider, architecture, supported_parameters: parameters } = entry;
  if (!object(pricing) || !object(provider) || !object(architecture) || !list(parameters).includes("tools")) return null;
  if (!list(architecture.input_modalities).includes("text") || list(architecture.output_modalities).join() !== "text") return null;
  if (Array.isArray(entry.endpoints) && !entry.endpoints.includes("/api/v1/chat/completions")) return null;
  if (Object.keys(pricing).some(name => !NOUS_PRICES.includes(name) && !NOUS_OTHER.includes(name))) return null;
  let rates = nousRates(pricing), long: PaidModel["long"];
  for (const row of list(pricing.overrides)) {
    if (!object(row)) return null;
    const { min_prompt_tokens: least } = row, timed = "utc_days" in row || "utc_start" in row || "utc_end" in row;
    // A price for some hours counts always when it is the higher one.
    if (timed && least === undefined) rates = dearest(rates, nousRates(row, pricing));
    else if (!timed && !long && typeof least === "number") long = { above: least - 1, rates: nousRates(row, pricing) };
    else return null;
  }
  // How a model's thoughts go back to it between two commands is written on no page of the portal. So thinking stays off,
  // and a model that cannot do without it, or may do it unasked, is left out.
  const thinks = object(entry.reasoning) ? entry.reasoning : null;
  const off = inOrder(list(thinks?.supported_efforts)).includes("none") && list(parameters).includes("reasoning_effort");
  if (thinks && (thinks.mandatory !== false || (!off && thinks.default_enabled !== false))) return null;
  const context = Math.min(entry.context_length as number, (provider.context_length ?? entry.context_length) as number);
  return model({
    // "Qwen: Qwen4 35B A3B" says the maker twice.
    id: entry.id, name: entry.name.replace(/^[^:]{1,40}: /, ""), context, output: Math.min(context, (provider.max_completion_tokens ?? NOUS_OUTPUT) as number),
    rates, ...(long && { long }), ...(off ? { efforts: ["none"] as const, effort: "none" as const } : { efforts: [] }),
  });
}

// ---- Reading and keeping

/** Which list an agent goes by. Its provider's name does too, but OpenCode's Go plan has a list and prices of its own. */
function listOf(which: PaidRoomAgent | ListedProvider): ModelList | null {
  if (which === "nous") return "nous";
  const provider = which === "opencode" ? "opencode" : paidAgentProviders[which];
  return provider === "nous" ? "nous" : provider === "opencode" ? (which.endsWith("-go") ? "opencode-go" : "opencode") : null;
}

function read(name: ModelList, body: unknown): PaidModel[] {
  const entries = object(body) ? list(body.data) : [], seen = new Set<string>();
  return entries.flatMap(entry => {
    const row = name === "nous" ? nousModel(entry) : openCodeModel(entry);
    if (!row || seen.has(row.id)) return [];
    seen.add(row.id);
    return [row];
  });
}

interface Kept { readonly read: number; readonly models: readonly PaidModel[] }
const fileOf = (folder: string, name: ModelList) => join(folder, `.paid-models-${name}.json`);
async function kept(folder: string, name: ModelList): Promise<Kept | null> {
  try {
    const file = await open(fileOf(folder, name), constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > LIST_BYTES) return null;
      const value: unknown = JSON.parse(await file.readFile("utf8"));
      return object(value) && typeof value.read === "number" && Array.isArray(value.models) && value.models.length > 0 && value.models.every(isPaidModel)
        ? { read: value.read, models: value.models } : null;
    } finally { await file.close(); }
  } catch { return null; }
}
async function keep(folder: string, name: ModelList, value: Kept): Promise<void> {
  const file = fileOf(folder, name), temp = `${file}.${randomUUID()}`;
  try {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const out = await open(temp, "wx", 0o600);
    try { await out.writeFile(JSON.stringify(value)); await out.sync(); } finally { await out.close(); }
    await rename(temp, file);
  } catch { /* The list still counts until the app ends. */ } finally { await rm(temp, { force: true }).catch(() => {}); }
}

const reading = new Map<string, Promise<Kept | null>>();
const failed = new Map<string, number>();
/**
 * What a seller can choose from with this agent, by its provider's own list. Empty when the list was never read, and for an
 * agent whose provider has none. `fresh` is for a person who opens the list: it is read again, however new the kept one is.
 */
export async function listedModels(which: PaidRoomAgent | ListedProvider, folder: string, send: typeof fetch = providerFetch,
  { fresh = false, now = Date.now }: { fresh?: boolean; now?: () => number } = {}): Promise<readonly PaidModel[]> {
  const name = listOf(which);
  if (!name) return [];
  const have = await kept(folder, name), file = fileOf(folder, name), at = now();
  const old = !have || have.read > at || at - have.read >= DAY;
  if (!fresh && (!old || at - (failed.get(file) ?? -Infinity) < PAUSE)) return have?.models ?? [];
  let flight = reading.get(file);
  if (!flight) {
    flight = (async () => {
      const response = await send(ADDRESSES[name], { headers: { accept: "application/json", "user-agent": "AgenC-Desktop/1" },
        credentials: "omit", redirect: "error", signal: AbortSignal.timeout(LIST_MS) });
      if (!response.ok) { await response.body?.cancel(); return null; }
      const models = read(name, JSON.parse(await boundedText(response, LIST_BYTES)));
      if (!models.length) return null;
      const value = { read: at, models };
      await keep(folder, name, value);
      return value;
    })().catch(() => null).finally(() => reading.delete(file));
    reading.set(file, flight);
  }
  const got = await flight;
  if (got) failed.delete(file); else failed.set(file, at);
  return (got ?? have)?.models ?? [];
}

/**
 * The seller's choice as the list has it now, with the price of today. Null when the model has left the list, or no longer has
 * the chosen effort: another one is never taken in its place.
 */
export function currentChoice(choice: PaidModelChoice, listed: readonly PaidModel[]): PaidModelChoice | null {
  const row = listed.find(one => one.id === choice.model.id);
  if (!row || (choice.effort === undefined ? row.efforts.length > 0 : !row.efforts.includes(choice.effort))) return null;
  return { model: row, ...(choice.effort !== undefined && { effort: choice.effort }) };
}
