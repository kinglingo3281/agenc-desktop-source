// The models a seller can choose for paid jobs, what they cost and what a call can cost at most. One place for Settings, the
// chat, the wallet's check before a job is taken and the program that does the job, so that all of them count alike.
//
// The prices are the providers' own, as published on 2026-12-23. OpenCode and Nous publish their lists with prices, so for
// them the app reads the list, and nothing is fixed here but the model they start with.
import { paidAgentProviders, type PaidRoomAgent } from "./paidRoomAgents.js";

/** Ten billion ticks are one dollar, so a dollar for a million tokens is 10,000 ticks for each. */
export const TICKS_PER_DOLLAR = 10_000_000_000;

/** From the least to the most. */
export const PAID_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type PaidEffort = (typeof PAID_EFFORTS)[number];

/** Ticks for one token. */
export interface PaidRates {
  readonly input: number;
  readonly cached: number;
  /** Written into the provider's cache, for the time that AgenC asks for. */
  readonly write: number;
  /** Thinking counts as output everywhere. */
  readonly output: number;
}

export interface PaidModel {
  /** As the provider's API takes it. */
  readonly id: string;
  readonly name: string;
  /** Most tokens of a request with its answer. */
  readonly context: number;
  /** Most tokens of one answer, its thinking included. */
  readonly output: number;
  readonly rates: PaidRates;
  /** A request with more input tokens than `above` costs this, for all of its tokens. */
  readonly long?: { readonly above: number; readonly rates: PaidRates };
  /** What it takes, the least first. None: it has no such setting. */
  readonly efforts: readonly PaidEffort[];
  /** What it does when nobody says. */
  readonly effort?: PaidEffort;
  /** OpenCode only: how it wants to be asked for this model. */
  readonly api?: "chat" | "messages" | "responses";
}

/** What the seller chose for one agent. */
export interface PaidModelChoice {
  readonly model: PaidModel;
  /** One of the model's own. Left out when the model has none. */
  readonly effort?: PaidEffort;
}

const ticks = (dollars: number): number => Math.round(dollars * 10_000);
/** In dollars for a million tokens, as the price pages write them. */
const usd = (input: number, cached: number, write: number, output: number): PaidRates =>
  ({ input: ticks(input), cached: ticks(cached), write: ticks(write), output: ticks(output) });

const TO_MAX = ["low", "medium", "high", "xhigh", "max"] as const;
const M = 1_000_000, K128 = 128_000;
/** OpenAI: 922,000 tokens in and 128,000 out. Above 272,000 in, input and cache cost twice as much and output half as much again. */
const gpt = (id: string, name: string, [input, cached, write, output]: [number, number, number, number], efforts: readonly PaidEffort[], effort: PaidEffort): PaidModel =>
  ({ id, name, context: 1_050_000, output: K128, rates: usd(input, cached, write, output),
    long: { above: 272_000, rates: usd(input * 2, cached * 2, write * 2, output * 1.5) }, efforts, effort });
const gemini = (id: string, name: string, [input, cached, output]: [number, number, number], efforts: readonly PaidEffort[], effort: PaidEffort): PaidModel =>
  ({ id, name, context: 1_048_576, output: 65_536, rates: usd(input, cached, input, output), efforts, effort });
const grok = (id: string, name: string, context: number, [input, cached, output]: [number, number, number], efforts: readonly PaidEffort[], effort: PaidEffort): PaidModel =>
  // "Requests whose prompt reaches 200k tokens" pay twice as much.
  ({ id, name, context, output: 65_536, rates: usd(input, cached, input, output), long: { above: 199_999, rates: usd(input * 2, cached * 2, input * 2, output * 2) }, efforts, effort });

