import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import { CEREBRAS_API_BASE_URL } from "../src/shared/cerebrasProvider.js";
import { META_API_BASE_URL } from "../src/shared/metaProvider.js";
import { QWEN_API_BASE_URL, QWEN_TOKEN_PLAN_API_BASE_URL } from "../src/shared/qwenProvider.js";
import { ZAI_API_BASE_URL, ZAI_CODING_PLAN_API_BASE_URL } from "../src/shared/zaiProvider.js";
import { readFileSync } from "node:fs";
import { OPENROUTER_MODELS_URL, OPENROUTER_ZDR_ENDPOINTS_URL } from "../src/main/openrouter-model-discovery.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  getKey: vi.fn(),
  decryptKeys: vi.fn(),
  fetch: vi.fn(),
  openaiAuthStatus: vi.fn(),
  openaiModels: vi.fn(),
  configGet: vi.fn(),
  kimiModels: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/unused/provider-model-discovery", getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  getProviderKey: mocks.getKey,
  decryptProviderKeys: mocks.decryptKeys,
  listProviderKeys: () => [], setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { REVIEWED_MODEL_METADATA } from "../src/shared/reviewedModelMetadata.js";
import { registerIpc } from "../src/main/ipc.js";

function probe(provider = "meta", url = "https://api.meta.ai/v1", env = "MODEL_API_KEY"): Promise<unknown> {
  const handler = mocks.handlers.get("agenc:probeLocalModels");
  if (!handler) throw Error("Model discovery IPC handler missing");
  return Promise.resolve(handler({}, provider, url, env));
}

let home = "";
const config = (text: string): void => writeFileSync(join(home, "config.toml"), text);

