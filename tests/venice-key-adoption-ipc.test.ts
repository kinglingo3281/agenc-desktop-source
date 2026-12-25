import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  exposed: { value: null as unknown },
  invoke: vi.fn(),
  getKey: vi.fn(),
  setKey: vi.fn(),
  decryptKeys: vi.fn(),
  listKeys: vi.fn((): string[] => []),
  configGet: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("electron", () => ({
  app: { getPath: () => "/unused/venice-key-adoption", getVersion: () => "test" },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: {}, nativeTheme: {}, shell: {},
  ipcMain: { handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  ipcRenderer: { invoke: mocks.invoke, on: vi.fn() },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.exposed.value = api; } },
  webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  getProviderKey: mocks.getKey,
  decryptProviderKeys: mocks.decryptKeys,
  listProviderKeys: mocks.listKeys, setProviderKey: mocks.setKey, deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import "../src/preload/index.js";

const KEY = "synthetic-custom-endpoint-venice-key";

function invoke(channel: string, ...args: unknown[]): Promise<unknown> {
  return Promise.resolve().then(() => {
    const handler = mocks.handlers.get(channel);
    if (!handler) throw Error("IPC handler missing");
    return handler({}, ...args);
  });
}

describe("copying the old Venice preset's key over IPC", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  beforeEach(() => {
    mocks.handlers.clear();
    for (const mock of [mocks.invoke, mocks.getKey, mocks.setKey, mocks.decryptKeys, mocks.configGet, mocks.fetch]) mock.mockReset();
    mocks.listKeys.mockReset().mockReturnValue(["OPENAI_COMPATIBLE_API_KEY"]);
    mocks.getKey.mockReturnValue(KEY);
    mocks.configGet.mockResolvedValue("https://api.venice.ai/api/v1");
    mocks.invoke.mockImplementation(invoke);
    vi.stubGlobal("fetch", mocks.fetch);
    // No variable from the developer's shell may decide the outcome.
    for (const name of Object.keys(process.env)) if (/_BASE_URL$|_API_BASE$|^VENICE_API_KEY$/.test(name)) vi.stubEnv(name, "");
    registerIpc({ setPush: vi.fn(), configGet: mocks.configGet } as unknown as DaemonBridge, {} as BrowserPane);
  });

  it("reads and writes nothing while registering", () => {
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.setKey).not.toHaveBeenCalled();
    expect(mocks.configGet).not.toHaveBeenCalled();
  });

  it("asks main with no argument, and main copies the saved key to VENICE_API_KEY", async () => {
    const api = mocks.exposed.value as AgencPreloadApi;
    const result = await api.adoptVeniceCustomEndpointKey();
    expect(mocks.invoke).toHaveBeenCalledExactlyOnceWith("agenc:adoptVeniceCustomEndpointKey");
    expect(result).toEqual({ ok: true });
    expect(mocks.configGet).toHaveBeenCalledExactlyOnceWith("providers.openai-compatible.base_url");
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENAI_COMPATIBLE_API_KEY");
    expect(mocks.setKey).toHaveBeenCalledExactlyOnceWith("VENICE_API_KEY", KEY);
    expect(mocks.decryptKeys).not.toHaveBeenCalled();
    // Nothing goes over the network, and the key never comes back.
    expect(mocks.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain(KEY);
  });

  it("ignores names, values and servers the renderer adds", async () => {
    await invoke("agenc:adoptVeniceCustomEndpointKey", "OPENAI_API_KEY", "attacker-value", "https://attacker.invalid/v1");
    expect(mocks.getKey).toHaveBeenCalledExactlyOnceWith("OPENAI_COMPATIBLE_API_KEY");
    expect(mocks.setKey).toHaveBeenCalledExactlyOnceWith("VENICE_API_KEY", KEY);
  });

  it("copies nothing when Core's Custom endpoint points elsewhere", async () => {
    mocks.configGet.mockResolvedValue("https://my-proxy.example/v1");
    expect(await invoke("agenc:adoptVeniceCustomEndpointKey"))
      .toEqual({ ok: false, error: "The Custom endpoint does not point to Venice, so its key is not copied." });
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.setKey).not.toHaveBeenCalled();
  });

  it("copies nothing while the environment moves the Custom endpoint, without asking Core", async () => {
    vi.stubEnv("OPENAI_COMPATIBLE_BASE_URL", "http://127.0.0.1:8000/v1");
    expect(await invoke("agenc:adoptVeniceCustomEndpointKey")).toMatchObject({ ok: false });
    expect(mocks.configGet).not.toHaveBeenCalled();
    expect(mocks.getKey).not.toHaveBeenCalled();
    expect(mocks.setKey).not.toHaveBeenCalled();
  });
});
