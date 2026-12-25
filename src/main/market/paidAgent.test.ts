import { roomLaunch } from "../../../tests/fixtures/roomLaunch.js";
import { createHash } from "node:crypto";
import { readdirSync, mkdirSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { keepProviderAdmission, tokenTag, bindPaidClaim, PAID_AGENT_FILE, paidAgentStore, paidLoginCurrent, markPaidAgentRefused } from "./paidAgent.js";
import { serveJobKeys } from "./jobKeys.js";
import { leasePaidLogin, readJobKeys } from "./jobRoom/jobKeysClient.js";
import { AROUND_JOB_MS, LONGEST_JOB_MS } from "./paidModelChoice.js";
import { paidLoginSelection } from "./hostLogin/selection.js";
import { verifyRoomProvider } from "./verifyRoomProvider.js";
import { LoginRefused, RenewalNotRun, type HostLoginCredential } from "./hostLogin/types.js";
import { codexLogin } from "./hostLogin/codex.js";

const claudeAccountId = "be792858-f908-40dc-bca7-e9400a1901ab";
const folders: string[] = [];
const fake = "fake-room-login-for-a-room";
function setup() {
  const folder = mkdtempSync(join(tmpdir(), "agent-setting-"));
  folders.push(folder);
  const sealer = {
    isEncryptionAvailable: vi.fn(() => true),
    encryptString: vi.fn(() => Buffer.from("sealed-by-test")),
    decryptString: vi.fn(() => fake),
  };
  return { folder, sealer, store: paidAgentStore(folder, sealer) };
}
it.each(["core","replacement"])("migrates a version-only refusal before %s removes its slot", change => {
  const { folder, store, sealer } = setup();
  const version = "a".repeat(64);
  writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify({agent:"codex-api",version,sealed:"b2xk"}));
  writeFileSync(join(folder, ".paid-agent-refused." + version), "");
  if (change === "core") store.save("core", undefined);
  else store.save("codex-api", "another-fake-replacement");
  store.save("core", undefined);
  const restarted = paidAgentStore(folder, sealer);
  restarted.save("codex-api", fake);
  expect(restarted.credential()).toBeNull();
});
it("refuses a tagless slot after the fingerprint was flushed but before its version marker", () => {
  const {folder,store} = setup();
  const version = "a".repeat(64);
  writeFileSync(join(folder,PAID_AGENT_FILE),JSON.stringify({agent:"codex-api",version,sealed:"b2xk"}));
  markPaidAgentRefused(folder,version,fake);
  rmSync(join(folder,".paid-agent-refused."+version));
  expect(store.credential()).toBeNull();
});
it("retains a provider denial if publishing the next generation fails", () => {
  const {store, folder, sealer} = setup();
  store.save("codex-api", fake);
  const version = store.roomLogin()!.version!;
  const epoch = join(folder, PAID_AGENT_FILE + ".epoch");
  rmSync(epoch);
  mkdirSync(epoch);
  expect(() => markPaidAgentRefused(folder, version, fake)).toThrow();
  expect(paidAgentStore(folder, sealer).credential()).toBeNull();
});
afterEach(() => {
  for (const p of folders.splice(0)) rmSync(p, { recursive: true, force: true });
});
describe("agent choice for paid jobs", () => {
  it("defaults to Core, survives restart, and forgets the login on return to Core", () => {
    const { store, folder, sealer } = setup();
    expect(store.choice()).toBe("core");
    store.save("codex-api", fake);
    expect(readFileSync(join(folder, PAID_AGENT_FILE), "utf8")).not.toContain(fake);
    const again = paidAgentStore(folder, sealer);
    expect(again.choice()).toBe("codex-api");
    expect(again.credential()).toBe(fake);
    again.save("core", undefined);
    expect(store.choice()).toBe("core");
    expect(store.credential()).toBeNull();
  });
  it("refuses unavailable storage and unknown agents, and fails closed on damaged state", () => {
    const { store, folder, sealer } = setup();
    expect(() => store.save("arbitrary-cli", fake)).toThrow();
    sealer.isEncryptionAvailable.mockReturnValue(false);
    expect(() => store.save("codex-api", fake)).toThrow();
    expect(sealer.encryptString).not.toHaveBeenCalled();
    writeFileSync(join(folder, PAID_AGENT_FILE), "incomplete");
    expect(store.choice()).toBe("claude-code");
    expect(store.credential()).toBeNull();
  });
  it("hands one login to the host runner without loading the Core key environment", async () => {
    const { store, folder } = setup();
    store.save("codex-api", fake);
    keepProviderAdmission(folder, store.roomLogin()!.version!, fake);
    const sessionEnv = vi.fn(() => {
      throw new Error("Unexpected key read.");
    });
    const log = vi.fn();
    const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()),
      folder,
      sessionEnv,
      log,
      roomAgent: store.roomLogin,
    });
    try {
      for (const own of [false, true]) {
        expect(await readJobKeys(join(folder, "seller"), undefined, own)).toEqual({
          env: {},
          model: null,
          missing: null,
          roomAgent: { id: "codex-api", version: store.roomLogin()!.version, token: fake },
        });
      }
      expect(sessionEnv).not.toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain(fake);
    } finally {
      await door.close();
    }
  });
});

it("recovers interrupted credential writes and clears them on Core selection", () => {
  const { store, folder, sealer } = setup();
  store.save("codex-api", fake);
  const abandoned = join(folder, PAID_AGENT_FILE + ".5e2529f1-2a59-4b60-98a7-086b5240ad69");
  const other = join(folder, PAID_AGENT_FILE + ".notes");
  writeFileSync(other, "keep");
  writeFileSync(abandoned, "test ciphertext");
  const recovered = paidAgentStore(folder, sealer);
  expect(existsSync(abandoned)).toBe(false);
  expect(recovered.credential()).toBe(fake);
  writeFileSync(abandoned, "test ciphertext");
  recovered.save("core", undefined);
  expect(existsSync(abandoned)).toBe(false);
  expect(existsSync(other)).toBe(true);
});

