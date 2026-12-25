// The seller's model and effort on their way: from the file, through the check before a claim, to the job of that claim.
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CHOOSE_MODEL_AGAIN, MODEL_ADMISSION, LOGIN_LACKS_MODEL } from "../../shared/paidAgent.js";
import { modelsFor, reviewedModels, startingModels, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import { paidRoomAgents, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { roomClaim } from "../../../tests/fixtures/room-agent/claim.js";
import { orderText } from "../../../tests/fixtures/repository/archive.js";
import { plainJobFailure } from "./jobFailure.js";
import { monotonicMs } from "./jobRoom/bootClock.js";
import { encodeHermesCredential } from "./jobRoom/acp/hermesJob.js";
import { verifyAcpLogin } from "./jobRoom/acp/verification.js";
import { checkCodexKey, checkCodexPlan } from "./jobRoom/connected/codex/responses.js";
import { checkClaudeLogin } from "./jobRoom/connected/provider.js";
import { ROOM_CHANGED } from "./jobRoom/checkLease.js";
import { checkRoomProvider } from "./jobRoom/jobKeysClient.js";
import { serveJobKeys } from "./jobKeys.js";
import { paidAgentStore } from "./paidAgent.js";
import { checkedChoice, PAID_MODELS_FILE, paidModelChoice, paidModelEntry, savePaidModelChoice } from "./paidModelChoice.js";
import { openCodeModel } from "./paidModelLists.js";
import { ROOM_NEEDS_UPDATE, roomCheckWords } from "./roomCheckWords.js";
import { walletRoomLaunch } from "./roomLaunch.js";
import { verifyRoomProvider } from "./verifyRoomProvider.js";

vi.mock("./jobRoom/connected/provider.js", async original => ({ ...await original<typeof import("./jobRoom/connected/provider.js")>(), checkClaudeLogin: vi.fn() }));
vi.mock("./jobRoom/connected/codex/responses.js", async original => ({ ...await original<typeof import("./jobRoom/connected/codex/responses.js")>(), checkCodexKey: vi.fn(), checkCodexPlan: vi.fn() }));
vi.mock("./jobRoom/acp/verification.js", async original => ({ ...await original<typeof import("./jobRoom/acp/verification.js")>(), verifyAcpLogin: vi.fn() }));

const seal = { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (value: Buffer) => value.toString() };
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const model = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find(row => row.id === id)!;
/** Another choice than the one the agent starts with, where its provider has one. */
const other = (agent: PaidRoomAgent): PaidModelChoice => {
  const row = modelsFor(agent).find(one => one.id !== startingModels[agent].model.id) ?? startingModels[agent].model;
  return { model: row, ...(row.efforts.length > 0 && { effort: row.efforts.at(-1)! }) };
};
const key = (agent: PaidRoomAgent): string =>
  agent === "pi-openai" || agent === "codex-api" ? "sk-" + "stand-in-key-0123456789012345678901234567890123456789" : agent === "pi-anthropic" ? "sk-ant-api03-" + "stand-in-key-0123456789012345678901234567890123456789" : "stand-in-key-0123456789012345678901234567890123456789";
const jwt = b64({ alg: "none" }) + "." + b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } }) + ".stand-in";
const grant = "vertex." + b64({ project: "stand-in-project", access: "stand-in-google-access-token", expires: Date.now() + 3_600_000, subject: "1234567890" });

let folder = "";
beforeEach(() => { folder = join(mkdtempSync(join(tmpdir(), "paid-model-job-")), "market-jobs"); mkdirSync(folder, { mode: 0o700 }); });
afterEach(() => rmSync(join(folder, ".."), { recursive: true, force: true }));

