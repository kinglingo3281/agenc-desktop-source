import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import {
  OPENROUTER_BODY_LIMIT_BYTES,
  OPENROUTER_MODELS_URL,
  OPENROUTER_TIMEOUT_MS,
  OPENROUTER_ZDR_ENDPOINTS_URL,
  OPENROUTER_ZDR_REUSE_MS,
  OpenRouterModelDiscovery,
  openRouterModelHasZdrEndpoint,
  openRouterZeroDataRetentionSetting,
  parseOpenRouterListing,
  parseOpenRouterZdrEndpoints,
} from "../src/main/openrouter-model-discovery.js";

// Real rows of OpenRouter's public listing and zero-retention list, read
// without a key on 2026-11-22 and trimmed to the fields the parser reads.
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`./fixtures/openrouter/${name}`, import.meta.url), "utf8"));
const LISTING = fixture("models.json") as { data: Record<string, unknown>[] };
const ZDR = fixture("zdr.json");

type FetchCall = [string, RequestInit];

function server(routes: {
  readonly listing?: () => Response | Promise<Response>;
  readonly zdr?: () => Response | Promise<Response>;
} = {}) {
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url === OPENROUTER_MODELS_URL) return (routes.listing ?? (() => Response.json(LISTING)))();
    if (url === OPENROUTER_ZDR_ENDPOINTS_URL) return (routes.zdr ?? (() => Response.json(ZDR)))();
    throw new Error(`unexpected ${url}`);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls: () => fetchImpl.mock.calls as unknown as FetchCall[] };
}

describe("OpenRouter's listing", () => {
  it("keeps every chat model in the listing's order, whatever its name", () => {
    const models = parseOpenRouterListing(LISTING)!.map((entry) => entry.model);
    // The name rule Desktop used hid these: "image", "audio".
    expect(models).toEqual(LISTING.data.map((row) => row.id));
    expect(models).toContain("google/gemini-3-pro-image");
    expect(models).toContain("openai/gpt-audio");
  });

  it("reads what each model takes from the listing's own fields, as Core does", () => {
    const facts = new Map(parseOpenRouterListing(LISTING)!.map((entry) => [entry.model, entry.detail]));
    expect(facts.get("thinkingmachines/inkling-2-mini")).toEqual({
      label: "Thinking Machines: Inkling 2 Mini", contextWindow: 1_048_576,
      vision: true, tools: true, thinking: true, free: false,
      efforts: ["max", "high", "medium", "low", "minimal", "none"], defaultEffort: "high", priced: true,
    });
    expect(facts.get("perplexity/sonar")).toMatchObject({ tools: false, vision: true, thinking: false, free: false });
    expect(facts.get("x-ai/grok-4.20-multi-agent")).toMatchObject({ tools: false, thinking: true });
    // `:free` suffix, and zero prices without one.
    expect(facts.get("nvidia/nemotron-3.5-super-vl:free")).toMatchObject({ free: true, tools: true });
    expect(facts.get("openrouter/free")).toMatchObject({ free: true });
    // OpenRouter's announced end.
    expect(facts.get("openai/o3")).toMatchObject({ retiresOn: "2026-12-11" });
    // Served only through the batch API.
    expect(facts.get("openai/gpt-6.2-astra:batch")).toMatchObject({ chat: false, tools: true });
    expect(facts.get("openai/gpt-6.2-astra:batch")?.label).toBe("OpenAI: GPT-6.2 Astra (batch)");
    expect(facts.get("x-ai/grok-4.5")).not.toHaveProperty("chat");
  });

  it("leaves out only a model that declares no text output", () => {
    const rows = parseOpenRouterListing({ data: [
      { id: "vendor/painter", architecture: { output_modalities: ["image"] } },
      { id: "vendor/talker", architecture: { output_modalities: ["text", "audio"] } },
      { id: "vendor/undeclared" },
      { id: "vendor/empty", architecture: { output_modalities: [] } },
    ] })!;
    expect(rows.map((entry) => entry.model)).toEqual(["vendor/talker", "vendor/undeclared", "vendor/empty"]);
  });

  it.each([
    ["no rows", { data: [] }],
    ["no data", { models: [] }],
    ["a row without an id", { data: [{ id: "vendor/ok" }, { name: "Nameless" }] }],
    ["an id with a space", { data: [{ id: "vendor/a b" }] }],
    ["an id with a control character", { data: [{ id: "vendor/a\u0007" }] }],
    ["a repeated id", { data: [{ id: "vendor/a" }, { id: "vendor/a" }] }],
    ["a repeated id that is not a chat model", { data: [{ id: "vendor/a", architecture: { output_modalities: ["image"] } }, { id: "vendor/a" }] }],
  ])("refuses a listing with %s, like Core", (_name, body) => {
    expect(parseOpenRouterListing(body)).toBeUndefined();
  });

  it("does not show a name that carries control or direction characters", () => {
    const [plain, reordered] = parseOpenRouterListing({ data: [
      { id: "vendor/a", name: "Vendor: A" },
      { id: "vendor/b", name: "Vendor: ‮B" },
    ] })!;
    expect(plain?.detail.label).toBe("Vendor: A");
    expect(reordered?.detail).not.toHaveProperty("label");
  });
});

