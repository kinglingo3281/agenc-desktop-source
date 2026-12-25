import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { paidAgentStore, paidRoomScope } from "../../../src/main/market/paidAgent.js";
import { LoginRefused, type HostLogin, type HostLoginCredential } from "../../../src/main/market/hostLogin/types.js";
import { walletRoomLaunch } from "../../../src/main/market/roomLaunch.js";
import { admissionFetch } from "../codex-room/admission-provider.mjs";
import { verifyRoomProvider } from "../../../src/main/market/verifyRoomProvider.js";
import { checkRoomProvider, readJobKeys } from "../../../src/main/market/jobRoom/jobKeysClient.js";
import { serveJobKeys } from "../../../src/main/market/jobKeys.js";
import { readRoomCheckFailure } from "../../../src/main/market/jobFailure.js";
import { CODEX_PLAN_PAID_JOBS, CODEX_PLAN_UNAVAILABLE } from "../../../src/shared/paidAgent.js";

// A stand-in ChatGPT plan access token: only the account claim the room's check sends as chatgpt-account-id.
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const planAccess = (tail: string) =>
  b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-admission" } }) + "." + tail;

async function roomReport(assets: string, folder: string, source: string, work: string, secrets: string[], command?: string,
  stop?: "during-vm" | "during-probe") {
  const child = spawn(process.execPath, [resolve("vendor/agenc-job-room.mjs"), "self-test", assets, folder, ...(command ? [command] : []), "room-model-admission-v1", "admit", source, work],
    {timeout:100_000,env:{...process.env,AGENC_JOB_WALLET_PID:String(process.pid)},stdio:["ignore","pipe","pipe","pipe"]});
  let stdout = "", stderr = "";
  child.stdout!.on("data", chunk => { stdout += chunk; });
  child.stderr!.on("data", chunk => { stderr += chunk; });
  const done = new Promise<number | null>((resolve,reject) => { child.once("error",reject); child.once("close",resolve); });
  const check = stop && setInterval(async () => {
    const files = await readdir(folder);
    if (files.some(n => stop === "during-vm" ? n.startsWith("selftest-") : n === "probe-started")) child.stdio[3]?.destroy();
  },10);
  try {
    const code = await done;
    if (secrets.some(secret => (stdout + stderr).includes(secret))) throw new Error("The room printed its fake login.");
    try { return JSON.parse(stdout) as {ok:boolean;failure:string|null;checks:Array<{id:string;ok:boolean}>;minimumModelCents?:number}; }
    catch { throw new Error("Missing readiness report. Exit " + code); }
  } finally { if (check) clearInterval(check); }
}
function passed(report: Awaited<ReturnType<typeof roomReport>>) {
  expect(report.ok, JSON.stringify({failure:report.failure,checks:report.checks.filter(check => !check.ok)})).toBe(true);
}
it("checks a fixture provider on the host and returns only readiness to the room", async () => {
  const folder = await mkdtemp(join(tmpdir(), "admit-"));
  const claude = { subject: "70c7084f-f685-47b6-9c18-b5de39732cc7", access: "fake-only-practice-login", expires: Date.now() + 3_600_000 };
  const store = paidAgentStore(folder, { isEncryptionAvailable: () => true,
    encryptString: s => Buffer.from(s), decryptString: b => b.toString() }, {
    claude: { id: "claude", current: async () => claude, renew: async () => claude, verifyIdentity: async () => {} },
  });
  const provider = admissionFetch({ folder });
  let send: typeof fetch = provider;
  const door = await serveJobKeys({ folder, readLaunch: async () => ({ check: true }), roomAgent: store.doorLogin,
    lease: store.lease, sessionEnv: () => ({}), verifyProvider: (id, version, token, stop) =>
      verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, send) });
  try {
    await store.save("codex-api", "test-api-key-for-admission");
    const status = await readJobKeys(join(folder, "readiness"), undefined, false, 0, true);
    expect(status?.roomAgent).toMatchObject({ ready: true, token: null });
    expect(await checkRoomProvider(folder, status!.roomAgent!.version!)).toBeNull();
    expect(await readdir(folder)).toContain("probe-started");
    await store.save("codex-api", "test-refused-key-for-admission");
    expect(await checkRoomProvider(folder, store.roomLogin()!.version!)).toBeTypeOf("string");
    expect(store.credential()).toBeNull();
    await store.saveHost("claude-code", claude);
    const ready = await readJobKeys(join(folder, "readiness"), undefined, false, 0, true);
    expect(ready?.roomAgent).toMatchObject({ ready: true, token: null });
    expect(await checkRoomProvider(folder, ready!.roomAgent!.version!)).toBeNull();
    send = async () => {
      claude.access = "fixture-refused";
      return new Response(null, { status: 401 });
    };
    expect(await checkRoomProvider(folder, ready!.roomAgent!.version!)).toBe("The selected job room changed.");
    expect(store.refusedHost("claude-code")).toBe(false);
    send = provider;
    expect(await checkRoomProvider(folder, store.roomLogin()!.version!)).toBe("room-login sign-in claude-code");
    expect(store.refusedHost("claude-code")).toBe(true);
  } finally { await door.close(); await rm(folder, { recursive: true, force: true }); }
});