it("rejects a refused credential at the next preclaim, including after restart", async () => {
  const { store, folder, sealer } = setup();
  store.save("codex-api", fake);
  keepProviderAdmission(folder, store.roomLogin()!.version!, fake);
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()), folder, sessionEnv: () => ({}), log: () => {}, roomAgent: () => store.roomLogin() });
  try {
    const read = async () => (await readJobKeys(join(folder, "readiness")))?.roomAgent;
    const login = (await read())!;
    const { createProviderProxy, MODEL, PLACEHOLDER } = await import("./jobRoom/connected/provider.js");
    const proxy = createProviderProxy(fake, 10, new AbortController().signal, async () => new Response(null, { status: 401 }),
      { onLoginRefused: () => markPaidAgentRefused(folder, login.version!) });
    await proxy.request({ method: "POST", host: "127.0.0.1:18321", path: "/v1/messages",
      authorization: "Bearer " + PLACEHOLDER, body: { model: MODEL, max_tokens: 1, messages: [{ role: "user", content: "Hello." }] } });
    expect((await read())?.token).toBeNull();
    expect(paidAgentStore(folder, sealer).credential()).toBeNull();
    store.save("codex-api", "fake-replacement-room-login");
    sealer.decryptString.mockReturnValue("fake-replacement-room-login");
    keepProviderAdmission(folder, store.roomLogin()!.version!, "fake-replacement-room-login");
    markPaidAgentRefused(folder, login.version!);
    expect((await read())?.token).toBe("fake-replacement-room-login");
  } finally { await door.close(); }
});


it("keeps an identical refused credential disabled after re-entry", () => {
  const { store, folder } = setup();
  store.save("codex-api", fake);
  const first = store.roomLogin()!;
  markPaidAgentRefused(folder, first.version!);
  store.save("codex-api", fake);
  expect(store.roomLogin()).toMatchObject({ version: first.version, token: null });
});

it("stops a counting proxy before confirming Core selection", async () => {
  const { store, folder } = setup();
  store.save("codex-api", fake);
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()), folder, roomAgent: store.roomLogin, lease: store.lease, sessionEnv: () => ({})});
  try {
    const { leasePaidLogin } = await import("./jobRoom/jobKeysClient.js");
    const version = store.roomLogin()!.version!;
    const lease = await leasePaidLogin(folder, version);
    try {
      const { createProviderProxy, MODEL, PLACEHOLDER } = await import("./jobRoom/connected/provider.js");
      let counting!: () => void;
      const active = new Promise<void>(resolve => { counting = resolve; });
      const send = vi.fn<typeof fetch>(async (_url, init) => {
        counting();
        await new Promise<void>(resolve => init!.signal!.addEventListener("abort", () => resolve(), {once:true}));
        return Response.json({input_tokens: 1});
      });
      const p = createProviderProxy(fake, 10, lease.signal, send);
      const reply = p.request({ method:"POST", host:"127.0.0.1:18321", path:"/v1/messages", authorization:"Bearer "+PLACEHOLDER,
        body:{model:MODEL, max_tokens:1, messages:[{role:"user",content:"Hello."}] }});
      await active;
      await store.save("core", undefined);
      expect(lease.signal.aborted).toBe(true);
      expect((await reply).status).toBe(502);
      expect(send).toHaveBeenCalledTimes(1);
    } finally { lease.close(); }
  } finally { await door.close(); }
});

it("cannot authenticate a slot without a saved version or fingerprint", () => {
  const { folder, sealer, store } = setup();
  writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify({ agent:"codex-api",sealed:"dGVzdA==" }));
  expect(store.credential()).toBeNull();
  expect(sealer.decryptString).not.toHaveBeenCalled();
  store.save("core",undefined);
  expect(existsSync(join(folder,PAID_AGENT_FILE))).toBe(false);
});

it("keeps Codex on its own sealed slot and hands just the selected key to its lease", async () => {
  const {folder, store} = setup();
  store.save("codex-api", fake);
  keepProviderAdmission(folder, store.roomLogin()!.version!, fake);
  expect(store.choice()).toBe("codex-api");
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()), folder, roomAgent:store.roomLogin, sessionEnv:() => { throw new Error(); }});
  try {
    const result = await readJobKeys(join(folder,"seller"));
    expect(result?.roomAgent).toMatchObject({id:"codex-api", token:fake});
    expect(readFileSync(join(folder,PAID_AGENT_FILE),"utf8")).not.toContain(fake);
    markPaidAgentRefused(folder,result!.roomAgent!.version!,fake);
    store.save("core",undefined);
    store.save("codex-api",fake);
    expect(store.credential()).toBeNull();
  } finally { await door.close(); }
});

// A stand-in official login: the private home's current credential and its renewal.
function standInLogin(first: {access:string; expires:number; subject:string}, next?: () => {access:string; expires:number; subject:string}) {
  let cred: typeof first | null = first;
  const renew = vi.fn(async () => { if (!next) throw new LoginRefused("gone"); cred = next(); return cred; });
  const login = {id:"codex" as const, current: async () => cred, renew};
  const claude = {id:"claude" as const, current: async () => cred, renew, verifyIdentity: async () => {}};
  return {login, claude, renew, set:(c: typeof first | null) => { cred = c; }};
}
const plainSealer = {isEncryptionAvailable:()=>true,encryptString:(s:string)=>Buffer.from(s).reverse(),
  decryptString:(b:Buffer)=>Buffer.from(b).reverse().toString()};

it("renews one login once through the official binary and keeps tokens out of the key door and the slot", async () => {
  const {folder} = setup();
  const first = {subject:"fake-user", access:"fake-plan-host-access", expires:Date.now()+1000};
  const stand = standInLogin(first, () => ({subject:"fake-user", access:"fake-next-host-access", expires:Date.now()+3600000}));
  const store = paidAgentStore(folder,plainSealer,{codex:stand.login});
  await store.savePlan(first);
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()), folder, roomAgent:store.freshLogin, sessionEnv:()=>({})});
  try {
    const results = await Promise.all([readJobKeys(join(folder,"seller")),readJobKeys(join(folder,"seller"))]);
    expect(stand.renew).toHaveBeenCalledOnce();
    expect(store.roomLogin()?.token).toBe("fake-next-host-access");
    expect(results[0]?.roomAgent).toMatchObject({id:"codex-plan",token:null});
    expect(results[1]).toEqual(results[0]);
    expect(readFileSync(join(folder,PAID_AGENT_FILE),"utf8")).not.toMatch(/fake-plan|fake-next|refresh/);
    expect(JSON.stringify(plainSealer.decryptString(Buffer.from(JSON.parse(readFileSync(join(folder,PAID_AGENT_FILE),"utf8")).sealed,"base64")))).not.toMatch(/fake-plan|fake-next/);
    expect(paidAgentStore(folder,plainSealer,{}).credential()).toBeNull();
    expect(paidAgentStore(folder,plainSealer,{codex:stand.login}).planSession()?.subject).toBe("fake-user");
    const different = {...first, subject:"different-test-account", access:"different-test-access"};
    expect(() => store.savePlan(different)).toThrow("different Codex account");
    markPaidAgentRefused(folder, store.roomLogin()!.version!, "fake-next-host-access", undefined, "codex-plan");
    expect(() => store.savePlan(different)).toThrow("different Codex account");
    await store.save("core",undefined);
    expect(store.planSession()).toBeNull();
    await store.savePlan(different);
    expect(store.planSession()?.subject).toBe(different.subject);
  } finally {await door.close();}
});

