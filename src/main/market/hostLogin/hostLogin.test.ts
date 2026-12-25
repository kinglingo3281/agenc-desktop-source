import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { codexLogin, readCodexAuth, chatgptAccountId, CODEX_KEYRING_LINE } from "./codex.js";
import { agyLogin, execFile, businessIdentity, parseAgyToken, decodeKeyringValue, type Exec } from "./agy.js";
import { AGY_BUSINESS_ROUTES, CODEX_ROUTES, injectToken, routeAllowed } from "./routes.js";
import { dropLegacyLoginHomes, loginEnv, sellerClaudeDir, sellerCodexHome, setPackagedBuild } from "./home.js";
import { ensureHostBinary, pinnedBinary } from "./binary.js";
import { LoginRefused, RenewalNotRun } from "./types.js";

const standin = join(__dirname, "../../../../tests/fixtures/codex-room/standin-codex.mjs");
const dirs: string[] = [];
const rooms = () => { const d = mkdtempSync(join(tmpdir(), "host-login-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const bin = async () => standin;

describe("the seller's own agent homes", () => {
  it("resolve like the official programs do and drop earlier private homes at start", () => {
    expect(sellerCodexHome({ CODEX_HOME: "/x/codex" }, "/h")).toBe("/x/codex");
    expect(sellerCodexHome({}, "/h")).toBe(join("/h", ".codex"));
    expect(sellerClaudeDir({ CLAUDE_CONFIG_DIR: "/x/c" }, "/h")).toBe("/x/c");
    expect(sellerClaudeDir({ CLAUDE_CONFIG_DIR: "" }, "/h")).toBe(join("/h", ".claude"));
    const r = rooms();
    mkdirSync(join(r, ".host-logins", "codex"), { recursive: true });
    dropLegacyLoginHomes(r);
    expect(existsSync(join(r, ".host-logins"))).toBe(false);
  });
});

const sellerHome = () => { const d = rooms(); const home = join(d, "codex-home"); mkdirSync(home); return home; };
/** The stand-in program's own `login` leaves the seller's auth.json, as the real one does. */
const signedIn = (home: string, env: Record<string, string> = {}) =>
  spawnSync(standin, ["login"], { env: { ...process.env, CODEX_HOME: home, ...env } });
describe("Codex's own login on the host, in the seller's own CODEX_HOME", () => {
  it("reads only the access token from the seller's own home", async () => {
    const home = sellerHome();
    signedIn(home);
    const cred = await codexLogin({ home: () => home, binaries: async () => [standin] }).current();
    expect(cred?.subject).toBe("acct-standin");
    expect(cred!.expires).toBeGreaterThan(Date.now());
    expect(JSON.stringify(cred)).not.toMatch(/refresh/);
    expect(chatgptAccountId(cred!.access)).toBe("acct-standin");
  });
  it("uses the CODEX_HOME variable, else the home folder's .codex, and never a private home", async () => {
    const r = rooms(), log = join(r, "log.txt");
    const home = sellerHome();
    signedIn(home, { STANDIN_TTL: "5" });
    process.env.CODEX_HOME = home;
    try {
      const login = codexLogin({ binaries: async () => [standin], env: { STANDIN_LOG: log } });
      await login.renew();
      expect(readFileSync(log, "utf8")).toContain("argv app-server home=" + home);
      expect(existsSync(join(r, ".host-logins"))).toBe(false);
    } finally { delete process.env.CODEX_HOME; }
  });
  it("never writes the seller's config.toml or any other file of the seller's home except through the official program", async () => {
    const home = sellerHome();
    signedIn(home);
    writeFileSync(join(home, "config.toml"), 'model = "mine"\n');
    const before = readdirSync(home).sort();
    const login = codexLogin({ home: () => home, binaries: async () => [standin] });
    await login.current();
    await login.hint?.();
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('model = "mine"\n');
    expect(readdirSync(home).sort()).toEqual(before);
    // Reading from a home with no config.toml does not make one.
    const empty = sellerHome(); signedIn(empty);
    await codexLogin({ home: () => empty, binaries: async () => [standin] }).current();
    await codexLogin({ home: () => empty, binaries: async () => [standin], env: { STANDIN_TTL: "5" } }).renew();
    expect(existsSync(join(empty, "config.toml"))).toBe(false);
  });
  it("renews only by running the official program, and tries the seller's own program when the first cannot", async () => {
    const r = rooms(), log = join(r, "log.txt");
    const home = sellerHome();
    signedIn(home, { STANDIN_TTL: "5" });
    const login = codexLogin({ home: () => home, binaries: async () => ["/nonexistent/pinned-codex", standin], env: { STANDIN_LOG: log } });
    const first = await login.current();
    const next = await login.renew();
    expect(next.access).not.toBe(first!.access);
    expect(next.expires - Date.now()).toBeGreaterThan(3000_000);
    expect(readFileSync(log, "utf8")).toMatch(/argv app-server[\s\S]*refresh/);
    expect((await login.current())?.access).toBe(next.access);
  });
  it("reports a revoked login as refused with the agent's own words", async () => {
    const home = sellerHome();
    signedIn(home, { STANDIN_TTL: "5" });
    await expect(codexLogin({ home: () => home, binaries: async () => [standin], env: { STANDIN_REVOKE: "1" } }).renew()).rejects.toThrow("Sign in to Codex again.");
  });
  // Review of 0.1.25: a renewal whose program could not start, or did not finish in time, marked the login refused for
  // good ("Sign in to Codex again."), so a later valid login of the same account stayed refused. Only a renewal that ran
  // says so, as for Claude Code (claude.test.ts); one that did not run is tried again at the next check.
  describe("a renewal whose program did not run to its end", () => {
    const failure = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error);
    it("could not start, with a login near its end: tried again later, never a refusal", async () => {
      const home = sellerHome();
      signedIn(home, { STANDIN_TTL: "5" });
      const error = await failure(codexLogin({ home: () => home, binaries: async () => ["/nonexistent/pinned-codex", "/nonexistent/own-codex"] }).renew());
      expect(error).toBeInstanceOf(RenewalNotRun);
      expect(error).not.toBeInstanceOf(LoginRefused);
      expect((error as Error).message).toBe("Codex could not be started to renew its login.");
    });
    it("did not finish in time: tried again later, never a refusal", async () => {
      const home = sellerHome();
      signedIn(home, { STANDIN_TTL: "5" });
      const error = await failure(codexLogin({ home: () => home, binaries: async () => [standin], env: { STANDIN_RENEW_DELAY_MS: "5000" }, renewTimeoutMs: 300 }).renew());
      expect(error).toBeInstanceOf(RenewalNotRun);
      expect((error as Error).message).toBe("Codex did not finish renewing its login in time.");
    });
    it("exited before it answered: tried again later, never a refusal", async () => {
      // Reviews of 0.1.25: a program that exits at once was taken as a finished refresh, and the login marked refused.
      const home = sellerHome();
      signedIn(home, { STANDIN_TTL: "5" });
      const quits = join(rooms(), "quits-at-once");
      writeFileSync(quits, "#!/bin/sh\nexit 0\n", { mode: 0o700 });
      const error = await failure(codexLogin({ home: () => home, binaries: async () => [quits] }).renew());
      expect(error).toBeInstanceOf(RenewalNotRun);
      expect((error as Error).message).toBe("Codex stopped before it renewed its login.");
      // The same for the seller's own Codex reading a keyring login.
      const keyring = sellerHome();
      writeFileSync(join(keyring, "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
      expect(await failure(codexLogin({ home: () => keyring, binaries: async () => [standin], ownBinary: () => quits }).renew())).toBeInstanceOf(RenewalNotRun);
    });
    it("one program could not start and the next ran to its end: its answer decides", async () => {
      const home = sellerHome();
      signedIn(home, { STANDIN_TTL: "5" });
      const refused = await failure(codexLogin({ home: () => home, binaries: async () => ["/nonexistent/pinned-codex", standin], env: { STANDIN_REVOKE: "1" } }).renew());
      expect(refused).toBeInstanceOf(LoginRefused);
      expect(refused).not.toBeInstanceOf(RenewalNotRun);
    });
    it("no program at all is a refusal, as before", async () => {
      const home = sellerHome();
      signedIn(home, { STANDIN_TTL: "5" });
      expect(await failure(codexLogin({ home: () => home, binaries: async () => [] }).renew())).toBeInstanceOf(LoginRefused);
    });
    it("a keyring login read through the seller's own Codex, which could not start: tried again later", async () => {
      const home = sellerHome();
      writeFileSync(join(home, "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
      const login = codexLogin({ home: () => home, binaries: async () => [standin], ownBinary: () => "/nonexistent/own-codex" });
      expect(await login.current()).toBeNull();
      const error = await failure(login.renew());
      expect(error).toBeInstanceOf(RenewalNotRun);
      expect(error).not.toBeInstanceOf(LoginRefused);
    });
  });
  it("shows one clear line when the seller's settings keep the login in the OS keyring, and changes nothing", async () => {
    const home = sellerHome();
    writeFileSync(join(home, "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
    const login = codexLogin({ home: () => home, binaries: async () => ["/nonexistent"] });
    expect(await login.current()).toBeNull();
    expect(await login.hint?.()).toBe(CODEX_KEYRING_LINE);
    await expect(login.renew()).rejects.toThrow(CODEX_KEYRING_LINE);
    expect(readFileSync(join(home, "config.toml"), "utf8")).toBe('cli_auth_credentials_store = "keyring"\n');
    expect(readdirSync(home)).toEqual(["config.toml"]);
  });
  it("fails closed when a test would reach the real CODEX_HOME", async () => {
    const real = join(userInfo().homedir, ".codex");
    await expect(codexLogin({ home: () => real, binaries: async () => [] }).current()).rejects.toThrow(/real agent home/);
  });
  it("rejects a tampered auth file and an API key login", () => {
    const home = sellerHome();
    writeFileSync(join(home, "auth.json"), "{not json");
    expect(readCodexAuth(home)).toBeNull();
    writeFileSync(join(home, "auth.json"), JSON.stringify({ auth_mode: "chatgpt", tokens: { access_token: "short" } }));
    expect(readCodexAuth(home)).toBeNull();
    signedIn(home, { STANDIN_LOGIN: "apikey" });
    expect(readCodexAuth(home)).toBeNull();
  });
});

describe("the harness routes", () => {
  it("take the real token only on the official provider routes", () => {
    const ok = "https://chatgpt.com/backend-api/codex/responses";
    expect(injectToken(CODEX_ROUTES, ok, "POST", () => "real-token-0123456789", { "chatgpt-account-id": "a" })).toEqual({ authorization: "Bearer real-token-0123456789", "chatgpt-account-id": "a" });
    const read = vi.fn(() => "real-token-0123456789");
    for (const [url, method] of [
      ["https://auth.openai.com/oauth/token", "POST"],
      ["https://chatgpt.com/backend-api/codex/responses", "GET"],
      ["https://chatgpt.com/backend-api/codex/responses/../files", "POST"],
      ["https://chatgpt.com/backend-api/other", "POST"],
      ["http://chatgpt.com/backend-api/codex/responses", "POST"],
      ["https://chatgpt.com.evil.test/backend-api/codex/responses", "POST"],
      ["https://api.openai.com/v1/responses", "POST"],
      ["https://user:pw@chatgpt.com/backend-api/codex/responses", "POST"],
      ["https://chatgpt.com:8443/backend-api/codex/responses", "POST"],
    ] as const) {
      expect(() => injectToken(CODEX_ROUTES, url, method, read)).toThrow(/does not take/);
    }
    expect(read).not.toHaveBeenCalled();
  });
  it("limit Antigravity business to the Vertex routes of the models a seller can choose, and UserInfo", () => {
    const project = "my-project-123";
    const model = (name: string) => `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${name}`;
    for (const name of ["gemini-4-carbon", "gemini-4-neon", "gemini-helium", "gemini-4-hydrogen", "gemini-3.8-flash"]) for (const ask of ["generateContent", "streamGenerateContent?alt=sse", "countTokens"])
      expect(routeAllowed(AGY_BUSINESS_ROUTES, model(name) + ":" + ask, "POST"), name + ask).toBe(true);
    for (const other of ["gemini-3x8-flash:generateContent", "gemini-4-carbon-x:generateContent", "gemini-4-carbon:predict", "gemini-4-carbon:generateContent/x", "gemini-3.1-pro-preview:generateContent"])
      expect(routeAllowed(AGY_BUSINESS_ROUTES, model(other), "POST"), other).toBe(false);
    expect(routeAllowed(AGY_BUSINESS_ROUTES, model("gemini-4-carbon:generateContent"), "GET")).toBe(false);
    expect(routeAllowed(AGY_BUSINESS_ROUTES, `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/gemini-3.8-flash:generateContent`, "POST")).toBe(true);
    expect(routeAllowed(AGY_BUSINESS_ROUTES, "https://oauth2.googleapis.com/token", "POST")).toBe(false);
    expect(routeAllowed(AGY_BUSINESS_ROUTES, `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/other:generateContent`, "POST")).toBe(false);
    expect(routeAllowed(AGY_BUSINESS_ROUTES, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", "POST")).toBe(false);
  });
});

/** agy's saved login as it keeps it (measured): the oauth2 token under "token", plus its auth method. */
const agyItem = (access: string, expiry = new Date(Date.now() + 3600_000).toISOString(), authMethod = "gcp") =>
  JSON.stringify({ token: { access_token: access, token_type: "Bearer", refresh_token: "1//fake-refresh", expiry }, auth_method: authMethod, project_id: "my-project-123", region: "global", user_tier: "standard-tier" });
const info = (body: object, status = 200) => vi.fn<typeof fetch>(async () => new Response(JSON.stringify(body), { status }));
describe("Antigravity's own business login on the host", () => {
  const signal = new AbortController().signal;
  it("accepts a business account and refuses a consumer one", async () => {
    await expect(businessIdentity("token-business-0123456789", signal, info({ sub: "1", email_verified: true, hd: "corp.example.com" }))).resolves.toEqual({ sub: "1", hd: "corp.example.com" });
    await expect(businessIdentity("token-consumer-0123456789", signal, info({ sub: "2", email_verified: true }))).rejects.toThrow(/business account/);
    await expect(businessIdentity("token-unverified-012345678", signal, info({ sub: "3", email_verified: false, hd: "corp.example.com" }))).rejects.toThrow(LoginRefused);
    await expect(businessIdentity("token-denied-0123456789012", signal, info({}, 401))).rejects.toThrow(LoginRefused);
  });
  it("reads the token from the seller's own keyring without unlocking it and checks the account before any job", async () => {
    const access = "ya29.business-access-token-0123456789";
    const dump = agyItem(access);
    const calls: string[][] = [];
    const exec: Exec = vi.fn(async (command, args) => { calls.push([command, ...args]); return { code: 0, out: dump }; });
    const login = agyLogin({ binary: async () => standin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", send: info({ sub: "9", email_verified: true, hd: "corp.example.com" }) });
    expect(await login.current()).toMatchObject({ access, subject: "9" });
    expect(calls).toEqual([["/usr/bin/secret-tool", "lookup", "service", "gemini", "username", "antigravity"]]);
    // A consumer sign-in is refused on the host before any job.
    const consumer = agyLogin({ binary: async () => standin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", send: info({ sub: "9", email_verified: true }) });
    await expect(consumer.current()).rejects.toThrow(/business account/);
  });
  it("refuses a changed account when renewing", async () => {
    const dump = (a: string) => agyItem(a);
    let n = 0;
    const exec: Exec = async () => ({ code: 0, out: dump("ya29.token-number-" + ++n + "-0123456789") });
    let who = "1";
    const send = vi.fn<typeof fetch>(async () => Response.json({ sub: who, email_verified: true, hd: "corp.example.com" }));
    const login = agyLogin({ binary: async () => standin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", send });
    await login.current();
    who = "2";
    await expect(login.renew(signal)).rejects.toThrow(/account changed/);
  });
  it("stops every process of the session when it is aborted", async () => {
    const r = rooms();
    const pidFile = join(r, "pids");
    // A stand-in session: a shell that starts a helper child (like dbus-daemon) and sleeps.
    const script = `sleep 300 & echo $! > "${pidFile}"; echo $$ >> "${pidFile}"; wait`;
    const ac = new AbortController();
    const run = execFile("sh", ["-c", script], process.env as Record<string, string>, ac.signal, 60_000);
    for (let i = 0; i < 100 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").split("\n").filter(Boolean).length === 2); i++)
      await new Promise(res => setTimeout(res, 20));
    const pids = readFileSync(pidFile, "utf8").split("\n").filter(Boolean).map(Number);
    expect(pids).toHaveLength(2);
    ac.abort();
    await run;
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    await new Promise(res => setTimeout(res, 100));
    expect(pids.map(alive)).toEqual([false, false]);
  });
  it("renews with the seller's own agy program and says to sign in when the login is gone", async () => {
    const calls: string[][] = [];
    const exec: Exec = vi.fn(async (command, args) => { calls.push([command, ...args]); return { code: command === "secret-tool" ? 1 : 0, out: "" }; });
    const login = agyLogin({ binary: async () => "/usr/bin/agy", platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home: rooms(), send: info({}) });
    await expect(login.renew(signal)).rejects.toThrow("Sign in to Antigravity again.");
    expect(calls[0]).toEqual(["/usr/bin/agy", "models"]);
    await expect(agyLogin({ binary: async () => null, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home: rooms() }).renew(signal)).rejects.toThrow("Sign in to Antigravity again.");
  });
  it("reads only agy's own item on the Mac through /usr/bin/security and decodes go-keyring's base64 form", async () => {
    const value = agyItem("ya29.mac-access-token-0123456789");
    const calls: string[][] = [];
    const exec: Exec = vi.fn(async (command, args) => { calls.push([command, ...args]); return { code: 0, out: "go-keyring-base64:" + Buffer.from(value).toString("base64") + "\n" }; });
    const login = agyLogin({ binary: bin, platform: "darwin", exec, send: info({ sub: "5", email_verified: true, hd: "corp.example.com" }) });
    expect(await login.current()).toMatchObject({ access: "ya29.mac-access-token-0123456789", subject: "5" });
    expect(calls).toEqual([["/usr/bin/security", "find-generic-password", "-s", "gemini", "-a", "antigravity", "-w"]]);
    expect(decodeKeyringValue("plain")).toBe("plain");
  });
  it("never looks the keyring tool up on PATH: with none in the fixed places it reads as signed out", async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, out: "{}" }));
    expect(await agyLogin({ binary: bin, platform: "linux", exec, secretTool: null }).current()).toBeNull();
    expect(exec).not.toHaveBeenCalled();
  });
  it("says to install libsecret-tools, with no sign-in, when there is no secret-tool and no token file login", async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 1, out: "" }));
    const login = agyLogin({ binary: async () => "/usr/bin/agy", platform: "linux", exec, secretTool: null, home: rooms() });
    expect(login.hint?.()).toBe("Install the libsecret-tools package so Desktop can read your Antigravity login.");
    const refused = await login.renew(signal).catch(e => e);
    expect(refused.message).toBe("Install the libsecret-tools package so Desktop can read your Antigravity login.");
    expect(refused.signIn).toBe(false);
    // With the token file holding the login, nothing is wrong.
    const home = rooms();
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), agyItem("ya29.file-access-token-0123456789"));
    const ok = agyLogin({ binary: bin, platform: "linux", exec, secretTool: null, home, send: info({ sub: "7", email_verified: true, hd: "corp.example.com" }) });
    expect(await ok.current()).toMatchObject({ subject: "7" });
    expect(agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home }).hint?.()).toBeNull();
  });
  it("reads as signed out on a computer with no keyring tool or item", async () => {
    const exec: Exec = async () => ({ code: 1, out: "" });
    expect(await agyLogin({ binary: bin, platform: "linux", exec }).current()).toBeNull();
    expect(await agyLogin({ binary: bin, platform: "win32", exec }).current()).toBeNull();
  });
  it("parses agy's stored login: token.access_token and token.expiry only, a business method only", () => {
    expect(parseAgyToken("not json")).toBeNull();
    expect(parseAgyToken(JSON.stringify({ access_token: "abcdefghijklmnop1234", expiry: "2099-01-01T00:00:00Z" }))).toBeNull();
    expect(parseAgyToken(agyItem("abcdefghijklmnop1234", "2099-01-01T00:00:00Z"))).toEqual({ access: "abcdefghijklmnop1234", expires: Date.parse("2099-01-01T00:00:00Z"), project: "my-project-123" });
    for (const method of ["business", "aicode", "gemini_api_key", "oauth", ""]) expect(() => parseAgyToken(agyItem("abcdefghijklmnop1234", undefined, method))).toThrow(LoginRefused);
    expect(JSON.stringify(parseAgyToken(agyItem("abcdefghijklmnop1234")))).not.toContain("refresh");
  });
  it("refuses a non-business auth method before any network call", async () => {
    const send = vi.fn<typeof fetch>();
    const exec: Exec = async () => ({ code: 0, out: agyItem("ya29.consumer-access-0123456789", undefined, "gemini_api_key") });
    await expect(agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", send }).current()).rejects.toThrow(/business account/);
    expect(send).not.toHaveBeenCalled();
  });
  it("reads agy's token file when the keyring has no item, from the seller's own home only", async () => {
    const home = rooms();
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), agyItem("ya29.file-access-token-0123456789"));
    const exec: Exec = async () => ({ code: 1, out: "" });
    const login = agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home, send: info({ sub: "7", email_verified: true, hd: "corp.example.com" }) });
    expect(await login.current()).toMatchObject({ access: "ya29.file-access-token-0123456789", subject: "7" });
    const real = agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home: userInfo().homedir });
    expect(await real.current()).toBeNull();
  });
});