const assets = process.env.AGENC_ADMISSION_ROOM;
it.skipIf(!assets)("checks the verified buyer, service and private terms in the built room program", async () => {
  const folder = await mkdtemp(join(tmpdir(), "admission-"));
  const fake = "fake-only-practice-login";
  let credential = { subject: "70c7084f-f685-47b6-9c18-b5de39732cc7", access: fake, expires: Date.now() + 3_600_000 };
  const store = paidAgentStore(folder, {
    isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s).reverse(), decryptString: b => Buffer.from(b).reverse().toString(),
  }, { claude: { id: "claude", current: async () => credential, renew: async () => credential, verifyIdentity: async () => {} } });
  let key = false;
  const door = await serveJobKeys({folder, roomAgent:store.doorLogin, lease:store.lease,
    readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, resolve("vendor/agenc-job-room.mjs"), folder),
    verifyProvider: (id, version, token, stop) => verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, admissionFetch({ folder })),
    sessionEnv:()=>key ? {ANTHROPIC_API_KEY:"fake-key"} : {},
    jobModel:env=>env.ANTHROPIC_API_KEY ? {provider:"anthropic",model:null} : null });
  const check = (source: string, work: string, command?: string) => roomReport(assets!, folder, source, work, [fake], command);
  try {
    expect(await check("external", "public")).toMatchObject({ok:false, failure:expect.stringContaining("API key")});
    const own = await check("own", "public");
    passed(own);
    key = true;
    const publicWork = await check("external", "public");
    passed(publicWork);
    const core = join(folder,"stand-in-core");
    await writeFile(core,"#!/bin/sh\nexit 0\n",{mode:0o700});
    passed(await check("external","public",core));
    await rm(core);
    expect(await check("external","public",core)).toMatchObject({ok:false});
    await store.saveHost("claude-code", credential);
    for (const kind of ["service","private"]) {
      expect(await check("external", kind)).toMatchObject({ok:false, failure:expect.stringContaining("Core")});
    }
    const claude = await check("external", "public");
    passed(claude);
    credential = { ...credential, access: "fake-revoked-claude-token" };
    expect(await check("external", "public")).toMatchObject({ok:false});
    expect(store.refusedHost("claude-code")).toBe(true);
  } finally { await door.close(); await rm(folder, {recursive:true, force:true}); }
}, 200_000);