/** Desktop's store with `agent` chosen on a stand-in login. */
async function chosen(agent: PaidRoomAgent) {
  const host = (subject: string, access: string) => ({ current: async () => ({ subject, access, expires: Date.now() + 36_000_000 }), renew: async () => ({ subject, access, expires: Date.now() + 36_000_000 }), verifyIdentity: async () => {} });
  const claude = host("00000000-0000-4000-8000-000000000001", "stand-in-claude-login-0123456789"), codex = host("fixture", jwt);
  const store = paidAgentStore(folder, seal, { claude: { id: "claude", ...claude }, codex: { id: "codex", ...codex } }, { dsh: () => key("dsh") });
  if (agent === "claude-code") await store.saveHost(agent, await claude.current());
  else if (agent === "codex-plan") await store.savePlan(await codex.current());
  else if (agent === "dsh") await store.saveOwn(agent, key(agent));
  else await store.save(agent, agent === "antigravity-business" ? grant : key(agent));
  const login = (await store.freshLogin())!;
  return { store, version: login.version!, token: login.token! };
}

/** The choice that the provider's check was given last. */
const asked = (agent: PaidRoomAgent): PaidModelChoice | undefined => {
  const call = agent === "claude-code" ? vi.mocked(checkClaudeLogin).mock.lastCall : agent === "codex-api" ? vi.mocked(checkCodexKey).mock.lastCall
    : agent === "codex-plan" ? vi.mocked(checkCodexPlan).mock.lastCall : vi.mocked(verifyAcpLogin).mock.lastCall;
  return call?.at(-1) as PaidModelChoice | undefined;
};
const passes = () => {
  vi.mocked(checkClaudeLogin).mockResolvedValue("ok");
  vi.mocked(checkCodexKey).mockResolvedValue(undefined);
  vi.mocked(checkCodexPlan).mockResolvedValue(undefined as never);
  vi.mocked(verifyAcpLogin).mockResolvedValue("ok");
};

/** No list of models can be read: what was stored counts. */
const nobody = async (): Promise<Response> => { throw new TypeError("fetch failed"); };