/** The models of the providers that publish no list with prices a program could read. The strongest first. */
export const reviewedModels = {
  anthropic: [
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", context: M, output: K128, rates: usd(8, 0.2, 10, 40), efforts: TO_MAX, effort: "high" },
    { id: "claude-opus-5-6", name: "Claude Opus 5.6", context: M, output: K128, rates: usd(4, 0.2, 5, 20), efforts: TO_MAX, effort: "medium" },
    { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", context: M, output: K128, rates: usd(2, 0.1, 2.5, 10), efforts: TO_MAX, effort: "medium" },
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", context: M, output: K128, rates: usd(0.1, 0.01, 0.125, 0.5),
      long: { above: 100_000, rates: usd(0.5, 0.05, 0.625, 2.5) }, efforts: TO_MAX, effort: "medium" },
    { id: "claude-haiku-4-5-20251001", name: "Claude Haiku 4.5", context: 200_000, output: 64_000, rates: usd(1, 0.1, 1.25, 5), efforts: [] },
  ],
  openai: [
    gpt("gpt-6.3-astra", "GPT-6.3 Astra", [8, 0.4, 10, 40], TO_MAX, "medium"),
    gpt("gpt-6.2-sol", "GPT-6.2 Sol", [2, 0.1, 2.5, 10], TO_MAX, "medium"),
    gpt("gpt-6.1-terra", "GPT-6.1 Terra", [1, 0.05, 1.25, 5], ["none", ...TO_MAX], "medium"),
    gpt("gpt-6-luna", "GPT-6 Luna", [0.1, 0.01, 0.125, 0.5], ["none", ...TO_MAX], "medium"),
    { id: "gpt-5.4-mini-2026-03-17", name: "GPT-5.4 mini", context: 400_000, output: K128, rates: usd(0.75, 0.075, 0.75, 4.5),
      efforts: ["none", "low", "medium", "high", "xhigh"], effort: "none" },
  ],
  xai: [
    grok("grok-4.7", "Grok 4.7", 500_000, [2, 0.5, 6], ["low", "medium", "high", "xhigh"], "high"),
    grok("grok-4.3", "Grok 4.3", M, [1.25, 0.2, 2.5], ["none", "low", "medium", "high", "xhigh"], "low"),
  ],
  gemini: [
    gemini("gemini-4-carbon", "Gemini Carbon", [4, 0.2, 20], ["low", "medium", "high"], "medium"),
    gemini("gemini-4-neon", "Gemini Neon", [3, 0.15, 15], ["low", "medium", "high", "xhigh"], "high"),
    gemini("gemini-helium", "Gemini Helium", [1.5, 0.075, 7.5], ["minimal", "low", "medium", "high", "xhigh"], "high"),
    gemini("gemini-4-hydrogen", "Gemini Hydrogen", [1.5, 0.075, 7.5], ["low", "medium", "high", "xhigh"], "high"),
    // The price from January 1, 2027 on. Until then it is half of it.
    gemini("gemini-3.8-flash", "Gemini 3.8 Flash", [1.5, 0.15, 7.5], ["low", "medium", "high"], "medium"),
  ],
  // Peak prices. Outside of the peak hours it is half of them.
  deepseek: [
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", context: M, output: 384_000, rates: usd(1.32, 0.044, 1.32, 3.96), efforts: ["none", "low", "high", "max"], effort: "high" },
    { id: "deepseek-flash", name: "DeepSeek V4.1 Flash", context: M, output: 384_000, rates: usd(0.3, 0.006, 0.3, 1.2), efforts: ["none", "low", "high", "max"], effort: "high" },
  ],
} as const satisfies Record<string, readonly PaidModel[]>;