const codexAssets = process.env.AGENC_CODEX_ADMISSION_ROOM;
it.skipIf(!codexAssets)("admits both Codex logins only for public work and quotes the plan floor", async () => {
  const folder = await mkdtemp(join(tmpdir(), "codex-admission-"));
  // The seller's own Codex login, as Desktop reads it on the host (one login per agent): a stand-in, never a real one.
  const session: HostLoginCredential = { subject: "test-seller", access: planAccess("test-access-paid-room"), expires: Date.now() + 3_600_000 };
  let own: HostLoginCredential | null = null;
  const codex: HostLogin = { id: "codex", current: async () => own,
    renew: async () => { if (!own) throw new LoginRefused("Sign in to Codex again."); return own; } };
  const savePlan = (credential: HostLoginCredential) => { own = credential; return store.savePlan(credential); };
  const key = "test-api-key-for-admission";
  const store = paidAgentStore(folder, {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value).reverse(),
    decryptString: bytes => Buffer.from(bytes).reverse().toString(),
  }, { codex });
  const probe = { folder, access: session.access, slow: false, refuse: false };
  const door = await serveJobKeys({folder, roomAgent:store.doorLogin, lease:store.lease, sessionEnv:()=>({}),
    readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, resolve("vendor/agenc-job-room.mjs"), folder),
    verifyProvider: (id, version, token, stop) => verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, admissionFetch(probe)),
  });
  const malformed = "fake-probe-token";
  const refused = "test-refused-key-for-admission";
  const check = (kind: string) => roomReport(codexAssets!, folder, "external", kind, [key, refused, malformed, session.access]);
  try {
    await store.save("codex-api", refused);
    expect(await check("public")).toMatchObject({ok:false});
    expect(store.credential()).toBeNull();
    await store.save("codex-api", malformed);
    expect(await check("public")).toMatchObject({ok:false, failure:expect.stringContaining("verify this key")});
    await store.save("codex-api", key);
    for (const stop of ["during-vm","during-probe"] as const) {
      await rm(join(folder,"probe-started"),{force:true});
      probe.slow = stop === "during-probe";
      expect(await roomReport(codexAssets!,folder,"external","public",[key],undefined,stop)).toMatchObject({ok:false});
      expect((await readdir(folder)).includes("probe-started")).toBe(stop === "during-probe");
    }
    probe.slow = false;
    await savePlan({...session,access:planAccess("test-revoked-plan-access")});
    expect(await check("public")).toMatchObject({ok:false});
    // A refused plan login is marked refused by the check; while the plan takes no paid jobs (0.1.22 to 0.1.24, and a
    // throwaway test build with AGENC_CODEX_PLAN_PAID_JOBS=0) the check refuses the plan before it reads any login.
    if (CODEX_PLAN_PAID_JOBS) expect(store.credential()).toBeNull();
    for (const plan of [false, true]) {
      if (plan) await savePlan(session);
      else await store.save("codex-api", key);
      // While the ChatGPT plan takes no paid jobs (0.1.22 to 0.1.24, an off test build) every check refuses it with Settings' words.
      if (plan && !CODEX_PLAN_PAID_JOBS) {
        for (const kind of ["public", "service", "private"]) expect(await check(kind)).toMatchObject({ok:false, failure:CODEX_PLAN_UNAVAILABLE});
        continue;
      }
      for (const kind of ["service", "private"])
        expect(await check(kind)).toMatchObject({ok:false, failure:expect.stringContaining("Core")});
      const ready = await check("public");
      passed(ready);
      // What a job has to pay stands in the models' file, not in the room's report.
      expect(ready.minimumModelCents).toBeUndefined();
      if (plan) {
        // The check's test request, refused by the route: no claim, and why in the check's own words, kept for Desktop.
        probe.refuse = true;
        const refusedProbe = await roomReport(codexAssets!, folder, "external", "public", [key, session.access]);
        expect(refusedProbe).toMatchObject({ok:false,
          failure:"The ChatGPT plan did not complete AgenC's test request: ChatGPT answered 400 invalid_request_error (param: tools)."});
        // The saved failure of the login checked now (review of 0.1.25: read without its scope, it was never found).
        expect(readRoomCheckFailure(folder, paidRoomScope(folder))).toBe(refusedProbe.failure);
      }
    }
  } finally {
    await door.close();
    await rm(folder, { recursive: true, force: true });
  }
}, 200_000);
