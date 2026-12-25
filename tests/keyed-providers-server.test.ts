/**
 * abliteration.ai and Venice AI against a server of this test on 127.0.0.1, through the app's own handlers and key store:
 * enter a key, list, balance, a wrong key, take it away. Only where the two hosts lead is changed.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const at = vi.hoisted(() => ({ profile: "", handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>() }));
vi.mock("electron", () => ({
  app: { isPackaged: false, isReady: () => true, getPath: () => at.profile, getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => at.handlers.set(channel, handler) },
  safeStorage: {
    isEncryptionAvailable: () => true, getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => Buffer.from([...value].reverse().join("")),
    decryptString: (value: Buffer) => [...value.toString()].reverse().join(""),
  },
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
import { registerIpc } from "../src/main/ipc.js";

const ask = (channel: string, ...args: unknown[]): Promise<unknown> => Promise.resolve(at.handlers.get(channel)!({}, ...args));
const providers = {
  abliteration: { key: "ABLIT_KEY", host: "https://api.abliteration.ai", url: "https://api.abliteration.ai/v1", list: "/v1/models", balance: "/v1/credits",
    models: { data: [
      { id: "arlen-1", display_name: "Arlen 1", access: { available: true, locked: false }, is_ready: true, input_modalities: ["text", "image"], output_modalities: ["text"],
        supported_features: ["tools", "reasoning"], context_length: 1_048_576, pricing: { prompt: "0.000003", completion: "0.00001" } },
      { id: "locked-model", access: { available: true, locked: true }, is_ready: true, supported_features: ["tools"] },
      { id: "silent-model", access: { available: true, locked: false }, is_ready: true, supported_features: ["reasoning"] },
    ] },
    offered: { "arlen-1": { label: "Arlen 1", contextWindow: 1_048_576, vision: true, tools: true, thinking: true, priced: true } },
    account: { data: { total_credits: 20, total_usage: 7.5 } }, left: [{ currency: "USD", available: 12.5 }] },
  venice: { key: "VENICE_API_KEY", host: "https://api.venice.ai", url: "https://api.venice.ai/api/v1", list: "/api/v1/models?type=text", balance: "/api/v1/api_keys/rate_limits",
    models: { data: [
      { id: "new-model", type: "text", model_spec: { name: "New Model", offline: false, availableContextTokens: 256_000, traits: [], pricing: { input: { usd: 1 }, output: { usd: 2 } },
        capabilities: { supportsFunctionCalling: true, supportsVision: true, supportsReasoning: true, supportsReasoningEffort: true, reasoningEffortOptions: ["low", "high"], defaultReasoningEffort: "low" } } },
      { id: "no-tools", type: "text", model_spec: { offline: false, capabilities: { supportsFunctionCalling: false } } },
    ] },
    offered: { "new-model": { label: "New Model", contextWindow: 256_000, vision: true, tools: true, thinking: true, efforts: ["low", "high"], defaultEffort: "low", priced: true } },
    account: { data: { balances: { USD: 12.34, DIEM: 0, BUNDLED_CREDITS: 5 } } }, left: [{ currency: "USD", available: 12.34 }, { currency: "USD", available: 5, pool: "bundled" }] },
} as const;

describe.each(Object.entries(providers))("%s with a server that answers", (provider, { key, host, url, list, balance, models, offered, account, left }) => {
  const right = `invented-${provider}-key-0001`;
  let server: Server, seen: { path: string; key: string | undefined }[];

  beforeEach(async () => {
    at.profile = mkdtempSync(join(tmpdir(), "agenc-keyed-"));
    seen = [];
    server = createServer((request, response) => {
      seen.push({ path: request.url!, key: request.headers.authorization });
      const ok = request.headers.authorization === `Bearer ${right}`;
      response.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
      // A careless server sends the key back.
      response.end(JSON.stringify(!ok ? { error: `bad key ${request.headers.authorization}` } : request.url === list ? models : request.url === balance ? account : {}));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const real = fetch, port = (server.address() as AddressInfo).port;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
      if (!input.startsWith(`${host}/`)) throw new Error(`Another server was asked: ${input}`);
      return real(input.replace(host, `http://127.0.0.1:${port}`), init).then((answer) => new Response(answer.body, { status: answer.status, headers: answer.headers }));
    });
    for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$|^VENICE_API_KEY$|^ABLIT/.test(name)) vi.stubEnv(name, "");
    vi.stubEnv("AGENC_HOME", at.profile);
    at.handlers.clear();
    registerIpc({ setPush: vi.fn(), configGet: vi.fn(), invalidateCliReads: vi.fn() } as unknown as DaemonBridge, {} as BrowserPane);
  });
  afterEach(async () => {
    vi.unstubAllGlobals(); vi.unstubAllEnvs();
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    rmSync(at.profile, { recursive: true, force: true });
  });

  it("takes a key, lists the models a chat can run on with what is known of them, and reads the balance", async () => {
    await ask("agenc:setProviderKey", key, right);
    expect(await ask("agenc:providerKeys")).toEqual([key]);
    expect(readFileSync(join(at.profile, "provider-keys.json"), "utf8")).not.toContain(right);
    expect(await ask("agenc:probeLocalModels", provider, url, key)).toEqual({ ok: true, models: Object.keys(offered), details: offered });
    expect(await ask("agenc:providerBalance", provider)).toMatchObject({ status: "available", balances: left });
    expect(seen).toEqual([{ path: list, key: `Bearer ${right}` }, { path: balance, key: `Bearer ${right}` }]);
  });

  it("says that a key was refused without the key or the server's words", async () => {
    await ask("agenc:setProviderKey", key, "invented-wrong-key-0002");
    const answers = [await ask("agenc:probeLocalModels", provider, url, key), await ask("agenc:providerBalance", provider)];
    expect(answers).toMatchObject([{ ok: false, models: [], error: "HTTP 401" }, { status: "error", balances: [] }]);
    expect(JSON.stringify(answers)).not.toMatch(/invented-wrong|bad key/u);
  });

  it("sends nothing any more once the key is taken away", async () => {
    await ask("agenc:setProviderKey", key, right);
    await ask("agenc:deleteProviderKey", key);
    expect(await ask("agenc:providerKeys")).toEqual([]);
    expect(await ask("agenc:probeLocalModels", provider, url, key)).toMatchObject({ ok: false, models: [], error: expect.stringMatching(/^Add your .+ API key to load models\.$/u) });
    expect(await ask("agenc:providerBalance", provider)).toMatchObject({ status: "missing_key", balances: [] });
    expect(seen).toEqual([]);
  });

  if (provider === "abliteration") it("lists with the longer key name Core also takes from the environment", async () => {
    vi.stubEnv("ABLITERATION_API_KEY", right);
    expect(await ask("agenc:probeLocalModels", provider, url, key)).toMatchObject({ ok: true, models: Object.keys(offered) });
  });
});
