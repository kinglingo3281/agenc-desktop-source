import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isPaidModel, isPaidModelChoice, startingModels, type PaidModel } from "../../shared/paidModels.js";
import { currentChoice, listedModels, nousModel, openCodeModel } from "./paidModelLists.js";

// Entries of the providers' own public lists, as they stood on 2026-12-23, without their descriptions.
const fixture = (name: "zen" | "go" | "nous"): { data: any[] } => JSON.parse(readFileSync(`tests/fixtures/paid-models/${name}.json`, "utf8"));
const zen = fixture("zen"), go = fixture("go"), nous = fixture("nous");
const entry = (list: { data: any[] }, id: string): any => structuredClone(list.data.find(row => row.id === id));
const usd = (...[input, cached, write, output]: [number, number, number, number]) => ({ input: Math.round(input * 1e4), cached: Math.round(cached * 1e4), write: Math.round(write * 1e4), output: Math.round(output * 1e4) });
const TODAY = "2026-12-23";

describe("an entry of OpenCode's lists", () => {
  it("becomes a model with its prices, limits and efforts", () => {
    expect(openCodeModel(entry(zen, "deepseek-v4.1-flash"))).toEqual({ id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash 1214", context: 1_000_000, output: 384_000,
      rates: usd(0.12, 0.0024, 0.12, 0.48), efforts: ["low", "high", "max"], api: "chat" });
    expect(openCodeModel(entry(zen, "hy4"))).toEqual({ id: "hy4", name: "Hy4", context: 1_048_576, output: 65_536, rates: usd(0.834, 0.042, 0.834, 2.501), efforts: ["none", "high"], api: "chat" });
    expect(openCodeModel(entry(zen, "kimi-k3.1-pro"))).toMatchObject({ effort: "max", efforts: ["low", "high", "max"] });
    // The step for long requests, and the price of the shortest time in the cache. A faster lane is never asked for.
    expect(openCodeModel(entry(zen, "gpt-6-luna"))).toEqual({ id: "gpt-6-luna", name: "GPT-6 Luna", context: 1_050_000, output: 128_000, rates: usd(0.1, 0.01, 0.125, 0.5),
      long: { above: 272_000, rates: usd(0.2, 0.02, 0.25, 0.75) }, efforts: ["none", "low", "medium", "high", "xhigh", "max"], api: "responses" });
  });

  it("counts a price that is higher at some hours or from some day on always, and never one that is lower", () => {
    expect(openCodeModel(entry(go, "deepseek-v4.1-flash"))!.rates).toEqual(usd(0.3, 0.006, 0.3, 1.2));
    const row = entry(zen, "hy4");
    const rates = (multipliers: unknown) => openCodeModel({ ...row, cost: { ...row.cost, multipliers } })?.rates;
    expect(rates([{ when: { date: { gte: "2027-01-01" } }, factor: 2 }, { when: { utc_days: { in: ["mon"] } }, factor: 1.5 }])).toEqual(usd(1.668, 0.084, 1.668, 5.002));
    expect(rates([{ when: { date: { lt: "2027-01-01" } }, factor: { text: { input: { price: 0.5, cache: { read: 0.5 } }, output: 3 } } }])).toEqual(usd(0.834, 0.042, 0.834, 7.503));
    expect(rates([{ when: { batch: { equals: true } }, factor: 9 }, { when: { service_tier: { equals: "priority" } }, factor: { text: 6 } }, { factor: 0.5 }])).toEqual(usd(0.834, 0.042, 0.834, 2.501));
    for (const factor of ["2", null, { text: "2" }, { text: { output: {} } }, -1]) expect(rates([{ when: { date: {} }, factor }]), JSON.stringify(factor)).toBeUndefined();
  });

  it("keeps thinking off where the list does not say how a thought goes back", () => {
    expect(openCodeModel(entry(zen, "mistral-large-4"))).toMatchObject({ efforts: ["none"], effort: "none" });
    expect(openCodeModel(entry(zen, "amazon-ergo-1.0"))).toBeNull();
  });

  it("has Claude at its efforts, and the others of the Messages API without their thinking", () => {
    expect(openCodeModel(entry(zen, "claude-opus-5-6"))).toEqual({ id: "claude-opus-5-6", name: "Claude Opus 5.6", context: 1_000_000, output: 128_000, rates: usd(4, 0.2, 5, 20),
      efforts: ["low", "medium", "high", "xhigh", "max"], effort: "medium", api: "messages" });
    expect(openCodeModel(entry(go, "claude-haiku-5-5"))).toMatchObject({ rates: usd(0.1, 0.01, 0.125, 0.5), long: { above: 100_000, rates: usd(0.5, 0.05, 0.625, 2.5) }, efforts: ["low", "medium", "high", "xhigh", "max"], api: "messages" });
    for (const [list, id] of [[zen, "qwen3.6-plus"], [go, "qwen3.8-max"], [go, "minimax-m3"]] as const) expect(openCodeModel(entry(list, id)), id).toMatchObject({ efforts: ["none"], effort: "none", api: "messages" });
    // Claude before 4.6 thinks only for a number of tokens. Nobody asks it to, so there is nothing to switch off.
    for (const id of ["claude-opus-4-5", "claude-haiku-4-5"]) {
      expect(openCodeModel(entry(zen, id)), id).toMatchObject({ efforts: [], api: "messages" });
      expect(openCodeModel(entry(zen, id)), id).not.toHaveProperty("effort");
    }
  });

  it("is left out when it is free, learns from what it is sent, is no chat model with tools, or speaks an API that we do not", () => {
    for (const id of ["big-pickle", "jev-1.16", "gpt-image-2.5-sunburst", "gemini-3.8-flash"]) expect(openCodeModel(entry(zen, id)), id).toBeNull();
    for (const id of ["beam-contributor", "iceman-contributor-free"]) expect(openCodeModel(entry(go, id)), id).toBeNull();
    const hy4 = entry(go, "hy4");
    expect(openCodeModel(hy4)).not.toBeNull();
    expect(openCodeModel({ ...hy4, go: { ...hy4.go, training: true } })).toBeNull();
    expect(openCodeModel({ ...hy4, capabilities: { ...hy4.capabilities, tools: { supported: false } } })).toBeNull();
    expect(openCodeModel({ ...hy4, status: "deprecated" })).toBeNull();
  });

  it("is left out when anything about its money is not as we know it", () => {
    const luna = entry(zen, "gpt-6-luna"), { input, output } = luna.cost.text;
    const text = (more: object) => openCodeModel({ ...luna, cost: { ...luna.cost, text: { input, output, ...more } } });
    expect(text({})).not.toBeNull();
    for (const more of [{ input: { ...input, price: "0.1" } }, { input: { ...input, price: 0 } }, { input: { ...input, price: -1 } }, { output: { ...output, price: null } }, { input: { ...input, price: 1e9 } },
      { input: { ...input, overrides: [...input.overrides, ...input.overrides] } }, { input: { ...input, overrides: [{ when: { context: { gt: 200_000 } }, price: 1 }] } },
      { output: { ...output, overrides: [{ when: { context: { gt: 272_000 }, utc_days: {} }, price: 1 }] } }, { output: { ...output, overrides: [{ when: { region: "eu" }, price: 1 }] } }])
      expect(text(more), JSON.stringify(more)).toBeNull();
    for (const limit of [undefined, {}, { context: 1_050_000 }, { context: "1050000", output: 128_000 }, { context: 1_000, output: 10_000 }]) expect(openCodeModel({ ...luna, limit }), JSON.stringify(limit)).toBeNull();
    for (const strange of [null, [], "x", {}, { ...luna, id: "../../x" }, { ...luna, name: "A\nB" }, { ...luna, id: 7 }]) expect(openCodeModel(strange)).toBeNull();
  });
});