// macOS only (the lead runs it on the Mac): a throwaway keychain, never the login keychain, written the way go-keyring writes.
describe.skipIf(process.platform !== "darwin")("agy's Keychain item (throwaway keychain)", () => {
  it("reads service gemini, account antigravity through /usr/bin/security", async () => {
    const r = rooms(), keychain = join(r, "agy.keychain-db");
    const sec = (...a: string[]) => { const x = spawnSync("/usr/bin/security", a, { encoding: "utf8" }); if (x.status !== 0) throw new Error(x.stderr); };
    const before = spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
    try {
    sec("create-keychain", "-p", "pw", keychain); sec("unlock-keychain", "-p", "pw", keychain);
    const value = agyItem("ya29.keychain-access-0123456789");
    sec("add-generic-password", "-U", "-s", "gemini", "-a", "antigravity", "-w", "go-keyring-base64:" + Buffer.from(value).toString("base64"), keychain);
    // Another item that is not agy's must never be read.
    sec("add-generic-password", "-U", "-s", "other", "-a", "someone", "-w", "secret-of-another-app", keychain);
    const login = agyLogin({ binary: bin, platform: "darwin", keychain, send: info({ sub: "5", email_verified: true, hd: "corp.example.com" }) });
    const cred = await login.current();
    expect(cred?.access).toBe("ya29.keychain-access-0123456789");
    } finally {
      spawnSync("/usr/bin/security", ["delete-keychain", keychain]);
      const now = spawnSync("/usr/bin/security", ["list-keychains", "-d", "user"], { encoding: "utf8" }).stdout;
      if (now !== before) spawnSync("/usr/bin/security", ["list-keychains", "-d", "user", "-s", ...before.split("\n").map(l => l.trim().replace(/^"|"$/g, "")).filter(Boolean)]);
    }
  });
});