it("a refused or vanished login stays refused and a different renewed account is refused", async () => {
  const {folder} = setup();
  const first = {subject:"seller", access:"fake-first-access-token", expires:Date.now()+1000};
  const gone = standInLogin(first);
  const store = paidAgentStore(folder,plainSealer,{codex:gone.login});
  await store.savePlan(first);
  await expect(store.freshLogin()).rejects.toThrow("could not renew");
  expect(store.planSession()).toBeNull();
  const other = standInLogin(first, () => ({subject:"someone-else", access:"fake-other-access-token", expires:Date.now()+3600000}));
  const second = paidAgentStore(mkdtempSync(join(tmpdir(),"agent-setting-")),plainSealer,{codex:other.login});
  await second.savePlan(first);
  await expect(second.freshLogin()).rejects.toThrow("could not renew");
  expect(second.planSession()).toBeNull();
});

it("a late renewal cannot replace a new choice", async () => {
  const {folder} = setup();
  const first = {subject:"fake-user", access:"fake-plan-host-access", expires:Date.now()+500};
  let finish!: () => void;
  const stand = standInLogin(first);
  stand.login.renew.mockImplementation(async () => { await new Promise<void>(yes=>{finish = yes;}); return {...first, access:"fake-late-access-token", expires:Date.now()+3600000}; });
  const store = paidAgentStore(folder,plainSealer,{codex:stand.login});
  await store.savePlan(first);
  const waiting = store.freshLogin().catch(() => null);
  await store.save("codex-api","another-fake-api-key");
  finish();
  await waiting;
  expect(store.roomLogin()).toMatchObject({id:"codex-api",token:"another-fake-api-key"});
});

it("renews only for the requested lifetime and keeps the seller generation across token rotation", async () => {
  const { folder } = setup();
  const first = {subject:"seller",access:"fake-first-access-token",expires:Date.now()+15*60_000};
  const stand = standInLogin(first, () => ({subject:"seller",access:"fake-new-access-token",expires:Date.now()+15*60_000}));
  const store = paidAgentStore(folder,plainSealer,{codex:stand.login});
  await store.savePlan(first);
  const epoch = readFileSync(join(folder,PAID_AGENT_FILE+".epoch"),"utf8");
  await store.freshLogin(13*60_000);
  expect(stand.renew).not.toHaveBeenCalled();
  stand.set({...first,expires:Date.now()+5_000});
  const expiring = store.roomLogin()!.version;
  const next = await store.freshLogin(60_000);
  expect(next).toMatchObject({token:"fake-new-access-token",version:expiring});
  expect(stand.renew).toHaveBeenCalledOnce();
  expect(readFileSync(join(folder,PAID_AGENT_FILE+".epoch"),"utf8")).toBe(epoch);
});
it("requires a Core reset when an existing ChatGPT subject cannot be verified", async () => {
  const {folder}=setup();
  const first={subject:"one",access:"fake-first-access-token",expires:Date.now()+3600_000};
  const store=paidAgentStore(folder,plainSealer,{codex:standInLogin(first).login});
  await store.savePlan(first);
  const file=join(folder,PAID_AGENT_FILE), slot=JSON.parse(readFileSync(file,"utf8"));
  writeFileSync(file,JSON.stringify({...slot,sealed:"broken"}));
  expect(()=>store.savePlan({...first,subject:"two"})).toThrow(/Core/);
  await store.save("core",undefined);
  await store.savePlan({...first,subject:"two"});
  expect(store.planSession()?.subject).toBe("two");
});