describe("OpenRouter's zero-retention list", () => {
  it("answers by model id, as Core's check does", () => {
    const endpoints = parseOpenRouterZdrEndpoints(ZDR)!;
    expect(openRouterModelHasZdrEndpoint(endpoints, "x-ai/grok-4.5")).toBe(true);
    expect(openRouterModelHasZdrEndpoint(endpoints, "openai/o3")).toBe(false);
    // A sorting variant answers for its base model; :free is its own endpoint.
    expect(openRouterModelHasZdrEndpoint(endpoints, "x-ai/grok-4.5:nitro")).toBe(true);
    expect(openRouterModelHasZdrEndpoint(endpoints, "x-ai/grok-4.5:free")).toBe(false);
    // A router picks its model per request: the list cannot answer for it.
    expect(openRouterModelHasZdrEndpoint(endpoints, "openrouter/auto")).toBeUndefined();
    expect(openRouterModelHasZdrEndpoint(endpoints, "~x-ai/grok-latest")).toBeUndefined();
    expect(parseOpenRouterZdrEndpoints({ data: [] })).toBeUndefined();
    expect(parseOpenRouterZdrEndpoints({ error: "x" })).toBeUndefined();
  });

  it("follows the setting Core reads: on unless it is false", async () => {
    expect(await openRouterZeroDataRetentionSetting(async () => "false")).toBe(false);
    expect(await openRouterZeroDataRetentionSetting(async () => " FALSE ")).toBe(false);
    expect(await openRouterZeroDataRetentionSetting(async () => "true")).toBe(true);
    expect(await openRouterZeroDataRetentionSetting(async () => "")).toBe(true);
    expect(await openRouterZeroDataRetentionSetting(async () => { throw Error("cli"); })).toBe(true);
  });
});