describe("pinned official programs", () => {
  it("pin both harnesses for the supported hosts", () => {
    for (const t of ["linux-x64", "linux-arm64", "darwin-arm64", "darwin-x64"]) expect(pinnedBinary("codex", t)?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pinnedBinary("agy", "linux-x64")?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(pinnedBinary("agy", "darwin-arm64")).toBeNull();
  });
  it.each(["headers", "body"])("bounds renewal and cancels a download stalled at its %s", async stage => {
    const home = sellerHome(), cache = rooms();
    signedIn(home);
    let answer!: (response: Response) => void;
    const late = new Promise<Response>(resolve => { answer = resolve; });
    let downloadSignal: AbortSignal | undefined;
    const cancelBody = vi.fn();
    const get: typeof fetch = async (_url, init) => {
      downloadSignal = init?.signal ?? undefined;
      return stage === "headers" ? late : new Response(new ReadableStream({ cancel: cancelBody }));
    };
    const fallback = [standin];
    const triedFallback = vi.spyOn(fallback, Symbol.iterator);
    let lookup: Promise<string[]> | undefined;
    const login = codexLogin({
      home: () => home, renewalDeadlineMs: 200,
      binaries: signal => {
        lookup = ensureHostBinary("codex", cache, signal, "linux-x64", get).then(binary => [binary], () => fallback);
        return lookup;
      },
    });
    const result = login.renew().catch((error: unknown) => error);
    expect(await result).toBeInstanceOf(RenewalNotRun);
    expect(downloadSignal?.aborted).toBe(true);
    answer(new Response("late archive"));
    if (stage === "body") await vi.waitFor(() => expect(cancelBody).toHaveBeenCalledOnce());
    await lookup;
    expect(readdirSync(cache)).toEqual([]);
    expect(triedFallback).not.toHaveBeenCalled();
  });
  it("refuses a download that differs from its pin", async () => {
    const r = rooms();
    const get = vi.fn<typeof fetch>(async () => new Response(Buffer.from("not the release")));
    await expect(ensureHostBinary("codex", r, new AbortController().signal, "linux-x64", get)).rejects.toThrow(/differs from its pin/);
    expect(existsSync(join(r, "codex-0.172.0-ad83b94c093f"))).toBe(false);
  });
});
describe("the test override of the official program", () => {
  afterEach(() => { setPackagedBuild(false); delete process.env.AGENC_HOST_LOGIN_CODEX_BINARY; delete process.env.STANDIN_X; });
  it("is honored with its pass-through only in an unpackaged build", async () => {
    process.env.AGENC_HOST_LOGIN_CODEX_BINARY = standin; process.env.STANDIN_X = "1";
    setPackagedBuild(false);
    expect(await ensureHostBinary("codex", rooms(), new AbortController().signal)).toBe(standin);
    expect(loginEnv({}).STANDIN_X).toBe("1");
  });
  it("is ignored in a packaged build, which runs only the pinned program", async () => {
    process.env.AGENC_HOST_LOGIN_CODEX_BINARY = standin; process.env.STANDIN_X = "1";
    setPackagedBuild(true);
    const get = vi.fn<typeof fetch>(async () => new Response(Buffer.from("not the release")));
    await expect(ensureHostBinary("codex", rooms(), new AbortController().signal, "linux-x64", get)).rejects.toThrow(/differs from its pin/);
    expect(get).toHaveBeenCalled();
    expect(loginEnv({}).STANDIN_X).toBeUndefined();
  });
});

it("refuses, under test, a macOS Antigravity read that would reach the real login Keychain", async () => {
  await expect(agyLogin({ binary: async () => null, platform: "darwin", home: tmpdir() }).current()).rejects.toThrow(/real Keychain/);
  const ok = agyLogin({ binary: async () => null, platform: "darwin", exec: async () => ({ code: 1, out: "" }), home: tmpdir() });
  expect(await ok.current()).toBeNull();
});

import { businessProject } from "./agy.js";
describe("the Google Cloud project comes from agy's own login", () => {
  it("parseAgyToken returns project_id with the token and the expiry, and nothing else of the item", () => {
    const item = agyItem("abcdefghijklmnop1234", "2099-01-01T00:00:00Z");
    expect(parseAgyToken(item)).toEqual({ access: "abcdefghijklmnop1234", expires: Date.parse("2099-01-01T00:00:00Z"), project: "my-project-123" });
    const none = JSON.parse(item); delete none.project_id;
    expect(parseAgyToken(JSON.stringify(none))).toEqual({ access: "abcdefghijklmnop1234", expires: Date.parse("2099-01-01T00:00:00Z") });
    const bad = JSON.parse(item); bad.project_id = "Not A Project!";
    expect(parseAgyToken(JSON.stringify(bad))?.project).toBeUndefined();
    expect(JSON.stringify(parseAgyToken(item))).not.toMatch(/refresh|region|user_tier/);
  });
  it("the login carries the project, and agy's wins over a typed one", async () => {
    const exec: Exec = async () => ({ code: 0, out: agyItem("ya29.project-access-0123456789") });
    const cred = await agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home: rooms(), send: info({ sub: "3", email_verified: true, hd: "corp.example.com" }) }).current();
    expect(cred?.project).toBe("my-project-123");
    expect(businessProject("typed-project-999", cred)).toBe("my-project-123");
    expect(businessProject("typed-project-999", { })).toBe("typed-project-999");
    expect(businessProject(undefined, {})).toBeNull();
    expect(businessProject("Bad Project", null)).toBeNull();
  });
});