// The seller's own CLI files, as a hash of every file under a fake store.
function digest(dir: string): string {
  const h = createHash("sha256");
  const walk = (d: string) => { for (const n of readdirSync(d).sort()) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else h.update(p).update(readFileSync(p)); } };
  walk(dir);
  return h.digest("hex");
}
it("going back to Core or picking another agent never touches the seller's own CLI files", async () => {
  const {folder} = setup();
  const mine = mkdtempSync(join(tmpdir(), "fake-cli-store-")); folders.push(mine);
  mkdirSync(join(mine, ".claude")); writeFileSync(join(mine, ".claude", ".credentials.json"), '{"claudeAiOauth":{"accessToken":"fake-access-0123456789","refreshToken":"fake-refresh","expiresAt":1}}');
  mkdirSync(join(mine, ".codex")); writeFileSync(join(mine, ".codex", "auth.json"), '{"tokens":{"refresh_token":"fake"}}'); writeFileSync(join(mine, ".codex", "config.toml"), 'model = "x"\n');
  const before = digest(mine);
  const first = {subject:claudeAccountId,access:"fake-first-access-token",expires:Date.now()+3600_000};
  const stand = standInLogin(first);
  const store = paidAgentStore(folder,plainSealer,{codex:stand.login, claude:stand.claude});
  await store.saveHost("claude-code", first);
  expect(store.choice()).toBe("claude-code");
  await store.savePlan(first);
  await store.save("codex-api","another-fake-room-login");
  await store.saveHost("claude-code", first);
  await store.save("core",undefined);
  expect(store.choice()).toBe("core");
  expect(digest(mine)).toBe(before);
});
it("drops a private login home and a pasted setup token from an earlier test build at start, silently", () => {
  const {folder} = setup();
  mkdirSync(join(folder, ".host-logins", "codex"), {recursive:true});
  writeFileSync(join(folder, ".host-logins", "codex", "auth.json"), "{}");
  // The earlier test build sealed the pasted token itself, not a login marker.
  writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify({agent:"claude-code",version:"c".repeat(64),sealed:"b2xk",tag:"d".repeat(64)}));
  const store = paidAgentStore(folder, plainSealer, {claude: standInLogin({subject:"s",access:"fake-first-access-token",expires:Date.now()+3600_000}).claude});
  expect(existsSync(join(folder, ".host-logins"))).toBe(false);
  expect(existsSync(join(folder, PAID_AGENT_FILE))).toBe(false);
  expect(store.choice()).toBe("core");
});
it.each(["claude-code", "codex-plan"] as const)("keeps a choice of %s whose marker does not open at a start", async agent => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-claude-access-token", expires:Date.now()+3600_000};
  const {login, claude} = standInLogin(first);
  await paidAgentStore(folder, plainSealer, {claude, codex:login}).saveHost(agent, first);
  const file = join(folder, PAID_AGENT_FILE), kept = readFileSync(file, "utf8");
  // A run with another key: most values do not open at all, a few open to noise.
  for (const decryptString of [() => { throw new Error("Error while decrypting the ciphertext"); }, () => "\ufffd\u0004x\ufffd"]) {
    const other = paidAgentStore(folder, {...plainSealer, decryptString}, {claude, codex:login});
    expect(other.choice()).toBe(agent);
    expect(other.hostSession(agent)).toBeNull();
    expect(readFileSync(file, "utf8")).toBe(kept);
  }
  expect(paidAgentStore(folder, plainSealer, {claude, codex:login}).hostSession(agent)?.subject).toBe(claudeAccountId);
});
it("knows whether what the choice holds opens, and drops an earlier reason once it is sealed again", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-claude-access-token", expires:Date.now()+3600_000};
  const {claude} = standInLogin(first);
  const file = join(folder, PAID_AGENT_FILE);
  const opened = vi.fn();
  /** The next start, with the key the value was sealed with or with another one. */
  const start = (key: "same" | "other" | "none") => paidAgentStore(folder, {...plainSealer, isEncryptionAvailable:() => key !== "none",
    decryptString:(b:Buffer) => { opened(); if (key === "other") throw new Error("another key"); return plainSealer.decryptString(b); }}, {claude}, {grok:() => "fake-own-grok-key-0001"});
  expect(start("same").locked()).toBe(false);
  await start("same").saveHost("claude-code", first);
  const locked = start("other");
  opened.mockClear();
  expect([locked.locked(), locked.locked()]).toEqual([true, true]);
  // The earning view polls it: one opening for one saved text.
  expect(opened).toHaveBeenCalledOnce();
  expect(start("same").locked()).toBe(false);
  // Storage that cannot be used at all says nothing about this value.
  expect(start("none").locked()).toBe(false);
  expect(await locked.doorLogin()).toMatchObject({token:null});
  expect(locked.loginProblem()).not.toBeNull();
  // The person's press seals the same choice again, under the key of this start.
  writeFileSync(file, JSON.stringify({...JSON.parse(readFileSync(file, "utf8")), sealed:Buffer.from("sealed again").toString("base64")}));
  expect(locked.loginProblem()).toBeNull();
  // A key of the agent's own is read again from the agent when a job asks.
  await start("same").saveOwn("grok", "fake-own-grok-key-0001");
  expect(start("other").locked()).toBe(false);
  // A choice from before there were tags opens by its shape alone.
  writeFileSync(file, JSON.stringify({agent:"codex-api", version:"c".repeat(64), sealed:plainSealer.encryptString("fake-room-login-0001").toString("base64")}));
  expect(start("same").locked()).toBe(false);
});
it("looks for a pasted setup token only once the sealer may be used", async () => {
  const {folder} = setup();
  writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify({agent:"claude-code",version:"c".repeat(64),sealed:"b2xk",tag:"d".repeat(64)}));
  const sealer = {...plainSealer, isEncryptionAvailable:vi.fn(() => true)};
  let ready!: () => void;
  const store = paidAgentStore(folder, sealer, {}, {}, {ready:new Promise<void>(resolve => { ready = resolve; })});
  await new Promise(resolve => setImmediate(resolve));
  expect(sealer.isEncryptionAvailable).not.toHaveBeenCalled();
  expect(store.choice()).toBe("claude-code");
  ready();
  await new Promise(resolve => setImmediate(resolve));
  expect(store.choice()).toBe("core");
});
it.each(["claude-code", undefined])("requires a fresh selection for a Claude slot with subject %s", async subject => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-claude-access-token", expires:Date.now()+3600_000};
  const {claude} = standInLogin(first);
  const marker = JSON.stringify({kind:"host-login", harness:"claude", subject});
  const sealed = plainSealer.encryptString(marker).toString("base64");
  writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify({agent:"claude-code", sealed, version:"a".repeat(64), tag:"b".repeat(64)}));
  const store = paidAgentStore(folder, plainSealer, {claude});
  expect(store.choice()).toBe("claude-code");
  expect(store.refusedHost("claude-code")).toBe(true);
  expect(store.refusedLine("claude-code")).toMatch(/Select Core, then choose Claude Code again/);
  expect(await store.doorLogin()).toMatchObject({token:null, reason:{code:"refused"}});
  expect(() => store.saveHost("claude-code", first)).toThrow(/Select Core/);
  await store.save("core", undefined);
  expect(() => store.saveHost("claude-code", {...first, subject:"claude-code"})).toThrow(/identify the account/);
  await store.saveHost("claude-code", first);
  expect((await store.doorLogin())?.token).toBe(first.access);
});

it("lets a two-hour job go on when Claude Code renews its login beside it and another check takes the new one", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-login-of-the-job", expires:Date.now() + LONGEST_JOB_MS + AROUND_JOB_MS + 60_000};
  const stand = standInLogin(first), store = paidAgentStore(folder, plainSealer, {claude:stand.claude});
  await store.saveHost("claude-code", first);
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch("claude-code"), folder, roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}) });
  try {
    // The check before the claim asks for more than the job's two hours, then the job starts.
    expect((await readJobKeys(join(folder, "readiness"), undefined, false, LONGEST_JOB_MS + AROUND_JOB_MS, true))?.roomAgent).toMatchObject({ready:true});
    keepProviderAdmission(folder, store.roomLogin()!.version!, first.access);
    const {version, token} = (await readJobKeys(join(folder, "agent_1"), undefined, false, LONGEST_JOB_MS))!.roomAgent!;
    expect(token).toBe(first.access);
    bindPaidClaim(folder, token!, join(folder, "0"));
    const lease = await leasePaidLogin(folder, version!), current = () => lease.current() && paidLoginCurrent(folder, version!, undefined, token!);
    expect(current()).toBe(true);
    const next = {...first, access:"fake-login-that-claude-code-wrote", expires:Date.now() + 8 * 3_600_000};
    stand.set(next);
    expect((await readJobKeys(join(folder, "readiness"), undefined, false, LONGEST_JOB_MS + AROUND_JOB_MS, true))?.roomAgent).toMatchObject({ready:true, version});
    expect(store.roomLogin()).toMatchObject({version, token:next.access});
    expect(current()).toBe(true);
    // The provider ends the job's login after all: only that one is refused, and the job stops.
    markPaidAgentRefused(folder, version!, token!, join(folder, "0"));
    expect(current()).toBe(false);
    expect(store.roomLogin()).toMatchObject({version, token:next.access});
    lease.close();
  } finally { await door.close(); }
});

