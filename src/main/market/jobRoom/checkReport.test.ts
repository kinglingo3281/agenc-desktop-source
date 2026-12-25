// The report of the room's check, as the wallet reads it (agenc-worker `probeReport`): why it did not pass for the log, what a
// person reads about it, and for a wait until when. And what the wallet asks for a service alone: a login that is there.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MODEL_ADMISSION, roomLoginWords, type RoomLoginReason } from "../../../shared/paidAgent.js";
import { serveJobKeys } from "../jobKeys.js";
import { paidAgentStore } from "../paidAgent.js";
import { ROOM_CHECK_UNKNOWN } from "../roomCheckWords.js";
import { monotonicMs } from "./bootClock.js";

const plainSealer = { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (sealed: Buffer) => sealed.toString("utf8") };
const MINUTE = 60_000;

describe.skipIf(process.platform === "win32")("the report of the room's check", () => {
  let base = "", program = "";
  beforeAll(async () => {
    base = mkdtempSync(join(tmpdir(), "agenc-check-report-"));
    program = join(base, "job-room.mjs");
    // The room's own program. Only the look for a hypervisor is a stand-in, so that it gets to the login on any computer.
    await build({
      entryPoints: [join(__dirname, "main.ts")], outfile: program, bundle: true, format: "esm", platform: "node", target: "node22", logLevel: "silent",
      banner: { js: 'import { createRequire as __jobRoomRequire } from "node:module"; const require = __jobRoomRequire(import.meta.url);' },
      plugins: [{ name: "test-host", setup(builder) {
        builder.onResolve({ filter: /^\.\/room\.js$/ }, args => args.importer.endsWith("/jobRoom/main.ts") ? { path: "host", namespace: "fixture" } : undefined);
        builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export * from "./room.ts"; export const readyRoomHost = async () => ({ kind: "kvm" });', resolveDir: __dirname }));
      } }],
    });
  }, 60_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** One check against a key door whose Claude Code login lasts `lasts` milliseconds. */
  async function check(name: string, lasts: number, reason: RoomLoginReason, words: string[], admit = ["admit", "external", "public"]) {
    const rooms = join(base, name), assets = join(base, name + "-files");
    mkdirSync(rooms, { mode: 0o700 });
    mkdirSync(assets);
    const asked: number[] = [], cred = { access: "stand-in-login-" + "0123456789", expires: Date.now() + 24 * 60 * MINUTE, subject: "00000000-0000-4000-8000-000000000001" };
    const store = paidAgentStore(rooms, plainSealer, { claude: { current: async () => cred, renew: async () => cred, verifyIdentity: async () => {} } } as never);
    await store.saveHost("claude-code", cred);
    const { version } = store.roomLogin()!;
    const door = await serveJobKeys({ folder: rooms, readLaunch: async () => ({ check: true }), sessionEnv: () => ({}), roomAgent: async lifetime => {
      asked.push(lifetime!);
      return { id: "claude-code", version, token: null, ...(lasts >= lifetime! ? { ready: true } : { reason }) };
    } });
    try {
      const core = join(base, name + "-core");
      writeFileSync(core, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const child = spawn(process.execPath, [program, "self-test", assets, rooms, core, MODEL_ADMISSION, ...words, ...admit],
        { cwd: base, env: { HOME: base, TMPDIR: base, PATH: process.env.PATH ?? "/usr/bin:/bin" }, stdio: ["ignore", "pipe", "ignore"] });
      let out = "";
      child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString("utf8"); });
      const code = await new Promise(resolve => child.once("close", resolve));
      return { code, asked, report: JSON.parse(out.trim().split("\n").at(-1)!) as { ok: boolean; failure: string; said?: string; until?: number } };
    } finally { await door.close(); }
  }

  it("says a login that ends too early in Market's words, with the time of its renewal", async () => {
    const at = Date.now() + 4 * MINUTE, reason = { code: "wait", agent: "claude-code", at } as const;
    const { code, asked, report } = await check("wait", 5 * MINUTE, reason, []);
    expect(code).toBe(1);
    // As long as a job of the chosen model may take, and more.
    expect(asked[0]).toBeGreaterThan(13 * MINUTE);
    expect(report).toMatchObject({ ok: false, failure: roomLoginWords(reason), said: roomLoginWords(reason), until: at });
  }, 60_000);

  it("says a login that needs its person, and no time", async () => {
    const reason = { code: "sign-in", agent: "claude-code" } as const;
    const { report } = await check("sign-in", 0, reason, []);
    expect(report).toMatchObject({ ok: false, said: roomLoginWords(reason) });
    expect(report).not.toHaveProperty("until");
  }, 60_000);

  it("asks only for a login that is there when the wallet names a near end, as for a service without an order", async () => {
    const reason = { code: "wait", agent: "claude-code", at: Date.now() + MINUTE } as const;
    const { asked, report } = await check("service", 5 * MINUTE, reason, ["boot:" + (monotonicMs() + 2 * MINUTE)]);
    expect(asked[0]).toBeLessThanOrEqual(2 * MINUTE);
    // Past the login: this computer has no files of the room in that folder. Why stays in the log.
    expect(report.failure).not.toBe(roomLoginWords(reason));
    expect(report.said).toBe(ROOM_CHECK_UNKNOWN);
    expect(report.said).not.toContain(base);
  }, 60_000);

  it("adds nothing to the report of a check that is not the wallet's, such as the one of Settings", async () => {
    const reason = { code: "sign-in", agent: "claude-code" } as const;
    const { report } = await check("settings", -1, reason, [], []);
    expect(report).toEqual({ ok: false, checks: [], failure: roomLoginWords(reason), ms: 0 });
  }, 60_000);

  it("tells a person nothing about a check that was cut short", async () => {
    const { report } = await check("cut", 0, { code: "sign-in", agent: "claude-code" }, ["boot:1"]);
    expect(report.ok).toBe(false);
    expect(report).not.toHaveProperty("said");
  }, 60_000);
});
