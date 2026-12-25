import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hermesOwnFrom, ownKeyReaders, readHermesOwn } from "./ownKeys.js";
import type { SellerEnv } from "./shellEnv.js";
import { roomBytes, startingModels } from "../../../shared/paidModels.js";
import { acpFirstCallPrices } from "../jobRoom/acp/profiles.js";
import { HERMES_GUEST_MODEL, decodeHermesCredential, encodeHermesCredential, hermesFirstCallPrice, hermesJobProfile } from "../jobRoom/acp/hermesJob.js";
import { acpProxy } from "../jobRoom/acp/proxy.js";
import { verifyAcpLogin } from "../jobRoom/acp/verification.js";
import { PrivateHermes } from "../../outsideAgents/privateHermes.js";
import { goalProviderEnvOverrides } from "../../providerEnvOverrides.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const none = join(tmpdir(), "no-managed-hermes-dir");
const home = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), "hermes-own-")); dirs.push(d);
  for (const [n, c] of Object.entries(files)) writeFileSync(join(d, n), c);
  return d;
};
const DS = "sk-deepseek-fake-" + "0".repeat(16);
const NOUS = "nous-fake-key-0123456789abcdef";
const cfg = (provider: string, model = "deepseek-v4-pro") => `model:\n  provider: ${provider}\n  default: ${model}\n`;
const read = (files: Record<string, string>, env: Record<string, string> = {}) =>
  readHermesOwn({ HERMES_HOME: home(files), ...env }, undefined, none);

describe("Hermes's own key, for the provider the person's Hermes uses", () => {
  it("reads DeepSeek's key and names the provider, the model and the variable", () => {
    expect(read({ "config.yaml": cfg("deepseek"), ".env": `OTHER=1\nDEEPSEEK_API_KEY="${DS}"\nNOUS_API_KEY=${NOUS}\n` }))
      .toMatchObject({ provider: "deepseek", label: "DeepSeek", model: "deepseek-v4-pro", key: DS, keyName: "DEEPSEEK_API_KEY",
        baseUrlName: "DEEPSEEK_BASE_URL", endpoint: "https://api.deepseek.com/v1" });
    // Hermes's own aliases name the same provider.
    expect(read({ "config.yaml": cfg("deep-seek"), ".env": `DEEPSEEK_API_KEY=${DS}\n` }).key).toBe(DS);
  });
  it("reads Nous Portal's NOUS_API_KEY when the settings name nous; with no provider named there is no own key (R19-1)", () => {
    expect(read({ "config.yaml": cfg("nous", "hermes-5"), ".env": `NOUS_API_KEY=${NOUS}\n` })).toMatchObject({ provider: "nous", key: NOUS });
    expect(read({ ".env": `NOUS_API_KEY=${NOUS}\n` })).toMatchObject({ key: null, reason: "Choose a provider with hermes model." });
  });
  it("reads nothing for a provider that signs in with an account, one with no endpoint of its own, or an unknown one", () => {
    for (const p of ["openai-codex", "vertex", "custom", "azure-foundry", "lmstudio", "made-up-provider"])
      expect(read({ "config.yaml": cfg(p), ".env": `OPENAI_API_KEY=${DS}\nAZURE_FOUNDRY_API_KEY=${DS}\nLM_API_KEY=${DS}\n` }).key).toBeNull();
  });
  it("reads only the configured provider's own names: another provider's key in .env is not used", () => {
    expect(read({ "config.yaml": cfg("deepseek"), ".env": `OPENROUTER_API_KEY=${DS}\nNOUS_API_KEY=${NOUS}\n` }).key).toBeNull();
    // Hermes's order: the first of its names that holds a value, and that one must be a literal.
    expect(read({ "config.yaml": cfg("zai"), ".env": `ZAI_API_KEY=${DS}\nGLM_API_KEY=op://vault/item/key\n` }).key).toBeNull();
    expect(read({ "config.yaml": cfg("zai"), ".env": `GLM_API_KEY=\nZAI_API_KEY=${DS}\n` })).toMatchObject({ key: DS, keyName: "ZAI_API_KEY" });
  });
  it.each([
    ["a sticky profile", { "active_profile": "work\n" }],
    ["secrets: sources", { "config.yaml": cfg("deepseek") + "secrets:\n  a: b\n" }],
    ["op:// reference", { ".env": "DEEPSEEK_API_KEY=op://vault/item/key\n" }],
    ["${VAR} reference", { ".env": "DEEPSEEK_API_KEY=${MY_KEY}\n" }],
    ["a base URL in .env", { ".env": `DEEPSEEK_API_KEY=${DS}\nDEEPSEEK_BASE_URL=https://gw.corp.test/v1\n` }],
    ["a base URL in config.yaml", { "config.yaml": "model:\n  provider: deepseek\n  default: deepseek-v4-pro\n  base_url: https://gw.corp.test/v1\n" }],
    ["a flow-style model", { "config.yaml": "model: {provider: deepseek, default: deepseek-v4-pro}\n" }],
  ] as const)("reads nothing with %s", (_n, extra) => {
    const files: Record<string, string> = { "config.yaml": cfg("deepseek"), ".env": `DEEPSEEK_API_KEY=${DS}\n`, ...extra };
    expect(read(files).key).toBeNull();
  });
  it("reads nothing with a managed directory or the provider's base URL in the environment", () => {
    const h = home({ "config.yaml": cfg("deepseek"), ".env": `DEEPSEEK_API_KEY=${DS}\n` });
    expect(readHermesOwn({ HERMES_HOME: h, HERMES_MANAGED_DIR: tmpdir() }, undefined, none).key).toBeNull();
    expect(readHermesOwn({ HERMES_HOME: h }, undefined, tmpdir()).key).toBeNull();
    expect(readHermesOwn({ HERMES_HOME: h, DEEPSEEK_BASE_URL: "https://x.test" }, undefined, none).key).toBeNull();
    expect(readHermesOwn({ HERMES_HOME: h, DEEPSEEK_BASE_URL: "  " }, undefined, none).key).toBe(DS);
  });
  it("refuses the person's real home in a test", () => {
    expect(() => readHermesOwn({}, userInfo().homedir, none)).toThrow(/real agent home/);
  });
});

