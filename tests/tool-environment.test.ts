// A program that asks no AI provider anything starts without the AI keys in the person's environment. What git and gh
// sign in with stays, and so does everything else.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, getPath: () => "/unused", getVersion: () => "test" }, shell: {} }));
import { liveLocalModelDeps, startLocalRuntime } from "../src/main/localModels.js";
import { HIDDEN_KEY_NAMES, withoutAiKeys } from "../src/main/providerEnvOverrides.js";
import { liveRuntimeDeps } from "../src/main/runtimes.js";

const TOOLS = ["GITHUB_TOKEN", "GH_TOKEN", "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN"];
const all = Object.fromEntries([...HIDDEN_KEY_NAMES, "AGENC_XAI_API_KEY"].map((name) => [name, `invented-${name}`]));

describe("the environment of a tool", () => {
  it("has the person's variables and what git, gh and Amazon's tools sign in with, and no AI key", () => {
    const base = { ...all, PATH: "/usr/bin", NPM_TOKEN: "theirs", HTTPS_PROXY: "http://127.0.0.1:9" };
    expect(withoutAiKeys(base)).toEqual({ PATH: "/usr/bin", NPM_TOKEN: "theirs", HTTPS_PROXY: "http://127.0.0.1:9",
      ...Object.fromEntries(TOOLS.map((name) => [name, `invented-${name}`])) });
    expect(withoutAiKeys(base, ["OLLAMA_API_KEY"])).toMatchObject({ OLLAMA_API_KEY: "invented-OLLAMA_API_KEY" });
    expect(base.OPENAI_API_KEY).toBe("invented-OPENAI_API_KEY");
  });
});

describe.skipIf(process.platform === "win32")("programs the app starts", () => {
  let folder = "";
  const seen = (name: string): string[] => readFileSync(join(folder, name), "utf8").split("\n").flatMap((line) => /^([A-Z_]+)=invented-/.exec(line)?.[1] ?? []).sort();
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "agenc-tool-env-"));
    mkdirSync(join(folder, "bin"));
    for (const name of ["ollama", "brew", "llm-checker"]) {
      writeFileSync(join(folder, "bin", name), `#!/bin/sh\n/usr/bin/env > "${folder}/${name}-$1.partial"; mv "${folder}/${name}-$1.partial" "${folder}/${name}-$1"\n`);
      chmodSync(join(folder, "bin", name), 0o755);
    }
    vi.stubEnv("PATH", `${join(folder, "bin")}:/usr/bin:/bin`);
    for (const [name, value] of Object.entries(all)) vi.stubEnv(name, value);
  });
  afterEach(() => { vi.unstubAllEnvs(); rmSync(folder, { recursive: true, force: true }); });

  it("get no AI key but their own: the installer, the model checker and the model server", async () => {
    await liveRuntimeDeps.exec("brew", ["install"], 8_000);
    await liveLocalModelDeps.exec("llm-checker", ["list"], 8_000);
    await liveRuntimeDeps.exec("ollama", ["list"], 8_000);
    for (const run of ["brew-install", "llm-checker-list"]) expect(seen(run), run).toEqual([...TOOLS].sort());
    expect(seen("ollama-list")).toEqual([...TOOLS, "OLLAMA_API_KEY"].sort());
    // The server is started once and outlives the app.
    const started = (): boolean => existsSync(join(folder, "ollama-serve"));
    await startLocalRuntime({ exec: async () => "", fetchJson: async () => { if (!started()) throw new Error("not yet"); return { version: "1" }; } });
    expect(seen("ollama-serve")).toEqual([...TOOLS, "OLLAMA_API_KEY"].sort());
  }, 20_000);
});
