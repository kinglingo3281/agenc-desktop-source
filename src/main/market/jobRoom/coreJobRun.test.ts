// The job program as the wallet runs it, with Desktop's key door open and only the job itself and the room's machine
// replaced: which effort AgenC gets for a paid job that it does itself, and what the wallet hears a job has to pay.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build, type Plugin } from "esbuild";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { roomClaim } from "../../../../tests/fixtures/room-agent/claim.js";
import { roomLaunch } from "../../../../tests/fixtures/roomLaunch.js";
import { CHOOSE_MODEL_AGAIN } from "../../../shared/paidAgent.js";
import { serveJobKeys } from "../jobKeys.js";
import { PAID_MODELS_FILE, savePaidCoreEffort } from "../paidModelChoice.js";
import { monotonicMs } from "./claimClock.js";

const STAND_INS: Readonly<Record<string, string>> = {
  "./job.js": `export * from "./job.ts";
    export const runJob = async o => ({ ok: true, commands: 0, files: 0, pictures: 0, answer: JSON.stringify({ seconds: o.seconds, model: o.model }) });`,
  "./room.js": `export * from "./room.ts"; export const readyRoomHost = async () => ({}); export const roomArch = () => "x64"; export const loadRoomAssets = async () => ({});`,
  "./probe.js": `export const roomSelfTest = async () => ({ ok: true, checks: [], failure: null, ms: 1 });`,
};
const standIns: Plugin = { name: "stand-ins", setup(make) {
  make.onResolve({ filter: /^\.\/(?:job|room|probe)\.js$/ }, ({ path, importer }) => importer.endsWith("main.ts") ? { path, namespace: "stand-in" } : undefined);
  make.onLoad({ filter: /./, namespace: "stand-in" }, ({ path }) => ({ contents: STAND_INS[path]!, loader: "ts", resolveDir: __dirname }));
} };