/** What a list with prices starts with, as it stood in it on 2026-12-23. */
const openCodeKey: PaidModel = { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", context: M, output: 384_000, rates: usd(0.12, 0.0024, 0.12, 0.48), efforts: ["low", "high", "max"], effort: "high", api: "chat" };
// The Go plan has DeepSeek only for a workspace that allows the region Global, and that is off at first.
const openCodeGo: PaidModel = { id: "hy4", name: "Hy4", context: 1_048_576, output: 65_536, rates: usd(0.834, 0.042, 0.834, 2.501), efforts: ["none", "high"], api: "chat" };
// It thinks unless it is told not to, and its provider answers at most 500,000 tokens. How Nous Portal wants the thinking of
// a tool loop back is written nowhere, so it is told not to.
const nousStart: PaidModel = { id: "qwen/qwen4-35b-a3b", name: "Qwen4 35B A3B", context: 500_000, output: 65_536, rates: usd(0.02, 0.02, 0.02, 0.15), efforts: ["none"], effort: "none" };

const start = (models: readonly PaidModel[], id: string, effort?: PaidEffort): PaidModelChoice => {
  const model = models.find(row => row.id === id)!, set = effort ?? model.effort;
  return { model, ...(set !== undefined && { effort: set }) };
};
const { anthropic, openai, xai, gemini: google, deepseek } = reviewedModels;

/** What an agent does paid jobs with until the seller chooses. */
export const startingModels: Readonly<Record<PaidRoomAgent, PaidModelChoice>> = {
  "claude-code": start(anthropic, "claude-haiku-4-5-20251001"),
  grok: start(xai, "grok-4.7"),
  opencode: start([openCodeKey], openCodeKey.id),
  "opencode-go": start([openCodeGo], openCodeGo.id, "none"),
  hermes: start([nousStart], nousStart.id),
  dsh: start(deepseek, "deepseek-flash"),
  antigravity: start(google, "gemini-3.8-flash"),
  "antigravity-business": start(google, "gemini-3.8-flash"),
  "codex-api": start(openai, "gpt-5.4-mini-2026-03-17"),
  "codex-plan": start(openai, "gpt-6-luna", "low"),
  "pi-openai": start(openai, "gpt-6-luna", "none"),
  "pi-anthropic": start(anthropic, "claude-haiku-4-5-20251001"),
  "pi-opencode": start([openCodeKey], openCodeKey.id),
  "pi-opencode-go": start([openCodeGo], openCodeGo.id, "none"),
};

/** Providers whose own list, with prices, is read instead. */
export const LISTED_PROVIDERS = ["opencode", "nous"] as const;
export type ListedProvider = (typeof LISTED_PROVIDERS)[number];
export const listedProvider = (agent: PaidRoomAgent): ListedProvider | null =>
  LISTED_PROVIDERS.find(provider => provider === paidAgentProviders[agent]) ?? null;

/** What the seller can choose from. For a provider with a list of its own that is this list, once it was read. */
export function modelsFor(agent: PaidRoomAgent, listed: readonly PaidModel[] = []): readonly PaidModel[] {
  const provider = paidAgentProviders[agent];
  switch (provider) {
    case "opencode": case "nous": return listed.length > 0 ? listed : [startingModels[agent].model];
    case "vertex": return reviewedModels.gemini;
    case "chatgpt": return reviewedModels.openai;
    default: return reviewedModels[provider];
  }
}

const ID = /^[A-Za-z0-9~][A-Za-z0-9._:/~@-]{0,119}$/;
const NAME = /^[\p{L}\p{N}][\p{L}\p{N} .,:;()+/_'&-]{0,79}$/u;
const whole = (value: unknown, least: number, most: number): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= least && value <= most;
const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** A thousand dollars for a million tokens. Nothing costs that much, and with it no sum below leaves the whole numbers. */
const DEAREST = ticks(1_000);
const rates = (value: unknown): value is PaidRates => record(value) && Object.keys(value).sort().join() === "cached,input,output,write" &&
  [value.input, value.cached, value.write, value.output].every(rate => whole(rate, 0, DEAREST)) && (value.input as number) > 0 && (value.output as number) > 0;

/** Whether this can be a model: for what comes out of a file or from a provider's list. A model without a price is none. */
export function isPaidModel(value: unknown): value is PaidModel {
  if (!record(value) || Object.keys(value).some(key => !["id", "name", "context", "output", "rates", "long", "efforts", "effort", "api"].includes(key))) return false;
  const { id, name, context, output, long, efforts, effort, api } = value;
  return typeof id === "string" && ID.test(id) && typeof name === "string" && NAME.test(name) &&
    whole(context, 4_096, 16_777_216) && whole(output, 1_024, context) && rates(value.rates) &&
    (long === undefined || (record(long) && Object.keys(long).sort().join() === "above,rates" && whole(long.above, 1, context) && rates(long.rates))) &&
    Array.isArray(efforts) && efforts.every((one, i) => PAID_EFFORTS.includes(one as PaidEffort) &&
      (i === 0 || PAID_EFFORTS.indexOf(one as PaidEffort) > PAID_EFFORTS.indexOf(efforts[i - 1] as PaidEffort))) &&
    (effort === undefined || efforts.includes(effort)) && (api === undefined || api === "chat" || api === "messages" || api === "responses");
}

/** A model with an effort of its own, or without one when it has none. */
export function isPaidModelChoice(value: unknown): value is PaidModelChoice {
  if (!record(value) || Object.keys(value).some(key => key !== "model" && key !== "effort") || !isPaidModel(value.model)) return false;
  return value.model.efforts.length === 0 ? value.effort === undefined : value.model.efforts.includes(value.effort as PaidEffort);
}

/** Anthropic and OpenAI take a tenth more when an account keeps its data in one region, and their answer does not always say so. */
const surcharge = (agent: PaidRoomAgent): number => ["anthropic", "openai", "chatgpt"].includes(paidAgentProviders[agent]) ? 1.1 : 1;
const dearest = ({ input, write }: PaidRates): number => Math.max(input, write);

/** What a call costs at most that sends `input` tokens and may answer with `output`. */
export function callTicks(agent: PaidRoomAgent, model: PaidModel, input: number, output: number): number {
  const paid = model.long && input > model.long.above ? model.long.rates : model.rates;
  return Math.ceil((input * dearest(paid) + output * paid.output) * surcharge(agent));
}

export interface PaidUsage { readonly input: number; readonly cached: number; readonly written: number; readonly output: number }
/** What a call did cost, by the tokens that the provider counted. `input` is what was neither read from nor written into its cache. */
export function usedTicks(agent: PaidRoomAgent, model: PaidModel, used: PaidUsage): number {
  const paid = model.long && used.input + used.cached + used.written > model.long.above ? model.long.rates : model.rates;
  return Math.ceil((used.input * paid.input + used.cached * paid.cached + used.written * paid.write + used.output * paid.output) * surcharge(agent));
}

/** An answer that is cut off is worth nothing, and with more effort a model thinks longer before it writes one. A call has room for at least so much. */
const LEAST_ANSWER: Readonly<Record<PaidEffort, number>> = { none: 8_192, minimal: 8_192, low: 8_192, medium: 16_384, high: 16_384, xhigh: 32_768, max: 65_536 };
export const leastAnswer = ({ model, effort }: { readonly model: Pick<PaidModel, "output">; readonly effort?: PaidEffort | undefined }): number =>
  Math.min(model.output, LEAST_ANSWER[effort ?? "none"]);

/**
 * What an agent itself puts into its first request, with its tools, in bytes, and 2 KiB for what a provider counts beside the
 * request (jobRoom/modelCall.ts). One byte of text is one token at most.
 *
 * Measured on 2026-12-23 with the programs that the rooms have: OpenCode 1.19.6 sends 9.7 KB, Pi 1.6.1 2.3 KB, DeepSeek Harness
 * 0.3.0-rc.2 4.9 KB, Codex 0.173.0 0.7 KB with a key and 1.5 KB with a plan. In their room (acp/slowModel.live.test.ts):
 * Grok Build 8.7 KB, Hermes 10.8 KB, Antigravity 17.1 KB.
 */
export const roomBytes: Readonly<Record<PaidRoomAgent, number>> = {
  "claude-code": 18 * 1024, grok: 16 * 1024, opencode: 16 * 1024, "opencode-go": 16 * 1024, hermes: 20 * 1024, dsh: 12 * 1024,
  antigravity: 24 * 1024, "antigravity-business": 24 * 1024, "codex-api": 8 * 1024, "codex-plan": 8 * 1024,
  "pi-openai": 8 * 1024, "pi-anthropic": 8 * 1024, "pi-opencode": 8 * 1024, "pi-opencode-go": 8 * 1024,
};

/** What the first call of a job costs at most: `baseTicks`, and `inputTicksPerByte` for each byte of the job's own text. */
export interface PaidFirstCall {
  readonly baseTicks: number;
  readonly inputTicksPerByte: number;
  /** For a job with more bytes than `above`. */
  readonly long?: { readonly above: number; readonly baseTicks: number; readonly inputTicksPerByte: number };
}
/** What the wallet goes by before it takes a job. */
export function firstCall(agent: PaidRoomAgent, choice: PaidModelChoice): PaidFirstCall {
  const { model } = choice, answer = leastAnswer(choice), own = roomBytes[agent];
  const at = (paid: PaidRates) => ({
    baseTicks: Math.ceil((own * dearest(paid) + answer * paid.output) * surcharge(agent)),
    inputTicksPerByte: Math.ceil(dearest(paid) * surcharge(agent)),
  });
  return { ...at(model.rates), ...(model.long && { long: { above: Math.max(0, model.long.above - own), ...at(model.long.rates) } }) };
}

/** The least a job has to leave for the model, in whole cents, rounded up. */
export const leastCents = (agent: PaidRoomAgent, choice: PaidModelChoice, promptBytes = 0): number => {
  const first = firstCall(agent, choice), paid = first.long && promptBytes > first.long.above ? first.long : first;
  return Math.ceil((paid.baseTicks + promptBytes * paid.inputTicksPerByte) / (TICKS_PER_DOLLAR / 100));
};

const MINUTE = 60_000;
const JOB_MS: Readonly<Record<PaidEffort, number>> = { none: 13 * MINUTE, minimal: 13 * MINUTE, low: 13 * MINUTE, medium: 13 * MINUTE, high: 30 * MINUTE, xhigh: 60 * MINUTE, max: 120 * MINUTE };
/** How long a job may take at this effort. Its own deadline and the seller's login can end it sooner. */
export const jobTime = ({ effort }: PaidModelChoice | Pick<PaidModelChoice, "effort">): number => JOB_MS[effort ?? "none"];

const EFFORT_WORDS: Readonly<Record<PaidEffort, string>> = { none: "no thinking", minimal: "minimal effort", low: "low effort", medium: "medium effort", high: "high effort", xhigh: "extra high effort", max: "max effort" };
export const effortWords = (effort: PaidEffort): string => EFFORT_WORDS[effort];
/** "Claude Opus 5.6, max effort". */
export const modelWords = ({ model, effort }: PaidModelChoice): string => effort === undefined ? model.name : `${model.name}, ${EFFORT_WORDS[effort]}`;
