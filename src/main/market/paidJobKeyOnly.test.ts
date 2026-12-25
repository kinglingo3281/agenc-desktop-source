import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
// A stranger's paid job runs only on the seller's own API key, never on a
// subscription sign-in (OpenAI's Sign in with ChatGPT terms 3.1, xAI's terms).
// The person's own jobs and chats are unchanged.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { choosePaidJobModel, coreModelDefaults, NOT_FOR_PAID_JOBS, paidJobModelLine } from "./paidJobModel.js";
import { paidJobModelNow } from "./paidJobModelNow.js";
import { keysForProvider, readJobKeys } from "./jobRoom/jobKeysClient.js";
import { serveJobKeys } from "./jobKeys.js";
import { jobEnvironment, KEY_REFUSED_EXIT, paidJobKeyProblem } from "./jobRoom/job.js";

const OPENAI_DEFAULT = 'model_provider = "openai"\nmodel = "gpt-6"\n';
const GROK_DEFAULT = 'model_provider = "grok"\nmodel = "grok-4.6"\n';
const REPO = resolve(fileURLToPath(new URL(".", import.meta.url)), "../../..");

describe("a stranger's paid job and sign-ins", () => {
  it("never picks a seller with only a ChatGPT sign-in", () => {
    expect(choosePaidJobModel({ env: { OPENAI_AUTH_MODE: "oauth" }, ...coreModelDefaults(OPENAI_DEFAULT) })).toBeNull();
  });

  it("never picks a seller with only an X sign-in", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT) })).toBeNull();
  });

  it("goes past a signed-in default to a provider with a key", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth", DEEPSEEK_API_KEY: "sk-d" }, ...coreModelDefaults(GROK_DEFAULT) }))
      .toEqual({ provider: "deepseek", model: null });
  });

  it("still counts the person's own sign-in for their own work and chats", () => {
    expect(choosePaidJobModel({ env: { GROK_AUTH_MODE: "oauth" }, ...coreModelDefaults(GROK_DEFAULT), signIns: true })?.provider).toBe("grok");
  });

  it("keeps providers whose terms were not read out of paid jobs", () => {
    expect([...NOT_FOR_PAID_JOBS].sort()).toEqual(["abliteration", "github", "qwen-token-plan", "venice", "zai-coding-plan"]);
    for (const env of [{ GITHUB_TOKEN: "gh" }, { ZAI_CODING_PLAN_API_KEY: "z" }, { QWEN_TOKEN_PLAN_API_KEY: "q" },
      { VENICE_API_KEY: "v" }, { ABLIT_KEY: "a" }, { ABLITERATION_API_KEY: "a" }] as Record<string, string>[]) {
      expect(choosePaidJobModel({ env, defaultProvider: null, defaultModel: null })).toBeNull();
    }
    expect(choosePaidJobModel({ env: { GITHUB_TOKEN: "gh" }, defaultProvider: "github", defaultModel: "gpt-6" })).toBeNull();
    expect(choosePaidJobModel({ env: { GITHUB_TOKEN: "gh" }, defaultProvider: null, defaultModel: null, signIns: true })?.provider).toBe("github");
  });

  it.each([
    ["venice", "VENICE_API_KEY", "zai-org-glm-5-2"], ["abliteration", "ABLIT_KEY", "abliterated-model-large-v2"],
  ])("runs a paid job on the next key when %s is the default, and the person's own work on %s", (provider, key, model) => {
    const chosen = coreModelDefaults(`model_provider = "${provider}"\nmodel = "${model}"\n`);
    expect(choosePaidJobModel({ env: { [key]: "k" }, ...chosen })).toBeNull();
    expect(choosePaidJobModel({ env: { [key]: "k", DEEPSEEK_API_KEY: "sk-d" }, ...chosen })).toEqual({ provider: "deepseek", model: null });
    expect(choosePaidJobModel({ env: { [key]: "k", DEEPSEEK_API_KEY: "sk-d" }, ...chosen, signIns: true })).toEqual({ provider, model });
  });

  it.each(["https://api.venice.ai/api/v1", "https://API.venice.ai./api/v1/", "https://api.abliteration.ai/v1"])(
    "keeps the two out of paid jobs behind the Custom endpoint too: %s", async (address) => {
      const env = { OPENAI_COMPATIBLE_API_KEY: "k" };
      const home = await mkdtemp(join(tmpdir(), "paid-job-endpoint-"));
      try {
        await writeFile(join(home, "config.toml"), `model_provider = "openai-compatible"\nmodel = "m"\n[providers.openai-compatible]\nbase_url = "${address}"\n`);
        expect(paidJobModelNow(env, home)).toBeNull();
        expect(paidJobModelNow({ ...env, DEEPSEEK_API_KEY: "sk-d" }, home)).toEqual({ provider: "deepseek", model: null });
        // The person's own chats and jobs stay on it.
        expect(paidJobModelNow(env, home, true)).toEqual({ provider: "openai-compatible", model: "m" });
        await writeFile(join(home, "config.toml"), 'model_provider = "openai-compatible"\nmodel = "m"\n');
        expect(paidJobModelNow({ ...env, OPENAI_COMPATIBLE_BASE_URL: address }, home)).toBeNull();
        // Any other server behind it is chosen as before.
        for (const other of ["https://proxy.example/v1", "https://venice.ai.example/v1", "http://127.0.0.1:8000/v1"]) {
          await writeFile(join(home, "config.toml"), `model_provider = "openai-compatible"\nmodel = "m"\n[providers.openai-compatible]\nbase_url = "${other}"\n`);
          expect(paidJobModelNow(env, home)).toEqual({ provider: "openai-compatible", model: "m" });
        }
      } finally { await rm(home, { recursive: true, force: true }); }
    });

  it("takes the two last where nobody named a provider", () => {
    const none = { defaultProvider: null, defaultModel: null, signIns: true };
    expect(choosePaidJobModel({ env: { VENICE_API_KEY: "v", ABLIT_KEY: "a", GROQ_API_KEY: "g" }, ...none })?.provider).toBe("groq");
    expect(choosePaidJobModel({ env: { ABLIT_KEY: "a" }, ...none })?.provider).toBe("abliteration");
  });

  it("never puts a stranger's job on a Grok composer model", () => {
    const composer = 'model_provider = "grok"\nmodel = "grok-composer-2.5-fast"\n';
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai" }, ...coreModelDefaults(composer) })).toBeNull();
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai", DEEPSEEK_API_KEY: "sk-d" }, ...coreModelDefaults(composer) })?.provider).toBe("deepseek");
    const providerDefault = '[providers.grok]\ndefault_model = "grok-composer-2.5-fast"\n';
    expect(choosePaidJobModel({ env: { XAI_API_KEY: "xai" }, ...coreModelDefaults(providerDefault) })).toBeNull();
  });

  it("hands a stranger's job the key with its sign-in choice set to the key", () => {
    const env = { OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth" };
    expect(keysForProvider(env, "openai")).toEqual({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "api-key" });
    expect(keysForProvider({ XAI_API_KEY: "xai" }, "grok")).toEqual({ XAI_API_KEY: "xai", GROK_AUTH_MODE: "api-key" });
    expect(keysForProvider(env, "openai", true)).toEqual({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth" });
  });

  it("forces every sign-in mode to the key in a stranger's job environment, written last", () => {
    const env = jobEnvironment({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "oauth", GROK_AUTH_MODE: "oauth" });
    expect(env).toMatchObject({ OPENAI_API_KEY: "sk-o", OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "api-key", GEMINI_AUTH_MODE: "api-key" });
    expect(jobEnvironment({ OPENAI_AUTH_MODE: "oauth" }, true)).toEqual({ OPENAI_AUTH_MODE: "oauth", WEB_SEARCH_PROVIDER: "native" });
  });

  it("requires authorization for every job and an API key for external jobs", () => {
    expect(paidJobKeyProblem(null, "external")).toMatch(/key door did not answer/);
    expect(paidJobKeyProblem({ model: null }, "external")).toMatch(/no API key/);
    expect(paidJobKeyProblem({ model: { provider: "deepseek", model: null } }, "external")).toBeNull();
    expect(paidJobKeyProblem(null, "own")).toMatch(/could not authorize/);
    expect(paidJobKeyProblem({ model: null }, "own")).toBeNull();
  });

  it("the key door names no model for a signed-in seller without a key, and the person's own job still may", async () => {
    const folder = await mkdtemp(join(tmpdir(), "paid-job-key-only-"));
    let ownLaunch = false;
    const door = await serveJobKeys({ readLaunch: async () => roomLaunch("core", ownLaunch),
      folder,
      sessionEnv: () => ({ OPENAI_AUTH_MODE: "oauth" }),
      jobModel: (env, own) => choosePaidJobModel({ env, ...coreModelDefaults(OPENAI_DEFAULT), signIns: own }),
    });
    try {
      const stranger = await readJobKeys(join(folder, "agent"));
      expect(stranger?.model).toBeNull();
      expect(stranger?.env).toEqual({});
      ownLaunch = true;
      const own = await readJobKeys(join(folder, "agent"), undefined, true);
      expect(own?.model?.provider).toBe("openai");
      expect(own?.env).toEqual({ OPENAI_AUTH_MODE: "oauth" });
    } finally {
      await door.close();
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("says in Settings > Market that paid jobs need an API key, and which", () => {
    const missing = paidJobModelLine(null);
    expect(missing).toContain("API key for AgenC in Settings > Providers");
    expect(missing).toContain("Settings > Market");
    expect(missing).toContain("DeepSeek Harness");
    expect(paidJobModelLine({ provider: "deepseek", model: "deepseek-v4.1-flash" })).toBe("Paid jobs run on your DeepSeek API key, model deepseek v4.1 flash.");
  });
});

describe("the job program with no key door", () => {
  it("refuses a stranger's job before it starts and exits as for a refused key, so the claim is given back", () => {
    const work = mkdtempSync(join(tmpdir(), "job-room-no-door-"));
    try {
      const program = join(work, "job-room.mjs");
      const built = spawnSync(process.execPath, [join(REPO, "scripts/build-job-room.mjs"), "--out", program], { cwd: REPO, encoding: "utf8" });
      expect(built.status, built.stderr).toBe(0);
      const roomDir = join(work, "rooms", "agent");
      mkdirSync(roomDir, { recursive: true, mode: 0o700 });
      const ran = spawnSync(process.execPath, [program, "job", roomDir, "/nonexistent/agenc", "60", work, "", "", "", "Write one line."], {
        cwd: work, encoding: "utf8", env: { PATH: process.env.PATH ?? "", HOME: work }, timeout: 60_000,
      });
      expect(ran.status).toBe(KEY_REFUSED_EXIT);
      expect(ran.stderr).toContain("no delivery: Desktop's key door did not answer, and a paid job runs only on the seller's own API key");
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }, 120_000);
});