describe("through the login shell's variables and the saved credential", () => {
  const shell = (env: Record<string, string>, ready = true): SellerEnv => ({ start: async () => {}, ensure: async () => ({ ready, env }),
    snapshot: () => ({ ready, env }), onEnd: () => {} });
  it("a variable that moves DeepSeek's endpoint means no own key, and none is read before the shell read", async () => {
    const h = home({ "config.yaml": cfg("deepseek"), ".env": `DEEPSEEK_API_KEY=${DS}\n` });
    expect(hermesOwnFrom({ ready: true, env: { HERMES_HOME: h, DEEPSEEK_BASE_URL: "1" } })!.key).toBeNull();
    expect(hermesOwnFrom({ ready: false, env: { HERMES_HOME: h } })).toBeNull();
    const reader = ownKeyReaders(shell({ HERMES_HOME: h }))["hermes"]!;
    expect(reader.provider).toBe("DeepSeek");
    const credential = reader.read()!;
    expect(decodeHermesCredential(credential)).toMatchObject({ key: DS, profile: { provider: "deepseek", model: "deepseek-v4-pro" } });
    expect(await reader.readAsync()).toBe(credential);
    expect(credential).not.toContain(DS);
    expect(reader.unavailable!()).toBeNull();
    expect(reader.keyLabel!()).toBe("your DeepSeek API key");
    expect(ownKeyReaders(shell({ HERMES_HOME: h, DEEPSEEK_BASE_URL: "1" }))["hermes"]!.read()).toBeNull();
    expect(ownKeyReaders(shell({ HERMES_HOME: h }, false))["hermes"]!.read()).toBeNull();
  });
  it("a priced provider with no key asks for that provider's key; an unpriced one is not offered, in plain words", () => {
    const h = home({ "config.yaml": cfg("deepseek") });
    const reader = ownKeyReaders(shell({ HERMES_HOME: h }))["hermes"]!;
    expect(reader.read()).toBeNull();
    expect(reader.unavailable!()).toBeNull();
    expect(reader.keyLabel!()).toBe("your DeepSeek API key");
    const wrapped = reader.wrap!(DS)!;
    expect(decodeHermesCredential(wrapped)).toMatchObject({ key: DS, profile: { provider: "deepseek" } });
    const unpriced = ownKeyReaders(shell({ HERMES_HOME: home({ "config.yaml": cfg("openrouter", "x/y"), ".env": `OPENROUTER_API_KEY=${DS}\n` }) }))["hermes"]!;
    expect(unpriced.read()).toBeNull();
    expect(unpriced.unavailable!()).toBe("Paid jobs cannot use Hermes Agent with OpenRouter yet: Desktop has no price for it.");
    expect(unpriced.wrap!(DS)).toBeNull();
    const model = ownKeyReaders(shell({ HERMES_HOME: home({ "config.yaml": cfg("deepseek", "deepseek-reasoner-9") }) }))["hermes"]!;
    expect(model.unavailable!()).toBe("Paid jobs cannot use Hermes Agent with DeepSeek (deepseek-reasoner-9) yet: Desktop has no price for that model.");
    expect(ownKeyReaders(shell({ HERMES_HOME: home({ "config.yaml": cfg("nous", "hermes-5"), ".env": `NOUS_API_KEY=${NOUS}\n` }) }))["hermes"]!.read()).toBe(NOUS);
  });
});

