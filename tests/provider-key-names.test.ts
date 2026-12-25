// The key store holds providers' keys only: the names Core reads them from. Core starts with these as its environment.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const profile = vi.hoisted(() => ({ dir: "" }));
vi.mock("electron", () => ({
  app: { isPackaged: false, isReady: () => true, getPath: () => profile.dir, getVersion: () => "test" },
  shell: {},
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret",
    encryptString: (value: string) => Buffer.from(`sealed:${value}`),
    decryptString: (value: Buffer) => value.toString().replace(/^sealed:/, ""),
  },
}));
import { agencSpawnEnv } from "../src/main/daemon/cli.js";
import { decryptProviderKeys, getProviderKey, listProviderKeys, lockedProviderKeys, setProviderKey } from "../src/main/keystore.js";
import { PROVIDER_CATALOG } from "../src/renderer/src/providerCatalog.js";

const file = (): string => join(profile.dir, "provider-keys.json");
const sealed = (value: string): string => Buffer.from(`sealed:${value}`).toString("base64");

beforeEach(() => { profile.dir = mkdtempSync(join(tmpdir(), "agenc-key-names-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(profile.dir, { recursive: true, force: true });
});

/** The first key name of each provider in Core's registry (runtime/src/llm/registry/provider-info.ts), which its listing gives Settings. */
const CORE_KEY_NAMES = ["XAI_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "LMSTUDIO_API_KEY", "OPENAI_COMPATIBLE_API_KEY", "OPENROUTER_API_KEY",
  "VENICE_API_KEY", "ABLIT_KEY", "GROQ_API_KEY", "DEEPSEEK_API_KEY", "MODEL_API_KEY", "DASHSCOPE_API_KEY", "QWEN_TOKEN_PLAN_API_KEY", "OLLAMA_API_KEY",
  "CEREBRAS_API_KEY", "ZAI_API_KEY", "ZAI_CODING_PLAN_API_KEY", "GEMINI_API_KEY", "MOONSHOT_API_KEY", "MISTRAL_API_KEY", "NVIDIA_API_KEY", "MINIMAX_API_KEY",
  "GITHUB_TOKEN"];

describe("the names of saved provider keys", () => {
  it.each([...new Set([...PROVIDER_CATALOG.flatMap((meta) => meta.envVar ?? []), ...CORE_KEY_NAMES])])("keeps a key under %s, a name Settings offers", (name) => {
    setProviderKey(name, "invented-key-0001");
    expect(listProviderKeys()).toEqual([name]);
    expect(getProviderKey(name)).toBe("invented-key-0001");
    expect(agencSpawnEnv()[name]).toBe("invented-key-0001");
  });

  it.each(["NODE_OPTIONS", "PATH", "AGENC_HOME", "HTTPS_PROXY", "OPENAI_BASE_URL", "AWS_BEDROCK_ACCESS_KEY_ID"])("keeps nothing under %s", (name) => {
    expect(() => setProviderKey(name, "invented-value")).toThrow("cannot keep a key for this provider");
    expect(() => getProviderKey(name)).toThrow("The provider key slot is invalid");
    expect(existsSync(file())).toBe(false);
  });

  it("leaves a row under another name in the file, unlisted, unopened and out of Core's environment", () => {
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    writeFileSync(file(), JSON.stringify({ NODE_OPTIONS: sealed("--invented"), PATH: sealed("/invented"), DEEPSEEK_API_KEY: sealed("invented-key-0001") }));
    expect(listProviderKeys()).toEqual(["DEEPSEEK_API_KEY"]);
    expect(lockedProviderKeys()).toEqual([]);
    expect(decryptProviderKeys()).toEqual({ DEEPSEEK_API_KEY: "invented-key-0001" });
    const env = agencSpawnEnv();
    expect(env.NODE_OPTIONS).toBe("--no-warnings");
    expect(env.PATH).not.toContain("/invented");
    setProviderKey("XAI_API_KEY", "invented-key-0002");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({
      NODE_OPTIONS: sealed("--invented"), PATH: sealed("/invented"), DEEPSEEK_API_KEY: sealed("invented-key-0001"), XAI_API_KEY: sealed("invented-key-0002"),
    });
  });
});