describe("Claude credential rotation before paid work", () => {
  async function selectedClaude() {
    const {folder} = setup();
    const first = {subject:claudeAccountId, access:"fake-initial-credential", expires:Date.now()+3_600_000};
    const stand = standInLogin(first);
    const verifyIdentity = vi.fn(async (_cred: HostLoginCredential, _signal: AbortSignal) => {});
    const claude = {...stand.claude, verifyIdentity};
    const store = paidAgentStore(folder, plainSealer, {claude});
    const settings = paidLoginSelection(store, {claude}, () => true, () => store.choice());
    await settings.use("claude-code", await settings.check("claude-code"));
    expect(verifyIdentity).toHaveBeenCalledTimes(2);
    verifyIdentity.mockClear();
    const rotated = {...first, access:"fake-rotated-credential"};
    stand.set(rotated);
    return {folder, first, rotated, store, verifyIdentity};
  }

  it("checks a tag saved by 0.1.25 against the saved Claude account before first use", async () => {
    const {folder} = setup();
    const rotated = {subject:claudeAccountId, access:"fake-rotated-credential", expires:Date.now()+3_600_000};
    // 0.1.25 rewrote the tag on rotation and retained the selected account and version.
    const marker = {kind:"host-login", harness:"claude", subject:claudeAccountId};
    const slot = {agent:"claude-code", sealed:plainSealer.encryptString(JSON.stringify(marker)).toString("base64"),
      version:"a".repeat(64), tag:tokenTag(folder, rotated.access)};
    writeFileSync(join(folder, PAID_AGENT_FILE), JSON.stringify(slot));
    const verifyIdentity = vi.fn(async (_cred: HostLoginCredential, _signal: AbortSignal) => {});
    const claude = {...standInLogin(rotated).claude, verifyIdentity};
    const open = () => paidAgentStore(folder, plainSealer, {claude});
    verifyIdentity.mockRejectedValueOnce(new RenewalNotRun("Profile unavailable."));
    expect(await open().doorLogin()).toMatchObject({token:null, reason:{code:"wait"}});
    expect(await open().freshLogin()).toMatchObject({token:rotated.access, version:slot.version});
    expect(await open().freshLogin()).toMatchObject({token:rotated.access});
    expect(verifyIdentity).toHaveBeenCalledTimes(2);
    expect(verifyIdentity).toHaveBeenLastCalledWith(rotated, expect.any(AbortSignal));
  });

  it("verifies the rotated credential before it can pass job admission", async () => {
    const {folder, rotated, store, verifyIdentity} = await selectedClaude();
    const login = await store.freshLogin();
    expect(login?.token).toBe(rotated.access);
    const reply = async () => Response.json({input_tokens:2});
    const result = await verifyRoomProvider(folder, "claude-code", login!.version!, login!.token!,
      new AbortController().signal, store.freshLogin, reply);
    expect(result).toBeNull();
    expect(verifyIdentity).toHaveBeenCalledExactlyOnceWith(rotated, expect.any(AbortSignal));
  });

  it("refuses a credential for another provider account even while the local UUID is unchanged", async () => {
    const {folder, rotated, store, verifyIdentity} = await selectedClaude();
    verifyIdentity.mockRejectedValueOnce(new LoginRefused("The Claude account does not match the saved login.", false));
    const previous = readFileSync(join(folder, PAID_AGENT_FILE), "utf8");
    expect(await store.doorLogin()).toMatchObject({token:null, reason:{code:"refused"}});
    expect(verifyIdentity).toHaveBeenCalledWith(rotated, expect.any(AbortSignal));
    expect(readFileSync(join(folder, PAID_AGENT_FILE), "utf8")).toBe(previous);
    expect(store.roomLogin()?.token).toBeNull();
  });

  it("retries a failed account check without trusting the rotated tag", async () => {
    const {first, rotated, store, verifyIdentity} = await selectedClaude();
    verifyIdentity.mockRejectedValueOnce(new RenewalNotRun("Profile unavailable."));
    expect(await store.doorLogin()).toMatchObject({token:null, reason:{code:"wait"}});
    expect(store.roomLogin()?.token).toBe(first.access);
    expect((await store.freshLogin())?.token).toBe(rotated.access);
    expect(verifyIdentity).toHaveBeenCalledTimes(2);
  });

  it("discards a profile reply if another agent was selected during the check", async () => {
    const {store, verifyIdentity} = await selectedClaude();
    verifyIdentity.mockImplementationOnce(async () => { await store.save("codex-api", fake); });
    expect(await store.doorLogin()).toMatchObject({id:"claude-code", token:null});
    expect(store.roomLogin()).toMatchObject({id:"codex-api", token:fake});
  });
});

it("a Claude Code login keeps only its marker in the slot and renews once on the host", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-claude-first-access", expires:Date.now()+1000};
  const stand = standInLogin(first, () => ({subject:claudeAccountId, access:"fake-claude-next-access", expires:Date.now()+3600_000}));
  const store = paidAgentStore(folder,plainSealer,{claude:stand.claude});
  await store.saveHost("claude-code", first);
  const door = await serveJobKeys({ readLaunch: async () => roomLaunch(store.choice()), folder, roomAgent:store.freshLogin, sessionEnv:()=>({})});
  try {
    const results = await Promise.all([readJobKeys(join(folder,"seller")),readJobKeys(join(folder,"seller"))]);
    expect(stand.renew).toHaveBeenCalledOnce();
    expect(store.roomLogin()?.token).toBe("fake-claude-next-access");
    // A renewal during job start needs a new admission before it can be handed over.
    for (const result of results) expect(result?.roomAgent).toMatchObject({ id: "claude-code", token: null });
    expect(readFileSync(join(folder,PAID_AGENT_FILE),"utf8")).not.toMatch(/fake-claude|refresh/);
    expect(store.hostSession("claude-code")?.subject).toBe(claudeAccountId);
    expect(() => store.save("claude-code", "pasted-setup-token-0123456789")).toThrow();
  } finally { await door.close(); }
  // A different renewed account is refused and stays refused.
  const other = standInLogin(first, () => ({subject:"0c5d7534-642e-4095-a4cb-bf311fc2611d", access:"fake-other-access-token", expires:Date.now()+3600_000}));
  const second = paidAgentStore(mkdtempSync(join(tmpdir(),"agent-setting-")),plainSealer,{claude:other.claude});
  await second.saveHost("claude-code", first);
  await expect(second.freshLogin()).rejects.toThrow(/Claude Code could not renew/);
  expect(second.hostSession("claude-code")).toBeNull();
});
it("recovers a refusal written only to the claim before the global copy",()=>{
  const {folder,store,sealer}=setup();
  store.save("codex-api",fake);
  const round=join(folder,"0");
  writeFileSync(round,"1");
  bindPaidClaim(folder,fake,round);
  const index=readdirSync(folder).find(name=>name.startsWith(".paid-agent-claim."))!;
  const tag=index.split(".")[2]!;
  writeFileSync(round+".refused",tag);
  expect(paidAgentStore(folder,sealer).credential()).toBeNull();
  store.save("core", undefined);
  store.save("codex-api", fake);
  expect(store.credential()).toBeNull();
});