describe("the check before a claim", () => {
  it.each(Object.keys(paidRoomAgents) as PaidRoomAgent[])("asks %s's provider about the chosen model and effort, and keeps them for the claim's job", async agent => {
    passes();
    const { store, version, token } = await chosen(agent);
    const check = () => verifyRoomProvider(folder, agent, version, token, new AbortController().signal, store.freshLogin, nobody);
    expect(await check()).toBeNull();
    expect(asked(agent)).toEqual(startingModels[agent]);
    expect(checkedChoice(folder, version, agent, token)).toEqual(startingModels[agent]);
    savePaidModelChoice(folder, agent, other(agent));
    // Chosen, and not proved yet: a claim taken before keeps what its check proved.
    expect(checkedChoice(folder, version, agent, token)).toEqual(startingModels[agent]);
    expect(await check()).toBeNull();
    expect(asked(agent)).toEqual(other(agent));
    expect(checkedChoice(folder, version, agent, token)).toEqual(other(agent));
  });

  it("goes by the price that OpenCode's list has today, not by the one of the day the model was chosen", async () => {
    passes();
    const { store, version, token } = await chosen("opencode");
    const list = JSON.parse(readFileSync("tests/fixtures/paid-models/zen.json", "utf8")) as { data: unknown[] };
    const send = vi.fn<typeof fetch>(async () => Response.json(list));
    const check = () => verifyRoomProvider(folder, "opencode", version, token, new AbortController().signal, store.freshLogin, send);
    // The model that jobs start with stands in the list at the price we know, under a longer name: nothing changes.
    expect(await check()).toBeNull();
    const today = openCodeModel(list.data.find(row => (row as { id: string }).id === "kimi-k3.1-pro"))!, half = { input: 10_000, cached: 1_000, write: 10_000, output: 50_000 };
    savePaidModelChoice(folder, "opencode", { model: { ...today, rates: half }, effort: "high" });
    // The wallet counted this claim at the old price, so it is not made. The next one goes by the new price.
    expect(await check()).toBe(ROOM_CHANGED);
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: today, effort: "high" });
    expect(await check()).toBeNull();
    expect(checkedChoice(folder, version, "opencode", token)).toEqual({ model: today, effort: "high" });
    // The list is public, and one day's reading serves all checks.
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0]![0]).toBe("https://opencode.ai/zen/v1/models");
    expect(JSON.stringify(send.mock.calls[0])).not.toContain(token);
  });

  it("reads no list for a Hermes on a DeepSeek key", async () => {
    passes();
    const store = paidAgentStore(folder, seal), send = vi.fn<typeof fetch>(nobody);
    await store.save("hermes", encodeHermesCredential("deepseek", "deepseek-v4-pro", key("hermes"))!);
    const login = (await store.freshLogin())!;
    expect(await verifyRoomProvider(folder, "hermes", login.version!, login.token!, new AbortController().signal, store.freshLogin, send)).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("passes nothing without a choice, and asks nobody", async () => {
    passes();
    const { store, version, token } = await chosen("claude-code");
    writeFileSync(join(folder, PAID_MODELS_FILE), "{");
    expect(await verifyRoomProvider(folder, "claude-code", version, token, new AbortController().signal, store.freshLogin)).toBe(CHOOSE_MODEL_AGAIN);
    expect(checkClaudeLogin).not.toHaveBeenCalled();
    expect(checkedChoice(folder, version, "claude-code", token)).toBeNull();
    expect(roomCheckWords(CHOOSE_MODEL_AGAIN)).toBe("Choose the model for paid jobs again.");
  });

  it("says that the account cannot use the model, and keeps nothing", async () => {
    const { store, version, token } = await chosen("grok");
    vi.mocked(verifyAcpLogin).mockResolvedValue("missing-entitlement");
    expect(await verifyRoomProvider(folder, "grok", version, token, new AbortController().signal, store.freshLogin)).toBe(LOGIN_LACKS_MODEL);
    expect(checkedChoice(folder, version, "grok", token)).toBeNull();
    expect(roomCheckWords(LOGIN_LACKS_MODEL)).toBe("This login cannot use the model chosen for paid jobs. Choose another model in Settings > Market.");
  });

  it.each(Object.keys(paidRoomAgents) as PaidRoomAgent[])("asks %s's provider about the model of a job in hand before its next round, whatever is chosen since", async agent => {
    passes();
    const { store, version, token } = await chosen(agent), mine = other(agent);
    const door = await serveJobKeys({ folder, sessionEnv: () => ({}), roomAgent: store.doorLogin, lease: store.lease, readLaunch: async () => ({ check: true }),
      verifyProvider: (id, saved, login, stop, held) => verifyRoomProvider(folder, id, saved, login, stop, store.freshLogin, nobody, held) });
    try {
      expect(await checkRoomProvider(folder, version)).toBeNull();
      writeFileSync(join(folder, PAID_MODELS_FILE), "{");
      expect(await checkRoomProvider(folder, version)).toBe(CHOOSE_MODEL_AGAIN);
      expect(await checkRoomProvider(folder, version, undefined, mine)).toBeNull();
      expect(asked(agent)).toEqual(mine);
      // Proved for this login, which the key door goes by when the round asks for it (`jobKeys.ts`).
      expect(checkedChoice(folder, version, agent, token)).toEqual(mine);
    } finally { await door.close(); }
  });

  it("says nothing about the next job when the account no longer has the model of one in hand", async () => {
    const { store, version, token } = await chosen("grok");
    vi.mocked(verifyAcpLogin).mockResolvedValue("missing-entitlement");
    const check = (held?: PaidModelChoice) => verifyRoomProvider(folder, "grok", version, token, new AbortController().signal, store.freshLogin, undefined, held);
    const notes = () => readdirSync(folder).filter(name => name.startsWith(".paid-agent-entitlement.")).length;
    expect([await check(other("grok")), notes()]).toEqual([LOGIN_LACKS_MODEL, 0]);
    expect([await check(), notes()]).toEqual([LOGIN_LACKS_MODEL, 1]);
  });

  it("takes no other model than the chosen one from a plan's catalog", async () => {
    const { store, version, token } = await chosen("codex-plan");
    vi.mocked(checkCodexPlan).mockResolvedValue("gpt-5.6-luna" as never);
    expect(await verifyRoomProvider(folder, "codex-plan", version, token, new AbortController().signal, store.freshLogin)).toBe(LOGIN_LACKS_MODEL);
    expect(checkedChoice(folder, version, "codex-plan", token)).toBeNull();
  });

  it("proves nothing when the person chooses another model while it runs", async () => {
    const { store, version, token } = await chosen("claude-code");
    vi.mocked(checkClaudeLogin).mockImplementation(async () => { savePaidModelChoice(folder, "claude-code", other("claude-code")); return "ok"; });
    expect(await verifyRoomProvider(folder, "claude-code", version, token, new AbortController().signal, store.freshLogin)).toBe(ROOM_CHANGED);
    expect(checkedChoice(folder, version, "claude-code", token)).toBeNull();
  });
});