import { businessGrant, AGY_NEEDS_PROJECT } from "./agy.js";
describe("the business grant (R15-2, R15-5)", () => {
  const cred = (project?: string) => ({ access: "ya29.grant-access-token-0123456789", expires: Date.now() + 3600_000, subject: "s", ...(project && { project }) });
  const decode = (grant: string) => JSON.parse(Buffer.from(grant.slice(7), "base64url").toString());
  it("reads agy's login once at the seller's choice and takes its project", async () => {
    const current = vi.fn(async () => cred("agy-project-123")); const renew = vi.fn();
    expect(decode(await businessGrant(undefined, { current }, renew))).toMatchObject({ project: "agy-project-123" });
    expect(current).toHaveBeenCalledOnce(); expect(renew).not.toHaveBeenCalled();
  });
  it("a refused login (a consumer account, a missing tool, a refused renewal) is rethrown with a typed project or a cached grant: nothing is built", async () => {
    const refused = new LoginRefused("Use a Google business account. Consumer Google plans are not accepted.", false);
    for (const typed of [undefined, "typed-project-999"])
      await expect(businessGrant(typed, { current: async () => { throw refused; } }, async () => cred("p-12345"))).rejects.toBe(refused);
    const gone = new LoginRefused("Sign in to Antigravity again.");
    await expect(businessGrant(undefined, { current: async () => null }, async () => { throw gone; })).rejects.toBe(gone);
  });
  it("with no project in agy's login and none typed, the row gets the project line, not a generic one", async () => {
    const e = await businessGrant(undefined, { current: async () => cred() }, async () => cred()).catch(x => x);
    expect(e).toBeInstanceOf(LoginRefused);
    expect(e.message).toBe(AGY_NEEDS_PROJECT);
    expect(decode(await businessGrant("typed-project-999", { current: async () => cred() }, async () => cred()))).toMatchObject({ project: "typed-project-999" });
  });
});