describe("an entry of Nous Portal's list", () => {
  it("becomes a model with its prices for a million tokens and the least of its limits", () => {
    expect(nousModel(entry(nous, "qwen/qwen4-35b-a3b"), TODAY)).toEqual(startingModels.hermes.model);
    expect(nousModel(entry(nous, "mistralai/codestral-2508"), TODAY)).toEqual({ id: "mistralai/codestral-2508", name: "Codestral 2508", context: 256_000, output: 204_800, rates: usd(0.3, 0.03, 0.3, 0.9), efforts: [] });
    expect(nousModel(entry(nous, "x-ai/grok-4.7"), TODAY)).toMatchObject({ context: 500_000, output: 65_536, rates: usd(2, 0.5, 2, 6), efforts: [] });
    expect(nousModel(entry(nous, "x-ai/grok-4.3"), TODAY)).toMatchObject({ rates: usd(1.25, 0.2, 1.25, 2.5), long: { above: 199_999, rates: usd(2.5, 0.4, 2.5, 5) }, efforts: ["none"], effort: "none" });
    expect(nousModel(entry(nous, "openai/gpt-5.4"), TODAY)).toMatchObject({ long: { above: 271_999 } });
  });

  it("counts the price of the dearest hours", () => {
    expect(nousModel(entry(nous, "deepseek/deepseek-v4-pro-0813"), TODAY)!.rates).toEqual(usd(1.32, 0.044, 1.32, 3.96));
  });

  it("is left out when it is free, a batch, another name, has several steps, or thinks whether it is asked to or not", () => {
    for (const id of ["anthropic/claude-opus-5.6:batch", "~openai/gpt-sol-latest", "upstage/solar-mini-4-5:free", "scaledown/toolcall-fast", "google/gemini-nano-banana-3", "qwen/qwen3.7-flash",
      "anthropic/claude-opus-5.6", "qwen/qwen3-32b"]) expect(nousModel(entry(nous, id), TODAY), id).toBeNull();
    const row = entry(nous, "mistralai/codestral-2508");
    expect(nousModel({ ...row, expiration_date: "2026-12-23" }, TODAY)).toBeNull();
    expect(nousModel({ ...row, expiration_date: "2026-12-24" }, TODAY)).not.toBeNull();
    for (const pricing of [{ ...row.pricing, prompt: "free" }, { ...row.pricing, prompt: 0.0000003 }, { ...row.pricing, completion: undefined }, { ...row.pricing, request: "0.01" },
      { ...row.pricing, overrides: [{ prompt: "0.1" }] }, { ...row.pricing, overrides: [{ min_prompt_tokens: 5, utc_start: 1, prompt: "0.1" }] }]) expect(nousModel({ ...row, pricing }, TODAY), JSON.stringify(pricing)).toBeNull();
    expect(nousModel({ ...row, supported_parameters: ["temperature"] }, TODAY)).toBeNull();
    expect(nousModel({ ...row, endpoints: ["/api/v1/embeddings"] }, TODAY)).toBeNull();
  });
});