describe.skipIf(!["linux", "darwin"].includes(process.platform))("the job program", () => {
  let base = "", program = "";
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "paid-model-program-"));
    program = join(base, "job-room.mjs");
    await build({ entryPoints: [join(__dirname, "jobRoom", "main.ts")], outfile: program, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "silent",
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' } });
  }, 60_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** One round of a job as the wallet starts it, up to the room's image, which is not there. */
  async function round(store: Awaited<ReturnType<typeof chosen>>["store"], agent: PaidRoomAgent, version: string, claim: ReturnType<typeof roomClaim>,
    { pay = 100, outputs, request = "Say hello.", github }: { pay?: number; outputs?: object; request?: string; github?: string } = {}) {
    const executor = agent === "claude-code" || agent.startsWith("codex") ? agent : (agent.startsWith("pi-") ? "pi:" : "acp:") + agent + ":" + version;
    const door = await serveJobKeys({ folder, sessionEnv: () => ({}), roomAgent: store.doorLogin, lease: store.lease,
      readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, program, folder) });
    try {
      const child = spawn(process.execPath, [program, "job", join(folder, "agent_1"), "room-agent", "780", base, "", "", String(pay), "boot:" + (monotonicMs() + 600_000), "external",
        JSON.stringify({ task: claim.task, receipt: claim.receipt, claimRound: claim.round, pin: null, executor, ...(outputs && { outputs }) }), request],
      { stdio: ["ignore", "pipe", "pipe", "pipe"], env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin", AGENC_JOB_WALLET_PID: String(process.pid), ...(github !== undefined && { NODE_OPTIONS: "--import " + github }) } });
      let said = "";
      child.stderr!.on("data", (chunk: Buffer) => { said += chunk.toString(); });
      const code = await new Promise<number | null>(done => child.once("exit", done));
      return { code, said };
    } finally { await door.close(); }
  }

  it("runs the proved choice, and the same one in a round of changes after the seller chose another", async () => {
    passes();
    const { store, version, token } = await chosen("grok");
    const mine: PaidModelChoice = { model: model("grok-4.7"), effort: "xhigh" };
    savePaidModelChoice(folder, "grok", mine);
    const check = () => verifyRoomProvider(folder, "grok", version, token, new AbortController().signal, store.freshLogin);
    expect(await check()).toBeNull();
    const wallet = join(folder, "..", "wallet"), executor = "acp:grok:" + version;
    const claim = roomClaim(wallet, 100, 200, executor), kept = join(claim.round, "..", "model");
    const first = await round(store, "grok", version, claim);
    expect(first.said).not.toContain("the room's check kept no model");
    expect(JSON.parse(readFileSync(kept, "utf8"))).toMatchObject({ agent: "grok", model: { id: "grok-4.7" }, effort: "xhigh" });
    savePaidModelChoice(folder, "grok", { model: model("grok-4.3"), effort: "none" });
    expect(await check()).toBeNull();
    const before = readFileSync(kept, "utf8");
    await round(store, "grok", version, roomClaim(wallet, 100, 200, executor));
    expect(readFileSync(kept, "utf8")).toBe(before);
    expect(paidModelChoice(folder, "grok")!.model.id).toBe("grok-4.3");
    // The next job has the new one.
    const next = roomClaim(join(folder, "..", "next"), 100, 200, executor);
    await round(store, "grok", version, next);
    expect(JSON.parse(readFileSync(join(next.round, "..", "model"), "utf8"))).toMatchObject({ model: { id: "grok-4.3" }, effort: "none" });
  }, 60_000);

  it("does a round of changes at the most effort that its money holds", async () => {
    passes();
    const { store, version, token } = await chosen("claude-code");
    savePaidModelChoice(folder, "claude-code", { model: model("claude-opus-5-6"), effort: "max" });
    expect(await verifyRoomProvider(folder, "claude-code", version, token, new AbortController().signal, store.freshLogin)).toBeNull();
    const claim = (cents: number) => roomClaim(join(folder, "..", "wallet"), cents, 600), runs = /this round runs on (.*)/;
    // A job at 2.57 USDC: 1.55 for the first round, and a fifth of it for each round of changes.
    expect((await round(store, "claude-code", version, claim(155), { pay: 155 })).said).not.toMatch(runs);
    expect(runs.exec((await round(store, "claude-code", version, claim(51), { pay: 51 })).said)?.[1]).toBe("Claude Opus 5.6, high effort");
    // With a file to deliver the same money has to hold two calls: 50 cents each, not 100.
    expect(runs.exec((await round(store, "claude-code", version, claim(100), { outputs: { requiredFiles: ["note.txt"], allowTextOnly: false } })).said)?.[1]).toBe("Claude Opus 5.6, high effort");
  }, 60_000);

  /** Why the room's check, as the wallet runs it, says no. */
  const said = (...words: string[]) => {
    const check = spawnSync(process.execPath, [program, "self-test", base, folder, "room-agent", ...words, "admit", "external", "public"],
      { env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin" }, encoding: "utf8", timeout: 30_000 });
    // 75 where this computer could go on and only lacks the room itself.
    expect([1, 75]).toContain(check.status);
    return (JSON.parse(check.stdout) as { failure: string }).failure;
  };

  it("goes by the model that a job in hand was taken for when it checks the room for its next round", async () => {
    for (const agent of ["core", "claude-code", "grok", "codex-api"] as const) {
      if (agent !== "core") await chosen(agent);
      const claim = dirname(roomClaim(join(folder, "..", agent), 100, 200).round), record = join(claim, "model");
      const words = [...(agent === "core" ? [] : [MODEL_ADMISSION])], next = [...words, "claim:" + claim, "boot:" + (monotonicMs() + 60_000)], room = said(...words);
      expect(room).not.toBe(CHOOSE_MODEL_AGAIN);
      writeFileSync(record, "{");
      expect(said(...next), agent).toBe(CHOOSE_MODEL_AGAIN);
      writeFileSync(join(folder, PAID_MODELS_FILE), "{");
      expect(said(...words), agent).toBe(CHOOSE_MODEL_AGAIN);
      writeFileSync(record, JSON.stringify({ agent, ...(agent === "core" ? { effort: "high", ms: 1_800_000 } : paidModelEntry(agent, other(agent))) }));
      expect(said(...next), agent).toBe(room);
      // A round of it ran before jobs named their model.
      rmSync(record);
      expect(said(...next), agent).toBe(room);
      rmSync(join(folder, PAID_MODELS_FILE));
    }
  }, 60_000);

  it("refuses a claim's check from a wallet that does not know the model's price, and one without a model, before anything starts", async () => {
    for (const agent of ["claude-code", "grok", "codex-api"] as const) {
      await chosen(agent);
      expect(said(), agent).toBe(ROOM_NEEDS_UPDATE);
      expect(said("room-acp-admission-v2"), agent).toBe(ROOM_NEEDS_UPDATE);
      expect(said(MODEL_ADMISSION), agent).not.toBe(ROOM_NEEDS_UPDATE);
    }
    writeFileSync(join(folder, PAID_MODELS_FILE), "{");
    expect(said(MODEL_ADMISSION)).toBe(CHOOSE_MODEL_AGAIN);
  }, 60_000);

  it("gives a job back that no check proved a model for", async () => {
    const { store, version } = await chosen("grok");
    const { code, said } = await round(store, "grok", version, roomClaim(join(folder, "..", "wallet"), 100, 100, "acp:grok:" + version));
    expect(said).toContain("job-room: no delivery: the room's check kept no model for this login");
    expect(code).toBe(78);
  }, 60_000);

  it("fetches the repository that the buyer's order names, and gives the job back when it cannot be had", async () => {
    passes();
    const { store, version, token } = await chosen("grok");
    expect(await verifyRoomProvider(folder, "grok", version, token, new AbortController().signal, store.freshLogin)).toBeNull();
    const asked = join(base, "asked"), github = (name: string, answer: string) => {
      const file = join(base, name + ".mjs");
      writeFileSync(file, `import { appendFileSync } from "node:fs";\nglobalThis.fetch = async url => { appendFileSync(${JSON.stringify(asked)}, url + "\\n"); return ${answer}; };\n`);
      return file;
    };
    const gone = github("gone", 'new Response("404: Not Found", { status: 404 })'), there = github("there", "new Response(new Uint8Array([0x1f, 0x8b, 8, 0]))");
    const job = (name: string, stub: string, request: string) => round(store, "grok", version, roomClaim(join(folder, "..", name), 100, 100, "acp:grok:" + version), { request, github: stub });
    const order = orderText("Review https://github.com/octo/hello/tree/main", { service: "See https://github.com/seller/portfolio" });
    const lost = await job("lost", gone, order), reason = "The repository octo/hello could not be read. It has to be public and at most 48 MB.";
    expect(lost.said).toContain("job-room: no delivery: " + reason);
    expect(lost.code).toBe(66);
    expect(plainJobFailure(lost.said.split("\n"))).toBe(reason);
    const found = await job("found", there, order);
    expect(found.said).toContain("job-room: fetched octo/hello, 4 bytes");
    // It went on to the room's image, which is not there.
    expect(found.code).toBe(1);
    expect(readFileSync(asked, "utf8")).toBe("https://codeload.github.com/octo/hello/tar.gz/main\n".repeat(2));
    // Busy for four requests: the first round gives the job back, a round of changes waits. The stand-in's clock runs faster.
    const busy = join(base, "busy.mjs"), tries = join(base, "tries");
    writeFileSync(busy, `import { appendFileSync, readFileSync } from "node:fs";\nimport { syncBuiltinESMExports } from "node:module";\nimport timers from "node:timers/promises";\n` +
      `const wait = timers.setTimeout;\ntimers.setTimeout = (ms, ...rest) => wait(ms / 200, ...rest);\nsyncBuiltinESMExports();\n` +
      `globalThis.fetch = async () => { appendFileSync(${JSON.stringify(tries)}, "."); return readFileSync(${JSON.stringify(tries)}, "utf8").length % 5 ? new Response("", { status: 503 }) : new Response(new Uint8Array([0x1f, 0x8b, 8, 0])); };\n`);
    const claim = () => roomClaim(join(folder, "..", "busy"), 100, 200, "acp:grok:" + version);
    expect((await round(store, "grok", version, claim(), { request: order, github: busy })).code).toBe(66);
    expect(readFileSync(tries, "utf8")).toHaveLength(3);
    writeFileSync(tries, "");
    const changes = await round(store, "grok", version, claim(), { request: order, github: busy });
    expect(changes.said).toContain("job-room: fetched octo/hello, 4 bytes");
    expect(readFileSync(tries, "utf8")).toHaveLength(5);
    // Without a link in the buyer's words nobody is asked.
    expect((await job("none", gone, orderText("Review my code.", { service: "See https://github.com/seller/portfolio" }))).code).toBe(1);
    expect(readFileSync(asked, "utf8").split("\n")).toHaveLength(3);
  }, 60_000);
});