it("after a real account change, a new choice (forget) is accepted, while renewals of the old grant keep refusing (R16-4)", async () => {
  let who = "1";
  const exec: Exec = async () => ({ code: 0, out: agyItem("ya29.account-token-0123456789") });
  const send = vi.fn<typeof fetch>(async () => Response.json({ sub: who, email_verified: true, hd: "corp.example.com" }));
  const login = agyLogin({ binary: bin, platform: "linux", exec, secretTool: "/usr/bin/secret-tool", home: rooms(), send });
  await login.current();
  who = "2";
  await expect(login.current()).rejects.toThrow(/account changed/);
  // The seller chooses Antigravity again: the new choice starts clean.
  login.forget?.();
  expect(await login.current()).toMatchObject({ subject: "2" });
  who = "3";
  await expect(login.current()).rejects.toThrow(/account changed/);
});
it("the Antigravity business choice forgets the account first (source order)", () => {
  const src = readFileSync(join(__dirname, "../marketBoot.ts"), "utf8");
  const branch = src.slice(src.indexOf("if (choice === businessAgent) {"));
  expect(branch.indexOf("logins.agy.forget?.()")).toBeGreaterThan(0);
  expect(branch.indexOf("logins.agy.forget?.()")).toBeLessThan(branch.indexOf("businessGrant("));
});

it("the business grant carries the Google account of agy's login (R17-3)", async () => {
  const cred = { access: "ya29.grant-access-token-0123456789", expires: Date.now() + 3600_000, subject: "acct-77", project: "agy-project-123" };
  const grant = await businessGrant(undefined, { current: async () => cred }, async () => cred);
  expect(JSON.parse(Buffer.from(grant.slice(7), "base64url").toString())).toMatchObject({ project: "agy-project-123", subject: "acct-77" });
});