describe("the lists as they are read and kept", () => {
  let folder = "";
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "paid-models-")); });
  afterEach(() => { rmSync(folder, { recursive: true, force: true }); });
  const lists: Record<string, unknown> = { "https://opencode.ai/zen/v1/models": zen, "https://opencode.ai/zen/go/v1/models": go, "https://inference-api.nousresearch.com/v1/models": nous };
  const online = () => vi.fn<typeof fetch>(async url => Response.json(lists[String(url)]));
  const offline = () => vi.fn<typeof fetch>(async () => { throw new TypeError("fetch failed"); });
  const HOUR = 3_600_000;

  it("come from the provider's own public address, without a login, and each agent has its own", async () => {
    const send = online();
    const zenModels = await listedModels("opencode", folder, send);
    expect(zenModels.map(row => row.id)).toEqual(["deepseek-v4.1-flash", "hy4", "mistral-large-4", "gpt-6-luna", "grok-4.7", "kimi-k3.1-pro", "claude-opus-5-6", "claude-haiku-4-5", "claude-opus-4-5", "qwen3.6-plus"]);
    expect((await listedModels("opencode-go", folder, send)).map(row => row.id)).toEqual(["deepseek-v4.1-flash", "hy4", "minimax-m3", "kimi-k3.2-flash", "claude-haiku-5-5", "qwen3.8-max"]);
    expect((await listedModels("hermes", folder, send)).length).toBeGreaterThan(3);
    // Pi has the same lists, and the provider's own name stands for its key.
    for (const [which, same] of [["pi-opencode", "opencode"], ["pi-opencode-go", "opencode-go"], ["nous", "hermes"]] as const) expect(await listedModels(which, folder, send)).toEqual(await listedModels(same, folder, send));
    expect(send.mock.calls.map(([url]) => url)).toEqual(Object.keys(lists));
    for (const [, init] of send.mock.calls) {
      expect(init).toMatchObject({ redirect: "error", credentials: "omit", signal: expect.any(AbortSignal) });
      expect([...new Headers(init!.headers).keys()].sort()).toEqual(["accept", "user-agent"]);
      expect(init!.method ?? "GET").toBe("GET");
    }
    for (const which of ["claude-code", "grok", "codex-plan", "antigravity"] as const) expect(await listedModels(which, folder, send)).toEqual([]);
    expect(zenModels.every(isPaidModel)).toBe(true);
  });

  it("have the models that paid jobs start with, at those prices", async () => {
    for (const agent of ["opencode", "opencode-go", "hermes"] as const) {
      const { model } = startingModels[agent], row = (await listedModels(agent, folder, online())).find(one => one.id === model.id)!;
      expect({ ...row, name: model.name, effort: undefined }).toEqual({ ...model, effort: undefined });
    }
  });

  it("are read again after a day, or when a person opens them, and otherwise not", async () => {
    const send = online();
    let at = Date.parse("2026-12-23T12:00:00Z");
    const now = () => at;
    await listedModels("opencode", folder, send, { now });
    at += 23 * HOUR;
    await listedModels("opencode", folder, send, { now });
    expect(send).toHaveBeenCalledTimes(1);
    await listedModels("opencode", folder, send, { now, fresh: true });
    expect(send).toHaveBeenCalledTimes(2);
    at += 24 * HOUR;
    await Promise.all([listedModels("opencode", folder, send, { now }), listedModels("pi-opencode", folder, send, { now })]);
    expect(send).toHaveBeenCalledTimes(3);
    // A clock that went back knows nothing about the age of the list.
    at -= 300 * HOUR;
    await listedModels("opencode", folder, send, { now });
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("count as they were kept while the provider cannot be reached or says something else", async () => {
    let at = Date.parse("2026-12-23T12:00:00Z");
    const now = () => at, before = await listedModels("opencode", folder, online(), { now });
    const huge = "x".repeat(4 * 1024 * 1024 + 1);
    for (const send of [offline(), vi.fn(async () => new Response("no", { status: 500 })), vi.fn(async () => new Response("<html>")), vi.fn(async () => Response.json({ data: [] })), vi.fn(async () => Response.json({ data: [{ id: "x" }] })),
      vi.fn(async () => Response.json({ data: zen.data, pad: huge }))]) {
      at += 30 * HOUR;
      expect(await listedModels("opencode", folder, send as typeof fetch, { now })).toEqual(before);
      expect(send).toHaveBeenCalledTimes(1);
      // Not again at once, but as soon as a person asks.
      await listedModels("opencode", folder, send as typeof fetch, { now });
      expect(send).toHaveBeenCalledTimes(1);
      await listedModels("opencode", folder, send as typeof fetch, { now, fresh: true });
      expect(send).toHaveBeenCalledTimes(2);
    }
    expect(await listedModels("nous", folder, offline(), { now })).toEqual([]);
  });

  it("are kept in one small private file each, and nothing but a list that we wrote is taken from it", async () => {
    await listedModels("opencode", folder, online());
    expect(readdirSync(folder)).toEqual([".paid-models-opencode.json"]);
    const file = join(folder, ".paid-models-opencode.json"), text = readFileSync(file, "utf8");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    const { read, models } = JSON.parse(text) as { read: number; models: PaidModel[] };
    for (const bad of ["", "{", "[]", JSON.stringify({ read, models: [] }), JSON.stringify({ models }), JSON.stringify({ read, models: [{ ...models[0], rates: { ...models[0]!.rates, output: 0 } }] })]) {
      writeFileSync(file, bad);
      expect(await listedModels("opencode", folder, offline(), { fresh: true }), bad.slice(0, 40)).toEqual([]);
    }
    if (process.platform === "win32") return;
    const elsewhere = join(folder, "elsewhere");
    writeFileSync(elsewhere, text);
    rmSync(file);
    symlinkSync(elsewhere, file);
    expect(await listedModels("opencode", folder, offline(), { fresh: true })).toEqual([]);
  });

  it("give a choice its price of today, and none for a model or an effort that is gone", async () => {
    const listed = await listedModels("opencode", folder, online()), hy4 = listed.find(row => row.id === "hy4")!;
    const cheap = { model: { ...hy4, rates: { ...hy4.rates, input: 1 } }, effort: "high" as const };
    expect(currentChoice(cheap, listed)).toEqual({ model: hy4, effort: "high" });
    expect(isPaidModelChoice(currentChoice(cheap, listed))).toBe(true);
    expect(currentChoice({ model: { ...hy4, id: "kimi-k2.7-code" }, effort: "high" }, listed)).toBeNull();
    expect(currentChoice({ ...cheap, effort: "max" }, listed)).toBeNull();
    expect(currentChoice({ model: hy4 }, listed)).toBeNull();
  });
});