describe("the job's profile, credential and budget", () => {
  it("prices a model from Core's rows (ticks per token) and holds the first call at the dearer rate", () => {
    expect(hermesJobProfile("deepseek", "deepseek-v4-pro")).toMatchObject({ paid: { id: "deepseek-v4-pro", rates: { input: 13200, cached: 440, output: 39600 } },
      url: "https://api.deepseek.com/v1/chat/completions" });
    // An older name of the same model is asked for by its name of today.
    expect(hermesJobProfile("deepseek", "deepseek-v4-flash")).toMatchObject({ model: "deepseek-v4-flash", paid: { id: "deepseek-flash", rates: { input: 3000, cached: 60, output: 12000 } } });
    expect(hermesJobProfile("nous", "whatever")).toMatchObject({ paid: startingModels.hermes.model });
    expect(acpFirstCallPrices.hermes).toEqual(hermesFirstCallPrice(hermesJobProfile("nous", null)!));
    expect(hermesJobProfile("deepseek", "unpriced")).toBeNull();
    expect(hermesJobProfile("anthropic", "claude")).toBeNull();
    // What Hermes itself sends, and an answer of 8,192 tokens.
    expect(hermesFirstCallPrice(hermesJobProfile("deepseek", "deepseek-v4-pro")!)).toMatchObject({ baseTicks: roomBytes.hermes * 13200 + 8192 * 39600, inputTicksPerByte: 13200 });
  });
  it("keeps a plain key as Nous's, and refuses a credential that was changed", () => {
    expect(encodeHermesCredential("nous", null, NOUS)).toBe(NOUS);
    expect(decodeHermesCredential(NOUS)).toMatchObject({ key: NOUS, profile: { provider: "nous" } });
    const c = encodeHermesCredential("deepseek", "deepseek-v4-pro", DS)!;
    expect(c).toMatch(/^hermes\.[A-Za-z0-9_-]+$/);
    expect(decodeHermesCredential(c.slice(0, -3) + "AAA")).toBeNull();
    expect(encodeHermesCredential("deepseek", "unpriced", DS)).toBeNull();
    const forged = "hermes." + Buffer.from(JSON.stringify({ provider: "evil", model: "m", key: DS })).toString("base64url");
    expect(decodeHermesCredential(forged)).toBeNull();
  });
});

