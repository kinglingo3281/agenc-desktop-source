import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { botPaths, prepareFolders } from "../paths.js";
import { writeWhole } from "../store/lines.js";
import { connectionInfo, packagedService, startLine } from "./service.js";

const paths = botPaths(mkdtempSync(join(tmpdir(), "bot-service-")));
prepareFolders(paths);
afterEach(() => { rmSync(paths.connection, { force: true }); vi.unstubAllEnvs(); });

describe("what the wallet service is started with", () => {
  it("lets the bot do the work by hand, and names no folder the service may open files in", () => {
    const line = startLine(paths, "mainnet") as { earn: { executor: Record<string, unknown> }; hosted: object; rpcUrl: string };
    expect(line.earn.executor).toMatchObject({ byHand: true, envAllowlist: [], readiness: { argv: [process.execPath, expect.any(String), "hand", "ready", paths.home] } });
    expect(line.earn.executor).not.toHaveProperty("filesRoot");
    expect(line.hosted).toMatchObject({ innerContentHosts: true });
    expect(startLine(paths, "sandbox")).not.toHaveProperty("hosted");
  });
  it("uses AgenC's connection with this installation's own id, or the owner's, of which only the host is told", () => {
    const first = (startLine(paths, "mainnet") as { rpcUrl: string }).rpcUrl;
    expect(new URL(first).searchParams.get("client")).toMatch(/^bot-[0-9a-f]{32}$/);
    expect((startLine(paths, "mainnet") as { rpcUrl: string }).rpcUrl).toBe(first);
    expect(connectionInfo(paths).own).toBe(false);
    // Beside AgenC's the wallet service has Solana's public one by itself, and beside the owner's it needs AgenC's.
    expect(startLine(paths, "mainnet")).not.toHaveProperty("standInUrl");
    writeWhole(paths.connection, JSON.stringify({ url: "https://solana.example/?api-key=invented" }));
    expect(startLine(paths, "mainnet")).toMatchObject({ rpcUrl: "https://solana.example/?api-key=invented", standInUrl: first });
    expect(connectionInfo(paths)).toEqual({ own: true, host: "solana.example" });
  });
  it("is a program in which a signal opens no debugger", async () => {
    const service = join(paths.home, "service.mjs"), said = join(paths.home, "said");
    writeFileSync(service, `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(said)}, JSON.stringify([process.execArgv, process.argv[2]]));\n`);
    vi.stubEnv("AGENC_MARKET_SERVICE", service);
    await expect(packagedService()({ paths, network: "sandbox", unlockSecret: "", onEvent() {}, log() {} })).rejects.toThrow("The wallet service did not start.");
    expect(existsSync(said) && JSON.parse(readFileSync(said, "utf8"))).toEqual([["--disable-sigusr1"], "serve"]);
  });
  it("is started again when the computer ends it while it starts, so a chat waits for it and hears of no fault", async () => {
    const service = join(paths.home, "service.mjs");
    writeFileSync(service, "process.kill(process.pid, \"SIGKILL\");\n");
    vi.stubEnv("AGENC_MARKET_SERVICE", service);
    await expect(packagedService()({ paths, network: "sandbox", unlockSecret: "", onEvent() {}, log() {} })).rejects.toMatchObject({ error: "starting", again: "later", message: "The wallet service was ended while it started." });
  });
});