describe("provider model discovery credentials and timeout", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.kimiModels.mockReset();
    mocks.configGet.mockReset().mockRejectedValue(Error("discovery reads no Core setting"));
    mocks.getKey.mockReset(); mocks.decryptKeys.mockReset(); mocks.fetch.mockReset();
    mocks.openaiAuthStatus.mockReset(); mocks.openaiModels.mockReset();
    vi.stubGlobal("fetch", mocks.fetch);
    // No endpoint variable from the developer's shell may decide where a key goes.
    for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$/.test(name)) vi.stubEnv(name, "");
    vi.stubEnv("MODEL_API_KEY", "synthetic-launch-key");
    home = mkdtempSync(join(tmpdir(), "agenc-discovery-home-"));
    vi.stubEnv("AGENC_HOME", home);
    registerIpc({
      kimiModels: mocks.kimiModels, configGet: mocks.configGet, setPush: vi.fn(), openaiAuthStatus: mocks.openaiAuthStatus, openaiModels: mocks.openaiModels,
    } as unknown as DaemonBridge, {} as BrowserPane);
  });
  afterEach(() => {
    vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("rejects retired GitHub Models discovery before reading a Copilot token", async () => {
    expect(await probe("github", "https://models.github.ai", "GITHUB_TOKEN")).toEqual({
      ok: false, models: [], error: "Provider does not support model discovery",
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  const veniceRow = (id: string, extra: Record<string, unknown> = {}, capabilities: Record<string, unknown> = { supportsFunctionCalling: true }) =>
    ({ id, type: "text", model_spec: { capabilities, offline: false, ...extra } });

  it("discovers Venice models with its own key on its fixed endpoint, by Core's rule", async () => {
    mocks.getKey.mockReturnValue("synthetic-venice-key");
    mocks.fetch.mockResolvedValue(Response.json({ object: "list", type: "text", data: [
      veniceRow("qwen3-5-35b-a3b"),
      veniceRow("zai-org-glm-5-2", { traits: ["default", "function_calling_default"] }),
      veniceRow("no-tools", {}, { supportsFunctionCalling: false }),
      veniceRow("unspecified", {}, {}),
      veniceRow("gone", { offline: true }),
      // Core's VENICE_TOOL_CALLS_NOT_DELIVERED: listed with tools, never calls one.
      veniceRow("qwen3-6-35b-a3b"),
      { id: "legacy", type: "text" },
      { id: "flux", type: "image", model_spec: { capabilities: { supportsFunctionCalling: true } } },
      { id: "", type: "text" }, { id: 42, type: "text" }, null,
      veniceRow("qwen3-5-35b-a3b"),
    ] }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY"))
      .toMatchObject({ ok: true, models: ["zai-org-glm-5-2", "qwen3-5-35b-a3b"] });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("VENICE_API_KEY");
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    // The Custom endpoint's setting no longer decides anything for Venice.
    expect(mocks.configGet).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.venice.ai/api/v1/models?type=text", expect.objectContaining({
      method: "GET", headers: { Authorization: "Bearer synthetic-venice-key", Accept: "application/json" },
      redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
    }));
  });

  it("discovers abliteration.ai models with ABLIT_KEY on its fixed endpoint, default first", async () => {
    mocks.getKey.mockReturnValue("synthetic-ablit-key");
    const [first, second] = Object.keys(REVIEWED_MODEL_METADATA.abliteration) as [string, string];
    const row = (id: string, extra: Record<string, unknown> = {}) => ({ id, access: { available: true, locked: false }, is_ready: true,
      output_modalities: ["text"], supported_features: ["tools", "reasoning"], ...extra });
    mocks.fetch.mockResolvedValue(Response.json({ data: [
      row(second), row(first),
      row("locked-model", { access: { available: true, locked: true } }), row("warming", { is_ready: false }),
      row("no-tools", { supported_features: ["reasoning"] }), row("image-out", { output_modalities: ["image"] }),
      row("future-model"),
    ] }));
    expect(await probe("abliteration", "https://api.abliteration.ai/v1", "ABLIT_KEY"))
      .toMatchObject({ ok: true, models: [first, second, "future-model"] });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("ABLIT_KEY");
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.abliteration.ai/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-ablit-key", Accept: "application/json" }, redirect: "error", credentials: "omit",
    }));
  });

  it.each([
    { provider: "venice", url: "https://example.invalid/api/v1", env: "VENICE_API_KEY", error: "Hosted model discovery endpoint is not allowed" },
    // The old preset's shared slot is no longer Venice's key.
    { provider: "venice", url: "https://api.venice.ai/api/v1", env: "OPENAI_COMPATIBLE_API_KEY", error: "Hosted model discovery credential is not allowed" },
    { provider: "abliteration", url: "https://api.abliteration.ai.evil.invalid/v1", env: "ABLIT_KEY", error: "Hosted model discovery endpoint is not allowed" },
    { provider: "abliteration", url: "https://api.abliteration.ai/v1", env: "OPENAI_API_KEY", error: "Hosted model discovery credential is not allowed" },
  ])("rejects a substituted host or credential before reading any key: %j", async ({ provider, url, env, error }) => {
    expect(await probe(provider, url, env)).toEqual({ ok: false, models: [], error });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY", "Venice AI"],
    ["abliteration", "https://api.abliteration.ai/v1", "ABLIT_KEY", "abliteration.ai"],
  ] as const)("asks for a %s key without sending a request when none is saved or launched", async (provider, url, key, name) => {
    mocks.getKey.mockReturnValue(undefined);
    vi.stubEnv(key, "");
    expect(await probe(provider, url, key)).toEqual({ ok: false, models: [], error: `Add your ${name} API key to load models.` });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("uses a launch-time Venice key only when none is saved", async () => {
    mocks.getKey.mockReturnValue(undefined);
    vi.stubEnv("VENICE_API_KEY", "synthetic-launch-venice-key");
    mocks.fetch.mockResolvedValue(Response.json({ data: [veniceRow("zai-org-glm-5-2")] }));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY")).toMatchObject({ ok: true, models: ["zai-org-glm-5-2"] });
    expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({ headers: { Authorization: "Bearer synthetic-launch-venice-key" } });
  });

  it.each([{ data: [] }, { data: [veniceRow("no-tools", {}, { supportsFunctionCalling: false })] }])(
    "keeps the bundled rows when Venice lists no model a session can run, as Core does: %j", async listing => {
    mocks.getKey.mockReturnValue("synthetic-venice-key");
    mocks.fetch.mockResolvedValue(Response.json(listing));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY"))
      .toEqual({ ok: false, models: [], error: "Venice AI listed no models AgenC can use." });
  });

  it.each([{ data: "invalid" }, [], "text"])("refuses a body that is not a model list: %j", async listing => {
    mocks.getKey.mockReturnValue("synthetic-venice-key");
    mocks.fetch.mockResolvedValue(Response.json(listing));
    expect(await probe("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY"))
      .toEqual({ ok: false, models: [], error: "Venice AI returned a model list AgenC cannot read." });
  });

  it.each([401, 403, 429, 500])("reports HTTP %i without the body or the key", async status => {
    mocks.getKey.mockReturnValue("synthetic-venice-key");
    mocks.fetch.mockResolvedValue(new Response("synthetic-venice-key <script>leak</script>", { status }));
    const result = await probe("venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY");
    expect(result).toEqual({ ok: false, models: [], error: `HTTP ${status}` });
    expect(JSON.stringify(result)).not.toContain("synthetic-venice-key");
  });

  it.each([Error("unexpected redirect"), { message: "unexpected redirect" }])("explains a refused redirect: %j", async cause => {
    mocks.getKey.mockReturnValue("synthetic-ablit-key");
    mocks.fetch.mockRejectedValue(new TypeError("fetch failed", { cause }));
    expect(await probe("abliteration", "https://api.abliteration.ai/v1", "ABLIT_KEY"))
      .toEqual({ ok: false, models: [], error: "abliteration.ai redirected the model listing and the request was refused." });
  });

  it("keeps what a list says beside the id, and leaves out what takes no tools", async () => {
    mocks.getKey.mockReturnValue("synthetic-mistral-key");
    const rows = [
      { id: "new-model", max_context_length: 262_144, capabilities: { function_calling: true, vision: true, completion_chat: true } },
      { id: "writes-only", max_context_length: 32_768, capabilities: { function_calling: false } }, { id: "bare" }, null, { name: "no id" },
    ];
    mocks.fetch.mockImplementation(async () => Response.json({ data: rows }));
    expect(await probe("mistral", "https://api.mistral.ai/v1", "MISTRAL_API_KEY")).toEqual({ ok: true, models: ["new-model", "bare"],
      details: { "new-model": { contextWindow: 262_144, tools: true, vision: true } } });
    // The person's own server: everything it lists is offered, as before.
    expect(await probe("openai-compatible", "http://127.0.0.1:8000/v1", "")).toMatchObject({ ok: true, models: ["new-model", "writes-only", "bare"] });
    // A list of ids alone answers as before.
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ id: "bare" }] }));
    expect(await probe("mistral", "https://api.mistral.ai/v1", "MISTRAL_API_KEY")).toEqual({ ok: true, models: ["bare"] });
  });

  it("preserves other providers' redirect behavior", async () => {
    mocks.fetch.mockRejectedValue(new TypeError("fetch failed", { cause: Error("unexpected redirect") }));
    expect(await probe()).toEqual({ ok: false, models: [], error: "fetch failed" });
    expect(mocks.fetch.mock.calls[0]?.[1]).not.toHaveProperty("redirect");
  });

  it.each([{ models: ["kimi-k3"] }, { models: [] }])("delegates Kimi discovery to Core without reading a Desktop key: %j", async ({ models }) => {
    mocks.kimiModels.mockResolvedValue(models);
    mocks.getKey.mockImplementation(() => { throw Error("unused Desktop key"); });
    expect(await probe("kimi", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY"))
      .toEqual({ ok: true, models });
    expect(mocks.kimiModels).toHaveBeenCalledExactlyOnceWith();
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reads only the selected saved key and gives it precedence over the launch environment", async () => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ id: "muse-spark-1.3" }] }));

    expect(await probe()).toEqual({ ok: true, models: ["muse-spark-1.3"] });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("MODEL_API_KEY");
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.meta.ai/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-saved-key" },
    }));
  });

  it("uses a launch-time key only when no saved key exists", async () => {
    mocks.getKey.mockReturnValue(undefined);
    mocks.fetch.mockResolvedValue(Response.json({ data: [] }));

    expect(await probe()).toEqual({ ok: true, models: [] });
    expect(mocks.fetch).toHaveBeenCalledExactlyOnceWith("https://api.meta.ai/v1/models", expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-launch-key" },
    }));
  });

  it("fails closed without fetching or reflecting diagnostics when a saved key is unreadable", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("sensitive storage diagnostics"); });

    expect(await probe()).toEqual({
      ok: false, models: [], error: "The saved provider key does not open. Nothing was deleted. Save the key again in Settings > Providers.",
    });
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("does not read a credential for unauthenticated local discovery", async () => {
    mocks.fetch.mockResolvedValue(Response.json({ data: [{ id: "local-chat" }] }));

    expect(await probe("lmstudio", "http://127.0.0.1:1234/v1", "")).toMatchObject({
      ok: true, models: ["local-chat"],
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    expect(mocks.fetch.mock.calls[0]?.[1]).not.toHaveProperty("headers");
  });

  it("keeps Core-owned OpenAI OAuth independent of an unreadable saved BYOK key", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("locked unused BYOK key"); });
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: true, authMode: "chatgpt" });
    mocks.openaiModels.mockResolvedValue({ authMode: "chatgpt", models: ["gpt-5.4"] });

    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: true, models: ["gpt-5.4"],
    });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("reports unreadable OpenAI BYOK storage when Core confirms no sign-in", async () => {
    mocks.getKey.mockImplementation(() => { throw Error("sensitive storage diagnostics"); });
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    vi.stubEnv("OPENAI_API_KEY", "synthetic-launch-key");

    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: false, models: [], error: "The saved provider key does not open. Nothing was deleted. Save the key again in Settings > Providers.",
    });
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENAI_API_KEY");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  const pointedElsewhere = (variable: string) => `Models are not listed while ${variable} points this provider to another server.`;
  const hostedListings = [
    ["venice", "https://api.venice.ai/api/v1", "VENICE_API_KEY", "VENICE_BASE_URL"],
    ["abliteration", "https://api.abliteration.ai/v1", "ABLIT_KEY", "ABLITERATION_BASE_URL"],
    ["anthropic", "https://api.anthropic.com/v1", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL"],
    ["grok", "https://api.x.ai/v1", "XAI_API_KEY", "XAI_BASE_URL"],
    ["grok", "https://api.x.ai/v1", "XAI_API_KEY", "GROK_BASE_URL"],
    ["gemini", "https://generativelanguage.googleapis.com/v1beta", "GEMINI_API_KEY", "GEMINI_BASE_URL"],
    ["meta", META_API_BASE_URL, "MODEL_API_KEY", "META_BASE_URL"],
    ["qwen", QWEN_API_BASE_URL, "DASHSCOPE_API_KEY", "QWEN_BASE_URL"],
    ["qwen-token-plan", QWEN_TOKEN_PLAN_API_BASE_URL, "QWEN_TOKEN_PLAN_API_KEY", "DASHSCOPE_TOKEN_PLAN_BASE_URL"],
    ["cerebras", CEREBRAS_API_BASE_URL, "CEREBRAS_API_KEY", "CEREBRAS_BASE_URL"],
    ["zai", ZAI_API_BASE_URL, "ZAI_API_KEY", "ZAI_BASE_URL"],
    ["zai-coding-plan", ZAI_CODING_PLAN_API_BASE_URL, "ZAI_CODING_PLAN_API_KEY", "ZAI_CODING_PLAN_BASE_URL"],
    ["openrouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY", "OPENROUTER_BASE_URL"],
    ["deepseek", "https://api.deepseek.com/v1", "DEEPSEEK_API_KEY", "DEEPSEEK_BASE_URL"],
    ["groq", "https://api.groq.com/openai/v1", "GROQ_API_KEY", "GROQ_BASE_URL"],
    ["mistral", "https://api.mistral.ai/v1", "MISTRAL_API_KEY", "MISTRAL_BASE_URL"],
    ["minimax", "https://api.minimax.io/v1", "MINIMAX_API_KEY", "MINIMAX_BASE_URL"],
    ["nvidia-nim", "https://integrate.api.nvidia.com/v1", "NVIDIA_API_KEY", "NVIDIA_BASE_URL"],
  ] as const;

  it.each(hostedListings)("keeps the launch %s key off %s: %s goes with %s", async (provider, url, key, variable) => {
    mocks.getKey.mockReturnValue(undefined);
    vi.stubEnv(key, "synthetic-endpoint-owned-key");
    vi.stubEnv(variable, "http://127.0.0.1:8801/v1");
    const result = await probe(provider, url, key);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: pointedElsewhere(variable) });
    expect(JSON.stringify(result)).not.toContain("synthetic-endpoint-owned-key");
  });

  it.each(hostedListings)("keeps the saved %s key off %s too: %s is held back by %s", async (provider, url, key, variable) => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    vi.stubEnv(variable, "http://127.0.0.1:8801/v1");
    const result = await probe(provider, url, key);
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: pointedElsewhere(variable) });
  });

  // Venice shares the Custom endpoint's address, which it asks for itself.
  it.each([...new Map(hostedListings.filter(([provider]) => provider !== "venice").map(row => [row[0], row])).values()])(
    "keeps a %s key off %s while Core's config.toml gives the provider another address", async (provider, url, key) => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    config(`config_version = 2\n[providers.${provider}]\nbase_url = 'http://127.0.0.1:8801/v1'\n`);
    expect(await probe(provider, url, key)).toEqual({ ok: false, models: [], error: pointedElsewhere("config.toml") });
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(mocks.getKey).not.toHaveBeenCalled();
  });

  it("lists models with the provider's own address in config.toml, or another provider's, and not with a file nobody can read", async () => {
    mocks.getKey.mockReturnValue("synthetic-saved-key");
    mocks.fetch.mockImplementation(async () => Response.json({ data: [{ id: "deepseek-chat" }] }));
    const ask = () => probe("deepseek", "https://api.deepseek.com/v1", "DEEPSEEK_API_KEY");
    config(`[providers.deepseek]\nbase_url = "https://api.deepseek.com"\n[providers.anthropic]\nbase_url = "http://127.0.0.1:8801"\n`);
    expect(await ask()).toEqual({ ok: true, models: ["deepseek-chat"] });
    config("[providers.deepseek\n");
    mocks.fetch.mockClear();
    expect(await ask()).toEqual({ ok: false, models: [], error: "Models are not listed while config.toml cannot be read." });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("lets Core list OpenAI models for an endpoint it pairs itself, but never lists them from the public endpoint", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-endpoint-owned-key");
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false, effectiveMode: "api-key" });
    mocks.openaiModels.mockResolvedValue({ authMode: "api-key", models: ["gpt-6-luna"] });
    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({ ok: true, models: ["gpt-6-luna"] });
    // An older Core leaves BYOK listing to Desktop, which only knows the public endpoint.
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    expect(await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY")).toEqual({
      ok: false, models: [], error: pointedElsewhere("OPENAI_BASE_URL"),
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("keeps OPENAI_API_KEY off the public OpenAI listing while the compatible base URL it belongs to is set (Codex review P1)", async () => {
    vi.stubEnv("OPENAI_API_KEY", "synthetic-compatible-endpoint-key");
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.getKey.mockReturnValue(undefined);
    mocks.openaiAuthStatus.mockResolvedValue({ signedIn: false });
    const result = await probe("openai", "https://api.openai.com/v1", "OPENAI_API_KEY");
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: false, models: [], error: "Models are not listed because OPENAI_API_KEY is not used." });
    expect(JSON.stringify(result)).not.toContain("synthetic-compatible-endpoint-key");
  });

  it("does not list models with an alias key held back from another key's base URL (Codex review P1)", async () => {
    vi.stubEnv("XAI_API_KEY", "synthetic-public-key");
    vi.stubEnv("GROK_API_KEY", "synthetic-proxy-key");
    vi.stubEnv("GROK_BASE_URL", "http://127.0.0.1:8801/v1");
    mocks.getKey.mockReturnValue(undefined);
    expect(await probe("grok", "https://api.x.ai/v1", "XAI_API_KEY")).toEqual({
      ok: false, models: [], error: "Models are not listed because XAI_API_KEY is not used.",
    });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("still lists fixed-endpoint providers whatever endpoint variables are set", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "http://127.0.0.1:8801/v1");
    vi.stubEnv("OLLAMA_BASE_URL", "http://127.0.0.1:11435");
    mocks.kimiModels.mockResolvedValue(["kimi-k3"]);
    expect(await probe("kimi", "https://api.moonshot.ai/v1", "MOONSHOT_API_KEY")).toEqual({ ok: true, models: ["kimi-k3"] });
  });

  it("rejects a changed hosted destination before reading any key", async () => {
    expect(await probe("meta", "https://example.invalid/v1")).toMatchObject({ ok: false, models: [] });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  // Real rows of OpenRouter's public listing and zero-retention list (2026-11-22).
  const openRouterFixture = (name: string): unknown =>
    JSON.parse(readFileSync(new URL(`./fixtures/openrouter/${name}`, import.meta.url), "utf8"));
  const openRouterServer = (): void => {
    mocks.fetch.mockImplementation(async (url: string) => url === OPENROUTER_MODELS_URL
      ? Response.json(openRouterFixture("models.json"))
      : url === OPENROUTER_ZDR_ENDPOINTS_URL ? Response.json(openRouterFixture("zdr.json")) : new Response(null, { status: 404 }));
  };

  it("lists every OpenRouter model with its facts, with the saved key and Core's zero-retention setting", async () => {
    mocks.getKey.mockReturnValue("synthetic-openrouter-key");
    mocks.configGet.mockResolvedValue("true");
    openRouterServer();
    const result = await probe("openrouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY") as {
      ok: boolean; models: string[]; details: Record<string, Record<string, unknown>>;
    };
    expect(result.ok).toBe(true);
    // Not filtered by name: the old rule hid the image and audio rows.
    expect(result.models).toEqual(expect.arrayContaining(["google/gemini-3-pro-image", "openai/gpt-audio", "perplexity/sonar"]));
    expect(result.details["perplexity/sonar"]).toMatchObject({ tools: false });
    expect(result.details["openai/o3"]).toMatchObject({ zeroRetention: false, retiresOn: "2026-12-11" });
    expect(mocks.configGet).toHaveBeenCalledWith("providers.openrouter.zero_data_retention");
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENROUTER_API_KEY");
    expect(mocks.fetch).toHaveBeenCalledWith(OPENROUTER_MODELS_URL, expect.objectContaining({
      headers: { Authorization: "Bearer synthetic-openrouter-key" }, redirect: "error",
    }));
    expect(JSON.stringify(result)).not.toContain("synthetic-openrouter-key");
  });

  it("marks no OpenRouter model for zero retention while the person turned it off", async () => {
    mocks.getKey.mockReturnValue("synthetic-openrouter-key");
    mocks.configGet.mockResolvedValue("false");
    openRouterServer();
    const result = await probe("openrouter", "https://openrouter.ai/api/v1", "OPENROUTER_API_KEY") as {
      ok: boolean; details: Record<string, Record<string, unknown>>;
    };
    expect(result.ok).toBe(true);
    expect(Object.values(result.details).some((detail) => "zeroRetention" in detail)).toBe(false);
    expect(mocks.fetch.mock.calls.map(([url]) => url)).not.toContain(OPENROUTER_ZDR_ENDPOINTS_URL);
  });

  it("reports the actual six-second deadline for a stalled model listing", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    mocks.fetch.mockImplementation((_url: string, options: RequestInit) => new Promise((_resolve, reject) => {
      signal = options.signal ?? undefined;
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
    }));

    const pending = probe();
    await vi.advanceTimersByTimeAsync(5_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({
      ok: false, models: [], error: "The server did not answer within 6 seconds.",
    });
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