it("revokes an unreadable refused slot without unlocking the keystore", () => {
  const {folder,store,sealer}=setup(), version="a".repeat(64);
  writeFileSync(join(folder,PAID_AGENT_FILE),JSON.stringify({agent:"codex-api",version,sealed:"dGVzdA=="}));
  writeFileSync(join(folder,".paid-agent-refused."+version),"");
  sealer.isEncryptionAvailable.mockReturnValue(false);
  sealer.decryptString.mockImplementation(()=>{throw new Error("locked");});
  store.save("core",undefined);
  expect(sealer.decryptString).not.toHaveBeenCalled();
  expect(existsSync(join(folder,PAID_AGENT_FILE))).toBe(false);
  expect(store.choice()).toBe("core");
});

it("keeps a released Core profile and its provider store when the room setting opens",()=>{
  const {folder,store,sealer}=setup();
  const file=join(folder,"provider-keys.json"), fixture=JSON.stringify({anthropic:"cHJhY3RpY2U="});
  writeFileSync(file,fixture);
  expect(store.choice()).toBe("core");
  store.save("core",undefined);
  expect(readFileSync(file,"utf8")).toBe(fixture);
  expect(sealer.decryptString).not.toHaveBeenCalled();
});

it("renews an Antigravity business grant only through the official login and keeps the seller generation", async () => {
  const {folder} = setup();
  const grant = (access:string, expires:number) => "vertex." + Buffer.from(JSON.stringify({project:"test-project", access, expires, subject:"seller"})).toString("base64url");
  const next = {subject:"seller", access:"fake-renewed-business-access", expires:Date.now()+3600_000};
  const renew = vi.fn(async () => next);
  const agy = {id:"agy" as const, current: async () => null, renew};
  const store = paidAgentStore(folder,plainSealer,{agy});
  await store.save("antigravity-business", grant("fake-first-business-access", Date.now()+5_000));
  const version = store.roomLogin()!.version, epoch = readFileSync(join(folder,PAID_AGENT_FILE+".epoch"),"utf8");
  expect(store.roomLogin()?.token).toBeTruthy();
  const fresh = await store.freshLogin(60_000);
  expect(renew).toHaveBeenCalledOnce();
  expect(fresh).toMatchObject({id:"antigravity-business", version});
  expect(JSON.parse(Buffer.from(String(fresh!.token).slice(7),"base64url").toString())).toMatchObject({project:"test-project", access:next.access, subject:"seller"});
  expect(readFileSync(join(folder,PAID_AGENT_FILE+".epoch"),"utf8")).toBe(epoch);
  // A refused renewal keeps the login refused.
  renew.mockRejectedValue(new LoginRefused("gone"));
  const second = paidAgentStore(mkdtempSync(join(tmpdir(),"agent-setting-")),plainSealer,{agy});
  await second.save("antigravity-business", grant("fake-expiring-business-access", Date.now()+5_000));
  await expect(second.freshLogin(60_000)).rejects.toThrow("could not renew");
  expect(second.roomLogin()?.token ?? null).toBeNull();
});

it("waits for Google's next login while Antigravity hands back one that ends before the job can", async () => {
  const {folder} = setup();
  const access = "fake-first-business-access", ends = Date.now() + 10 * 60_000;
  const agy = {id:"agy" as const, current: async () => null, renew: vi.fn(async () => ({subject:"seller", access, expires:ends}))};
  const store = paidAgentStore(folder,plainSealer,{agy});
  await store.save("antigravity-business", "vertex." + Buffer.from(JSON.stringify({project:"test-project", access, expires:ends, subject:"seller"})).toString("base64url"));
  const version = store.roomLogin()!.version;
  expect(await store.doorLogin(16 * 60_000, true)).toEqual({id:"antigravity-business", version, token:null, reason:{code:"wait", agent:"antigravity-business", at:ends}});
  expect(store.loginProblem()).toMatch(/^Paid jobs wait for Antigravity to renew its login at about \d+:\d\d [AP]M\.$/);
  // Nothing is wrong with it. A job that ends sooner has it, and the next one needs no new choice.
  expect((await store.doorLogin(5 * 60_000))?.token).toBeTruthy();
  agy.renew.mockResolvedValue({subject:"seller", access:"fake-next-business-access", expires:Date.now()+3600_000});
  expect(await store.doorLogin(16 * 60_000, true)).toMatchObject({version, ready:true});
  expect(store.loginProblem()).toBeNull();
});

it("signing in again with the same ChatGPT account clears an earlier refusal", async () => {
  const {folder} = setup();
  const first = {subject:"seller",access:"fake-first-access-token",expires:Date.now()+3600_000};
  const store = paidAgentStore(folder,plainSealer,{codex:standInLogin(first).login});
  await store.savePlan(first);
  const refused = store.roomLogin()!.version!;
  markPaidAgentRefused(folder, refused, first.access, undefined, "codex-plan");
  expect(store.planSession()).toBeNull();
  await store.savePlan({...first, access:"fake-second-access-token"});
  expect(store.planSession()).not.toBeNull();
  expect(store.roomLogin()!.version).not.toBe(refused);
});

// A real Codex login against the stand-in program, whose renewal writes auth.json after a delay.
describe.each(["core","another agent"])("going to %s while Codex renews in the seller's own home", change => {
  it("stops using the login and leaves the seller's home as the program left it", async () => {
    const {folder} = setup();
    const seller = mkdtempSync(join(tmpdir(), "fake-codex-home-")); folders.push(seller);
    const standin = join(__dirname, "../../../tests/fixtures/codex-room/standin-codex.mjs");
    writeFileSync(join(seller, "auth.json"), JSON.stringify({auth_mode:"chatgpt", tokens:{access_token:codexJwt(Date.now()/1000+5), refresh_token:"fake-refresh", account_id:"acct-standin"}}));
    writeFileSync(join(seller, "config.toml"), 'model = "mine"\n');
    const config = readFileSync(join(seller, "config.toml"), "utf8");
    const login = codexLogin({home: () => seller, binaries: async () => [standin], env:{STANDIN_TTL:"5", STANDIN_RENEW_DELAY_MS:"700"}});
    const store = paidAgentStore(folder,plainSealer,{codex:login});
    await store.savePlan((await login.current())!);
    const renewing = store.freshLogin().catch(() => null);
    await new Promise(yes => setTimeout(yes, 250));
    await (change === "core" ? store.save("core", undefined) : store.save("codex-api", "another-fake-room-login"));
    await renewing;
    await new Promise(yes => setTimeout(yes, 900));
    expect(readFileSync(join(seller, "config.toml"), "utf8")).toBe(config);
    expect(existsSync(join(seller, "auth.json"))).toBe(true);
    expect(store.hostSession("codex-plan")).toBeNull();
  });
});
function codexJwt(exp: number) {
  const b = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return b({alg:"none"}) + "." + b({exp:Math.floor(exp), "https://api.openai.com/auth":{chatgpt_account_id:"acct-standin"}}) + ".sig";
}