describe.skipIf(process.platform === "win32")("a paid job that AgenC does itself", () => {
  let base = "", program = "", folder = "", rooms = "";
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "cjr-"));
    program = join(base, "job-room.mjs");
    await build({ entryPoints: [join(__dirname, "main.ts")], outfile: program, bundle: true, format: "esm", platform: "node", target: "node22",
      logLevel: "silent", plugins: [standIns],
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' } });
  }, 60_000);
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "cj-")); rooms = join(folder, "rooms"); });

  /** Runs the program with Claude Opus 5.6 behind the key door. `told`: what it printed. */
  async function run(...args: string[]): Promise<{ code: number | null; told: Record<string, unknown>; said: string }> {
    const door = await serveJobKeys({ folder: rooms, readLaunch: async () => roomLaunch(), sessionEnv: () => ({ ANTHROPIC_API_KEY: "test-key" }),
      jobModel: () => ({ provider: "anthropic", model: "claude-opus-5-6" }) });
    try {
      const child = spawn(process.execPath, [program, ...args], { cwd: base, env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "" }, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", said = "";
      child.stdout.setEncoding("utf8").on("data", (text: string) => { out += text; });
      child.stderr.setEncoding("utf8").on("data", (text: string) => { said += text; });
      const code = await new Promise<number | null>((done, fail) => { child.on("error", fail).on("close", done); });
      return { code, told: JSON.parse(out || "{}") as Record<string, unknown>, said };
    } finally { await door.close(); }
  }
  /** The argument slots as the wallet fills them, two hours for the work, and the claim that a job has. */
  const job = (claim?: ReturnType<typeof roomClaim>, pay = 1500) => run("job", join(rooms, "agent_1"), process.execPath, "7200", base, "", "", String(pay),
    `boot:${Math.floor(monotonicMs() + 122 * 60_000)}`, "external", ...(claim ? [JSON.stringify({ task: claim.task, receipt: claim.receipt, claimRound: claim.round, pin: null, executor: "core" })] : []), "Review this");
  const check = (...who: string[]) => { const assets = join(folder, "assets"); mkdirSync(assets, { recursive: true }); return run("self-test", assets, rooms, process.execPath, ...who); };
  /** What the wallet writes into a claim that it takes while an effort is chosen, in Desktop's own words from the file. */
  const taken = (claim: ReturnType<typeof roomClaim>, kept: object | string) => writeFileSync(join(claim.round, "..", "model"), typeof kept === "string" ? kept : JSON.stringify(kept));

  it("gets the effort the seller chose, with the time the wallet gives it, and none where none is chosen", async () => {
    expect((await job()).told).toEqual({ seconds: 7200, model: { provider: "anthropic", model: "claude-opus-5-6", output: 128_000 } });
    savePaidCoreEffort(rooms, "max");
    expect((await job()).told).toEqual({ seconds: 7200, model: { provider: "anthropic", model: "claude-opus-5-6", effort: "max", output: 128_000, leastCents: 140 } });
  }, 30_000);

  it("keeps the effort it was taken for in every round, whatever the seller chose since", async () => {
    savePaidCoreEffort(rooms, "low");
    const wallet = join(folder, "wallet"), first = roomClaim(wallet, 1500, 2000, "core");
    taken(first, { agent: "core", effort: "max", ms: 120 * 60_000 });
    expect((await job(first)).told).toMatchObject({ model: { effort: "max" } });
    expect((await job(roomClaim(wallet, 440, 2000, "core"), 440)).told).toMatchObject({ model: { effort: "max" } });
    // Sixty cents hold no answer at max effort. The buyer's changes are made with what they hold, not refused.
    expect((await job(roomClaim(wallet, 60, 2000, "core"), 60)).told).toMatchObject({ model: { effort: "high" } });
    // Taken while none was chosen: a small job may not hold what the new choice asks of it.
    const plain = await job(roomClaim(join(folder, "plain"), 100, 100, "core"), 100);
    expect(plain).toMatchObject({ code: 0, told: { model: { model: "claude-opus-5-6" } } });
    expect(plain.told.model).not.toHaveProperty("effort");
  }, 30_000);

  it("does not start while nobody can say at which effort, and one in hand goes on", async () => {
    savePaidCoreEffort(rooms, "max");
    writeFileSync(join(rooms, PAID_MODELS_FILE), "{");
    expect(await job()).toMatchObject({ code: 78, said: `job-room: no delivery: ${CHOOSE_MODEL_AGAIN}\n` });
    expect((await check("admit", "external", "public")).told).toMatchObject({ ok: false, failure: CHOOSE_MODEL_AGAIN });
    const claim = roomClaim(join(folder, "wallet"), 1500, 1500, "core");
    taken(claim, "{");
    expect(await job(claim)).toMatchObject({ code: 78, said: `job-room: no delivery: ${CHOOSE_MODEL_AGAIN}\n` });
    taken(claim, { agent: "core", effort: "high", ms: 30 * 60_000 });
    expect(await job(claim)).toMatchObject({ code: 0, told: { model: { effort: "high" } } });
  }, 30_000);

  it("tells the wallet the least that somebody's job has to pay at the chosen effort", async () => {
    expect((await check("admit", "external", "public")).told).toEqual({ ok: true, checks: [], failure: null, ms: 1 });
    savePaidCoreEffort(rooms, "max");
    expect((await check("admit", "external", "public")).told).toMatchObject({ ok: true, minimumModelCents: 140 });
    expect((await check("admit", "external", "service")).told).toMatchObject({ ok: true, minimumModelCents: 140 });
    // The buyer of a private job approved its model, and Settings' own look is about no job.
    expect((await check("admit", "external", "private")).told).toEqual({ ok: true, checks: [], failure: null, ms: 1 });
    expect((await check()).told).toEqual({ ok: true, checks: [], failure: null, ms: 1 });
  }, 30_000);
});
