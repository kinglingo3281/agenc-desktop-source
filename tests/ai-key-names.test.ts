// Every name the app keeps a provider's key under counts as a key wherever keys are left out: tools, commands that ask no
// provider anything, sign-in, and what the no-window host shows.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { isPackaged: false, isReady: () => true, getPath: () => "/unused", getVersion: () => "test" }, shell: {},
  safeStorage: { isEncryptionAvailable: () => false } }));
import { createCliBridgeFields, runAgencCli, runJsonAuthCommand } from "../src/main/daemon/cli.js";
import { HIDDEN_KEY_NAMES, withoutAiKeys } from "../src/main/providerEnvOverrides.js";
import { providerSecrets } from "../src/main/web/machine.js";

const all = Object.fromEntries([...HIDDEN_KEY_NAMES].map((name) => [name, `invented-${name.toLowerCase()}`]));
let folder = "";
afterEach(() => { vi.unstubAllEnvs(); if (folder) rmSync(folder, { recursive: true, force: true }); folder = ""; });

describe("the names of provider keys", () => {
  it("are left out for a tool, but for what git, gh and Amazon's tools sign in with", () => {
    expect(Object.keys(withoutAiKeys(all)).sort()).toEqual(["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_SESSION_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"]);
  });

  it.skipIf(process.platform === "win32")("are left out for management commands and for sign-in", async () => {
    folder = mkdtempSync(join(tmpdir(), "agenc-key-names-"));
    writeFileSync(join(folder, "agenc"), `#!/bin/sh\n/usr/bin/env > "${join(folder, "seen")}"\necho '{"ok":true}'\n`);
    chmodSync(join(folder, "agenc"), 0o755);
    vi.stubEnv("AGENC_BIN", join(folder, "agenc"));
    for (const [name, value] of Object.entries(all)) vi.stubEnv(name, value);
    const keys = (): string[] => readFileSync(join(folder, "seen"), "utf8").split("\n").filter((line) => line.includes("=invented-"));
    await runAgencCli(["plugin", "list"]);
    expect(keys()).toEqual([]);
    await runJsonAuthCommand(createCliBridgeFields(new Set()), ["grok-login", "--json"], 8_000);
    expect(keys()).toEqual([]);
  });

  it("are all hidden by the no-window host", () => {
    expect(providerSecrets(all).sort()).toEqual(Object.values(all).sort());
  });
});