it("an agent's own key is read when the job starts: a changed key is a new generation, a removed key ends the login", async () => {
  const {folder} = setup();
  let own: string | null = "xai-own-key-0123456789abcdef";
  const sealed = new Map<string,string>();
  const sealer = {isEncryptionAvailable:()=>true, encryptString:(v:string)=>{ const b=Buffer.from("s"+sealed.size); sealed.set(b.toString(),v); return b; }, decryptString:(b:Buffer)=>sealed.get(b.toString())!};
  const store = paidAgentStore(folder, sealer, {}, {grok:() => own});
  await store.saveOwn("grok", own);
  const first = store.roomLogin()!.version;
  expect((await store.freshLogin())?.version).toBe(first);
  own = "xai-new-own-key-0123456789abcdef";
  const next = await store.freshLogin();
  expect(next?.version).not.toBe(first);
  expect(next?.token).toContain("xai-new-own-key");
  own = null;
  await expect(store.freshLogin()).rejects.toThrow("Grok Build has no key on this computer.");
});

it("renews one agent's login once, whether a job, a version change or Settings asks", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-first-access-token", expires:Date.now()+1000};
  let release!: () => void;
  const gate = new Promise<void>(yes => { release = yes; });
  const stand = standInLogin(first, () => ({subject:claudeAccountId, access:"fake-next-access-token", expires:Date.now()+3600_000}));
  stand.renew.mockImplementation(async () => { await gate; return {subject:claudeAccountId, access:"fake-next-access-token", expires:Date.now()+3600_000}; });
  const store = paidAgentStore(folder,plainSealer,{claude:stand.claude});
  await store.saveHost("claude-code", first);
  const job = store.freshLogin();
  const settings = store.renewHost("claude");
  const second = store.renewHost("claude");
  await new Promise(yes => setTimeout(yes, 20));
  release();
  const [, a, c] = await Promise.all([job, settings, second]);
  expect(stand.renew).toHaveBeenCalledOnce();
  expect(a.access).toBe("fake-next-access-token");
  expect(c.access).toBe("fake-next-access-token");
});
it("clears a Codex marker made from a login in a private home that was just deleted", async () => {
  const {folder} = setup();
  const first = {subject:"gone-account", access:"fake-first-access-token", expires:Date.now()+3600_000};
  const stand = standInLogin(first);
  await paidAgentStore(folder,plainSealer,{codex:stand.login}).savePlan(first);
  mkdirSync(join(folder, ".host-logins", "codex"), {recursive:true});
  const again = paidAgentStore(folder,plainSealer,{codex:stand.login});
  expect(again.choice()).toBe("core");
  // The seller's own Codex account can be saved without "different account" refusals.
  expect(() => again.savePlan({...first, subject:"seller-own-account"})).not.toThrow();
});
it("says a refused own login is refused until a new sign-in", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-first-access-token", expires:Date.now()+3600_000};
  const store = paidAgentStore(folder,plainSealer,{claude:standInLogin(first).claude});
  await store.saveHost("claude-code", first);
  expect(store.refusedHost("claude-code")).toBe(false);
  markPaidAgentRefused(folder, store.roomLogin()!.version!, first.access, undefined, "claude-code");
  expect(store.refusedHost("claude-code")).toBe(true);
  await store.saveHost("claude-code", first);
  expect(store.refusedHost("claude-code")).toBe(false);
});

it("a key the seller pasted keeps working when the agent has no key of its own, and a later paste ends the own-key link", async () => {
  const {folder} = setup();
  const sealed = new Map<string,string>();
  const sealer = {isEncryptionAvailable:()=>true, encryptString:(v:string)=>{ const b=Buffer.from("s"+sealed.size); sealed.set(b.toString(),v); return b; }, decryptString:(b:Buffer)=>sealed.get(b.toString())!};
  const store = paidAgentStore(folder, sealer, {}, {grok:() => null});
  await store.save("grok", "xai-pasted-key-0123456789abcdef");
  expect((await store.freshLogin())?.token).toContain("xai-pasted-key");
  let own: string | null = "xai-own-key-0123456789abcdef";
  const linked = paidAgentStore(folder, sealer, {}, {grok:() => own});
  await linked.saveOwn("grok", own);
  own = null;
  await expect(linked.freshLogin()).rejects.toThrow("has no key on this computer");
  await linked.save("grok", "xai-pasted-again-0123456789abcdef");
  expect((await linked.freshLogin())?.token).toContain("xai-pasted-again");
});

it("the own-key source lives in the slot's own file: no second file, a same key pasted later is a pasted slot", async () => {
  const {folder} = setup();
  const sealed = new Map<string,string>();
  const sealer = {isEncryptionAvailable:()=>true, encryptString:(v:string)=>{ const b=Buffer.from("s"+sealed.size); sealed.set(b.toString(),v); return b; }, decryptString:(b:Buffer)=>sealed.get(b.toString())!};
  const store = paidAgentStore(folder, sealer, {}, {grok:() => "xai-same-key-0123456789abcdef"});
  await store.saveOwn("grok", "xai-same-key-0123456789abcdef");
  expect(JSON.parse(readFileSync(join(folder, PAID_AGENT_FILE), "utf8")).source).toBe("own");
  expect(existsSync(join(folder, ".paid-agent-own-key"))).toBe(false);
  expect(store.isOwnKey("grok")).toBe(true);
  // The seller pastes the very same key by hand: the slot becomes a pasted one, so it no longer follows the agent's entry.
  await store.save("grok", "xai-same-key-0123456789abcdef");
  expect(store.isOwnKey("grok")).toBe(false);
  expect(JSON.parse(readFileSync(join(folder, PAID_AGENT_FILE), "utf8")).source).toBeUndefined();
  // A state restart reads the same answer from the same file.
  expect(paidAgentStore(folder, sealer, {}, {grok:() => null}).isOwnKey("grok")).toBe(false);
});

it("keeps the line of a refusal that signing in cannot help in the refusal file, so a restart shows it; a refusal that sign-in can help has none", async () => {
  const first = {subject:claudeAccountId, access:"fake-first-access-token", expires:Date.now()+1000};
  for (const [signIn, line] of [[false, "Claude Code keeps this login in a form Desktop cannot read yet."], [true, "Sign in to Claude Code again."]] as const) {
    const {folder} = setup();
    const stand = standInLogin(first);
    stand.renew.mockRejectedValue(new LoginRefused(line, signIn));
    const store = paidAgentStore(folder,plainSealer,{claude:stand.claude});
    await store.saveHost("claude-code", first);
    await expect(store.freshLogin()).rejects.toThrow("could not renew");
    expect(store.refusedHost("claude-code")).toBe(true);
    const restarted = paidAgentStore(folder,plainSealer,{claude:stand.claude});
    expect(restarted.refusedLine("claude-code")).toBe(signIn ? null : line);
  }
});
it("an Antigravity login that cannot be read for want of a keyring tool keeps its line too", async () => {
  const {folder} = setup();
  const grant = (access:string, expires:number) => "vertex." + Buffer.from(JSON.stringify({project:"test-project", access, expires, subject:"seller"})).toString("base64url");
  const line = "Install the libsecret-tools package so Desktop can read your Antigravity login.";
  const agy = {id:"agy" as const, current: async () => null, renew: vi.fn(async () => { throw new LoginRefused(line, false); })};
  const store = paidAgentStore(folder,plainSealer,{agy});
  await store.save("antigravity-business", grant("fake-expiring-business-access", Date.now()+5_000));
  await expect(store.freshLogin(60_000)).rejects.toThrow("could not renew");
  expect(paidAgentStore(folder,plainSealer,{agy}).refusedLine("antigravity-business")).toBe(line);
});