describe("OpenRouter discovery", () => {
  it("lists with the key from the fixed host, and reads the public zero-retention list without it", async () => {
    const { fetchImpl, calls } = server();
    const result = await new OpenRouterModelDiscovery({ fetchImpl })
      .discover({ apiKey: "synthetic-openrouter-key", zeroDataRetention: true });
    expect(result.ok).toBe(true);
    expect(result.models).toEqual(LISTING.data.map((row) => row.id));
    const [listing, zdr] = [
      calls().find(([url]) => url === OPENROUTER_MODELS_URL)!,
      calls().find(([url]) => url === OPENROUTER_ZDR_ENDPOINTS_URL)!,
    ];
    expect(listing[1]).toMatchObject({
      headers: { Authorization: "Bearer synthetic-openrouter-key" }, redirect: "error", credentials: "omit",
    });
    expect(zdr[1]).toMatchObject({ redirect: "error", credentials: "omit" });
    expect(zdr[1]).not.toHaveProperty("headers");
    expect(JSON.stringify(result)).not.toContain("synthetic-openrouter-key");
  });

  it("marks the models no zero-retention endpoint serves while the setting is on", async () => {
    const { fetchImpl } = server();
    const result = await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention: true });
    const marked = result.models.filter((model) => result.details?.[model]?.zeroRetention === false);
    expect(marked).toEqual([
      "nvidia/nemotron-3.5-super-vl:free", "openai/gpt-6.2-astra:batch", "openai/o3", "openai/gpt-audio", "tencent/hy4-flash",
    ]);
    // Routers are not marked; models with an endpoint carry no mark at all.
    expect(result.details?.["openrouter/auto"]).not.toHaveProperty("zeroRetention");
    expect(result.details?.["x-ai/grok-4.5"]).not.toHaveProperty("zeroRetention");
  });

  it("neither reads nor marks zero retention while the setting is off", async () => {
    const { fetchImpl, calls } = server();
    const result = await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention: false });
    expect(calls().map(([url]) => url)).toEqual([OPENROUTER_MODELS_URL]);
    expect(Object.values(result.details ?? {}).some((detail) => "zeroRetention" in detail)).toBe(false);
  });

  it("downloads the listing while Core's setting is still being read", async () => {
    const { fetchImpl, calls } = server();
    let answer: (on: boolean) => void = () => {};
    const setting = new Promise<boolean>((resolve) => { answer = resolve; });
    const pending = new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention: setting });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls().map(([url]) => url)).toEqual([OPENROUTER_MODELS_URL]);
    answer(true);
    const result = await pending;
    expect(calls().map(([url]) => url)).toEqual([OPENROUTER_MODELS_URL, OPENROUTER_ZDR_ENDPOINTS_URL]);
    expect(result.details?.["openai/o3"]?.zeroRetention).toBe(false);
    // A setting that cannot be read counts as Core's default, on.
    const refused = await new OpenRouterModelDiscovery({ fetchImpl })
      .discover({ apiKey: "k", zeroDataRetention: Promise.reject(new Error("cli")) });
    expect(refused.details?.["openai/o3"]?.zeroRetention).toBe(false);
  });

  it("lists the public catalog without a key", async () => {
    const { fetchImpl, calls } = server();
    expect((await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: null, zeroDataRetention: false })).ok).toBe(true);
    expect(calls()[0]?.[1]).not.toHaveProperty("headers");
  });

  it("reuses the zero-retention list for ten minutes, and keeps it when a later read fails", async () => {
    let now = 1_000_000;
    let zdrAnswer = (): Response => Response.json(ZDR);
    const { fetchImpl, calls } = server({ zdr: () => zdrAnswer() });
    const discovery = new OpenRouterModelDiscovery({ fetchImpl, now: () => now });
    const zdrReads = () => calls().filter(([url]) => url === OPENROUTER_ZDR_ENDPOINTS_URL).length;
    await discovery.discover({ apiKey: "k", zeroDataRetention: true });
    now += OPENROUTER_ZDR_REUSE_MS - 1;
    await discovery.discover({ apiKey: "k", zeroDataRetention: true });
    expect(zdrReads()).toBe(1);
    now += 1;
    zdrAnswer = () => new Response("upstream trouble", { status: 503 });
    const after = await discovery.discover({ apiKey: "k", zeroDataRetention: true });
    expect(zdrReads()).toBe(2);
    expect(after.details?.["openai/o3"]?.zeroRetention).toBe(false);
  });

  it("leaves models unchecked when the zero-retention list was never read", async () => {
    const { fetchImpl } = server({ zdr: () => new Response("<html>", { status: 200 }) });
    const result = await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention: true });
    expect(result.ok).toBe(true);
    expect(Object.values(result.details ?? {}).some((detail) => "zeroRetention" in detail)).toBe(false);
  });

  it("keeps the last good listing for the same key when a later read fails", async () => {
    let fail = false;
    const { fetchImpl } = server({ listing: () => fail ? new Response(null, { status: 502 }) : Response.json(LISTING) });
    const discovery = new OpenRouterModelDiscovery({ fetchImpl });
    const first = await discovery.discover({ apiKey: "key-a", zeroDataRetention: false });
    fail = true;
    expect(await discovery.discover({ apiKey: "key-a", zeroDataRetention: false })).toEqual(first);
    // Another key never sees it.
    expect(await discovery.discover({ apiKey: "key-b", zeroDataRetention: false })).toEqual({
      ok: false, models: [], error: "OpenRouter's model list failed (HTTP 502).",
    });
  });

  it.each([
    [new Response("bad key: synthetic-openrouter-key", { status: 401 }), "OpenRouter rejected this key. Check your API key."],
    [new Response("slow down", { status: 429 }), "OpenRouter is rate limiting requests. Try again shortly."],
    [new Response("<html>oops</html>", { status: 200 }), "Could not load OpenRouter's model list. Try again."],
    [Response.json({ data: [{ id: "a b" }] }), "Could not load OpenRouter's model list. Try again."],
  ])("fails with a fixed sentence, never the server's text: %#", async (answer, error) => {
    const { fetchImpl } = server({ listing: () => answer });
    const result = await new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "synthetic-openrouter-key", zeroDataRetention: false });
    expect(result).toEqual({ ok: false, models: [], error });
    expect(JSON.stringify(result)).not.toMatch(/synthetic|oops|slow down|html/);
  });

  it("refuses a redirect and an answer over the byte limit", async () => {
    const redirect = server({ listing: () => { throw new TypeError("fetch failed", { cause: Error("unexpected redirect") }); } });
    expect((await new OpenRouterModelDiscovery({ fetchImpl: redirect.fetchImpl }).discover({ apiKey: "k", zeroDataRetention: false })).error)
      .toBe("Could not load OpenRouter's model list. Try again.");
    const huge = new Uint8Array(OPENROUTER_BODY_LIMIT_BYTES + 1).fill(32);
    const oversized = server({ listing: () => new Response(huge) });
    expect(await new OpenRouterModelDiscovery({ fetchImpl: oversized.fetchImpl }).discover({ apiKey: "k", zeroDataRetention: false }))
      .toEqual({ ok: false, models: [], error: "Could not load OpenRouter's model list. Try again." });
  });

  it("gives up at its deadline", async () => {
    vi.useFakeTimers();
    try {
      const stalled = server({ listing: () => new Promise<Response>(() => {}) });
      // The stalled request rejects only through its abort signal.
      const fetchImpl = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input) === OPENROUTER_MODELS_URL
        ? new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
        })
        : stalled.fetchImpl(input, init)) as unknown as typeof fetch;
      const pending = new OpenRouterModelDiscovery({ fetchImpl }).discover({ apiKey: "k", zeroDataRetention: false });
      await vi.advanceTimersByTimeAsync(OPENROUTER_TIMEOUT_MS);
      expect(await pending).toEqual({ ok: false, models: [], error: "OpenRouter did not respond in time. Try again." });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shares one read between pickers that ask at once", async () => {
    const { fetchImpl, calls } = server();
    const discovery = new OpenRouterModelDiscovery({ fetchImpl });
    await Promise.all([
      discovery.discover({ apiKey: "k", zeroDataRetention: true }),
      discovery.discover({ apiKey: "k", zeroDataRetention: true }),
    ]);
    expect(calls().map(([url]) => url).sort()).toEqual([OPENROUTER_MODELS_URL, OPENROUTER_ZDR_ENDPOINTS_URL].sort());
  });
});