describe("the room proxy follows the provider and sends the key to its own endpoint only", () => {
  const credential = encodeHermesCredential("deepseek", "deepseek-v4-pro", DS)!;
  const request = (over: Record<string, unknown> = {}) => ({ method: "POST", host: "127.0.0.1:18321", path: "/v1/chat/completions",
    authorization: "Bearer room-placeholder", body: { model: HERMES_GUEST_MODEL, messages: [{ role: "user", content: "Hello" }], stream: false }, ...over });
  const completion = (model = "deepseek-v4-pro") => new Response(JSON.stringify({ model, choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Welcome" } }],
    usage: { prompt_tokens: 15, completion_tokens: 2, total_tokens: 17 } }));
  it("posts to DeepSeek's chat endpoint with the real model, the real key, and prices the call by the model's rates", async () => {
    const sent: { url: string; body: string; auth: string }[] = [];
    const send = vi.fn(async (url: unknown, init: RequestInit) => { sent.push({ url: String(url), body: String(init.body), auth: String((init.headers as Record<string, string>).authorization) }); return completion(); });
    const used: unknown[] = [];
    const proxy = acpProxy("hermes", credential, 750, new AbortController().signal, send as never, { recordUsage: v => used.push(v) });
    const reply = await proxy.request(request());
    expect(reply.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(sent[0]!.auth).toBe("Bearer " + DS);
    expect(JSON.parse(sent[0]!.body).model).toBe("deepseek-v4-pro");
    // DeepSeek thinks by itself and then wants its reasoning back with every tool result, which the room never has.
    expect(JSON.parse(sent[0]!.body).thinking).toEqual({ type: "disabled" });
    expect(reply.body).not.toContain(DS);
    // 15 in and 2 out at 13200 and 39600 ticks per token: 277,800 ticks = $0.0000278, so the last reported usage is that in dollars.
    expect(used.at(-1)).toBeCloseTo((15 * 13200 + 2 * 39600) / 1e10, 12);
  });
  it("asks Nous Portal's model for nothing about thinking, as before", async () => {
    const send = vi.fn(async (_url: unknown, _init: RequestInit) => completion(startingModels.hermes.model.id));
    expect((await acpProxy("hermes", NOUS, 750, new AbortController().signal, send as never).request(request())).status).toBe(200);
    expect(JSON.parse(String(send.mock.calls[0]![1].body))).not.toHaveProperty("thinking");
  });
  it("refuses any other host, path, authorization or model name from the room, and a call the budget cannot hold", async () => {
    const send = vi.fn(async () => completion());
    const proxy = () => acpProxy("hermes", credential, 750, new AbortController().signal, send as never);
    for (const bad of [{ host: "api.deepseek.com" }, { host: "127.0.0.1:18322" }, { path: "/v1/models" }, { path: "//v1/chat/completions" },
      { authorization: "Bearer " + DS }, { body: { model: "deepseek-v4-pro", messages: [{ role: "user", content: "x" }] } }])
      expect((await proxy().request(request(bad))).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    // 3 cents of room money do not hold the least answer of DeepSeek V4 Pro (8,192 tokens are 3.2 cents).
    expect((await acpProxy("hermes", credential, 3, new AbortController().signal, send as never).request(request())).status).toBe(502);
    expect(send).not.toHaveBeenCalled();
    expect(() => acpProxy("hermes", "hermes.AAAA", 750, new AbortController().signal, send as never)).toThrow();
  });
  it("checks the login against that provider's own model list", async () => {
    const urls: string[] = [];
    const send = vi.fn(async (url: unknown) => { urls.push(String(url)); return new Response(JSON.stringify({ data: [{ id: "deepseek-v4-pro" }] })); });
    expect(await verifyAcpLogin("hermes", credential, send as never)).toBe("ok");
    expect(urls).toEqual(["https://api.deepseek.com/v1/models"]);
    expect(await verifyAcpLogin("hermes", "hermes.AAAA", send as never)).toBe("unavailable");
  });
});

describe("a chat uses the key the person's own Hermes keeps", () => {
  const person = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "hermes-chat-")); dirs.push(root);
    const hermesDir = join(root, ".hermes");
    mkdirSync(hermesDir);
    for (const f of ["hermes-agent", "tools", "installs"]) mkdirSync(join(hermesDir, f));
    for (const [n, c] of Object.entries(files)) writeFileSync(join(hermesDir, n), c);
    return { root, hermesDir };
  };
  const desktop = (root: string, hermesDir: string, over: Record<string, unknown> = {}) => new PrivateHermes({
    home: root, userDataPath: join(root, "ud"), platform: "darwin", uid: process.getuid!(), runtimeRoot: join(root, "run"),
    environment: () => ({ PATH: "/usr/bin" }), savedKeyNames: () => [], savedKey: () => undefined,
    providerEnv: (p, e, s, n) => goalProviderEnvOverrides(p, e, s, n),
    hermesOwn: () => hermesOwnFrom({ ready: true, env: { HERMES_HOME: hermesDir } }), ...over,
  });
  it("gives the gateway Hermes's own DeepSeek key with DeepSeek's endpoint, writing it into no file", () => {
    const { root, hermesDir } = person({ "config.yaml": cfg("deepseek"), ".env": `DEEPSEEK_API_KEY=${DS}\n` });
    const d = desktop(root, hermesDir);
    const ready = d.readiness();
    expect(ready).toEqual({ ok: true, model: { provider: "deepseek", model: "deepseek-v4-pro" } });
    expect(d.keyEnv({ provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({ ok: true,
      env: { DEEPSEEK_API_KEY: DS, DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" } });
  });
  it("uses a Desktop key from Settings > Providers only when Hermes has none, and says so plainly when neither has", () => {
    const { root, hermesDir } = person({ "config.yaml": cfg("deepseek") });
    const saved = desktop(root, hermesDir, { savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => "from-settings" });
    expect(saved.keyEnv({ provider: "deepseek", model: "m" })).toEqual({ ok: true, env: { DEEPSEEK_API_KEY: "from-settings", DEEPSEEK_BASE_URL: "https://api.deepseek.com/v1" } });
    expect(desktop(root, hermesDir).readiness()).toEqual({ ok: false,
      reason: "Hermes Agent has no DeepSeek key Desktop can use. Set it up in Hermes, or add a DeepSeek key in Settings > Providers." });
    const other = person({ "config.yaml": cfg("fireworks") });
    expect(desktop(other.root, other.hermesDir).readiness()).toEqual({ ok: false, reason: "Hermes Agent has no Fireworks AI key Desktop can use. Set it up in Hermes." });
  });
  it("prefers Hermes's own key over Desktop's, and never uses an own key of another provider or an account sign-in", () => {
    const { root, hermesDir } = person({ "config.yaml": cfg("deepseek"), ".env": `DEEPSEEK_API_KEY=${DS}\n` });
    const both = desktop(root, hermesDir, { savedKeyNames: () => ["DEEPSEEK_API_KEY"], savedKey: () => "from-settings" });
    expect(both.keyEnv({ provider: "deepseek", model: "m" })).toMatchObject({ ok: true, env: { DEEPSEEK_API_KEY: DS } });
    expect(both.keyEnv({ provider: "openrouter", model: "m" })).toMatchObject({ ok: false });
    const nous = person({ "config.yaml": cfg("nous", "hermes-5"), ".env": `NOUS_API_KEY=${NOUS}\n` });
    expect(desktop(nous.root, nous.hermesDir).readiness()).toMatchObject({ ok: false, reason: expect.stringContaining("signs in to Nous Portal with an account") });
  });
});