it("choosing an agent again after its own key was removed does not turn the cached own key into a pasted one", async () => {
  const {folder} = setup();
  const sealed = new Map<string,string>();
  const sealer = {isEncryptionAvailable:()=>true, encryptString:(v:string)=>{ const b=Buffer.from("s"+sealed.size); sealed.set(b.toString(),v); return b; }, decryptString:(b:Buffer)=>sealed.get(b.toString())!};
  const store = paidAgentStore(folder, sealer, {}, {grok:() => "xai-own-key-0123456789abcdef"});
  await store.saveOwn("grok", "xai-own-key-0123456789abcdef");
  // Another agent is chosen; Grok's own key stays in the cache that "choose again" would read.
  await store.save("opencode", "oc-pasted-key-0123456789abcdef");
  expect(store.hasSaved("grok")).toBe(false);
  // The seller removed the key from the agent; choosing Grok again without a token must not revive the old one.
  expect(() => store.save("grok", undefined)).toThrow();
  expect(store.choice()).toBe("opencode");
  // A pasted key is still cached and reusable.
  await store.save("grok", "xai-pasted-key-0123456789abcdef");
  await store.save("opencode", "oc-pasted-key-0123456789abcdef");
  expect(store.hasSaved("grok")).toBe(true);
});

it("the line for the chosen Antigravity business names the project of Desktop's own saved grant, not agy's item (R15-3)", async () => {
  const {folder} = setup();
  const grant = (project:string) => "vertex." + Buffer.from(JSON.stringify({project, access:"fake-business-access-token", expires:Date.now()+3600_000})).toString("base64url");
  const agy = {id:"agy" as const, current: async () => null, renew: vi.fn()};
  const store = paidAgentStore(folder,plainSealer,{agy});
  expect(store.savedBusinessProject()).toBeNull();
  await store.save("antigravity-business", grant("saved-project-123"));
  expect(store.savedBusinessProject()).toBe("saved-project-123");
  // Another agent chosen: no business project.
  await store.save("codex-api", "another-fake-room-login");
  expect(store.savedBusinessProject()).toBeNull();
});

it("the store helpers the earning state calls never read or renew a host login (L16-1)", async () => {
  const {folder} = setup();
  const first = {subject:claudeAccountId, access:"fake-first-access-token", expires:Date.now()+3600_000};
  const spy = (id: "claude" | "codex" | "agy") => ({id, current: vi.fn(async () => first), renew: vi.fn(async () => first)});
  const logins = {claude: spy("claude"), codex: spy("codex"), agy: spy("agy")};
  const store = paidAgentStore(folder, plainSealer, logins, {grok: () => "xai-own-key-0123456789abcdef"});
  const grant = "vertex." + Buffer.from(JSON.stringify({project:"test-project", access:"fake-business-access", expires:Date.now()+3600_000})).toString("base64url");
  for (const prepare of [
    () => store.saveHost("claude-code", first),
    () => store.savePlan(first),
    () => store.saveOwn("grok", "xai-own-key-0123456789abcdef"),
    () => store.save("antigravity-business", grant),
  ]) {
    await prepare();
    for (let i = 0; i < 5; i++) {
      store.choice(); store.hasSaved("grok"); store.hasSaved("opencode"); store.isOwnKey("grok");
      store.refusedHost("claude-code"); store.refusedHost("codex-plan"); store.refusedLine("claude-code"); store.refusedLine("antigravity-business");
      store.savedBusinessProject(); store.hostSession("claude-code"); store.hostSession("codex-plan"); store.credential(); store.roomLogin();
    }
  }
  for (const l of Object.values(logins)) { expect(l.current).not.toHaveBeenCalled(); expect(l.renew).not.toHaveBeenCalled(); }
});

describe("the saved Antigravity grant keeps its Google account (R17-3)", () => {
  const grant = (subject?: string) => "vertex." + Buffer.from(JSON.stringify({project:"test-project", access:"fake-first-business-access", expires:Date.now()+5_000, ...(subject && {subject})})).toString("base64url");
  it("a renewal that returns another account is refused and the grant stays refused, with the line saved", async () => {
    const {folder} = setup();
    const other = {subject:"someone-else", access:"fake-other-business-access", expires:Date.now()+3600_000};
    const agy = {id:"agy" as const, current: async () => null, renew: vi.fn(async () => other)};
    const store = paidAgentStore(folder,plainSealer,{agy});
    await store.save("antigravity-business", grant("seller"));
    await expect(store.freshLogin(60_000)).rejects.toThrow("could not renew");
    expect(store.roomLogin()?.token ?? null).toBeNull();
    expect(paidAgentStore(folder,plainSealer,{agy}).refusedLine("antigravity-business")).toMatch(/Google account changed/);
  });
  it("a grant saved without an account (an older slot) is refused at its first renewal, without reading the login, with a plain line", async () => {
    const {folder} = setup();
    const agy = {id:"agy" as const, current: async () => null, renew: vi.fn(async () => ({subject:"seller", access:"fake-renewed-business-access", expires:Date.now()+3600_000}))};
    const store = paidAgentStore(folder,plainSealer,{agy});
    await store.save("antigravity-business", grant());
    await expect(store.freshLogin(60_000)).rejects.toThrow("could not renew");
    expect(agy.renew).not.toHaveBeenCalled();
    expect(store.refusedLine("antigravity-business")).toBe("Choose Antigravity business again in Settings > Market.");
  });
  it("the same account renews and keeps the subject in the new grant", async () => {
    const {folder} = setup();
    const agy = {id:"agy" as const, current: async () => null, renew: vi.fn(async () => ({subject:"seller", access:"fake-renewed-business-access", expires:Date.now()+3600_000}))};
    const store = paidAgentStore(folder,plainSealer,{agy});
    await store.save("antigravity-business", grant("seller"));
    const fresh = await store.freshLogin(60_000);
    expect(JSON.parse(Buffer.from(String(fresh!.token).slice(7),"base64url").toString()).subject).toBe("seller");
  });
});
