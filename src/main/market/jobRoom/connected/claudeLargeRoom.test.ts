/**
 * Image version 6 of Claude Code's room, on this computer and without a machine: the job program's own run, the room's own
 * launcher (guest/agent/run.py) as a program here, and the host's channel between them. In place of Claude Code there is a
 * small program, or with AGENC_CLAUDE_BINARY the pinned one itself. The provider is the strict stand-in.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { claudeProvider, type Asked, type Turn } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { reviewedModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { monotonicMs } from "../claimClock.js";
import { runInRoom, type RoomResult } from "../room.js";
import { MODEL_DISK } from "./channel.js";
import { repositoryNote, type FetchedRepository } from "../repository.js";
import { runRoomAgent } from "./run.js";

const sizes = vi.hoisted(() => ({ request: 0 }));
vi.mock("../room.js", async (original) => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
vi.mock("./provider.js", async (original) => {
  const provider = await original<typeof import("./provider.js")>();
  return { ...provider, get LARGE_REQUEST() { return sizes.request || provider.LARGE_REQUEST; } };
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); sizes.request = 0; });

const login = "fake-host-only-claude-login", fixtures = resolve("tests/fixtures/room-agent");
const opusMax: PaidModelChoice = { model: reviewedModels.anthropic.find(row => row.id === "claude-opus-5-6")!, effort: "max" };

async function largeJob(program: string, turns: (call: number, asked: Asked) => Turn, { cents = 3000, request = "Review this code.", choice = opusMax, seconds = 7000, repository = undefined as FetchedRepository | undefined } = {}) {
  const said: string[] = [];
  const root = await mkdtemp(join(tmpdir(), "claude-room-6-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 6, pin: { version: 6, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const provider = claudeProvider((asked, call) => turns(call, asked), { login });
  vi.stubGlobal("fetch", provider.send);
  let printed = "";
  vi.mocked(runInRoom).mockImplementation(async (room, command, _seconds, inbox, signal): Promise<RoomResult> => {
    expect(command).toBe("agent-start");
    expect(inbox).toEqual(repository ? [{ name: "buyers-repository.tar.gz", bytes: repository.bytes }] : []);
    const work = join(root, "work");
    await mkdir(join(work, "outbox"), { recursive: true });
    const child = spawn("python3", ["-I", join(fixtures, "session.py"), resolve("src/main/market/jobRoom/guest/agent/run.py"), join(room.dir, MODEL_DISK), program, work], { stdio: ["ignore", "pipe", "pipe"], signal: signal! });
    let output = "";
    child.stdout.on("data", d => { output += d; });
    child.stderr.on("data", d => { printed += d; });
    const exitCode = await new Promise<number | null>(done => { child.on("close", done); child.on("error", () => done(null)); });
    return { output, exitCode, timedOut: false, truncated: false, failure: null, ms: 1 };
  });
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds, assetsDir: root, env: {},
      request, ...(repository && { repository }), payCents: cents, claimSpend: roomClaim(join(root, "wallet"), cents), outboxDir: null, filesPrefix: null, log: line => { said.push(line); },
      roomAgent: { id: "claude-code", token: login, choice } }, login, { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + seconds * 1000);
    return { outcome, provider, printed, said };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it.skipIf(process.platform !== "linux")("starts Claude Code with the model, effort and window the host names, and carries a request of 3 MB", async () => {
  const request = "Review this: äöü \"quoted\"\n".repeat(40_000);
  const repository = { owner: "octo", name: "hello", ref: "HEAD", bytes: Buffer.from("an archive") };
  const { outcome, provider, printed } = await largeJob(join(fixtures, "large-cli.py"), () => ({ thinks: [5_000], text: "Read it all." }), { request, repository });
  expect(outcome, JSON.stringify({ outcome, printed, refusals: provider.refusals, calls: provider.calls })).toMatchObject({ ok: true });
  const said = JSON.parse((outcome as { answer: string }).answer);
  expect(said).toEqual({ model: "claude-opus-5-6[1m]", effort: "max", settings: { permissions: { ask: ["Bash"] }, disableAllHooks: true, bashOutputMaxChars: 128_000 },
    timeout: expect.stringMatching(/^6\d{6}$/), prompt: (request + repositoryNote(repository, "/inbox")).length,
    over: `prompt is too long: ${Math.floor((6 * 1024 * 1024 + 4096) / 3)} tokens > ${2 * 1024 * 1024} maximum`, answer: "Read it all." });
  const [{ asked, body }] = provider.paid as [(typeof provider.paid)[number]];
  expect(asked).toMatchObject({ model: "claude-opus-5-6", output_config: { effort: "max" } });
  expect(asked.messages.map(m => m.role)).toEqual(["user", "system"]);
  expect(Buffer.byteLength(body)).toBeGreaterThan(3 * 1024 * 1024 - 1024);
  expect(provider.refusals).toEqual([]);
}, 30_000);

const binary = process.env.AGENC_CLAUDE_BINARY;
it.skipIf(!binary)("lets the pinned Claude Code read 3 MB with its own tool, over 25 turns, without shortening its history", async () => {
  const lines = 1600; // 80 characters each: 128,000 characters, all that one command shows.
  const { outcome, provider, printed } = await largeJob(binary!, n => n <= 25
    ? { thinks: [500], calls: [{ command: `python3 -c 'print(("%02d " % ${n} + "x" * 76 + "\\n") * ${lines - 2}, end="")'` }] } : { thinks: [500], text: "All of it is read." });
  expect(outcome, JSON.stringify({ outcome, printed, refusals: provider.refusals, calls: provider.calls })).toMatchObject({ ok: true, answer: "All of it is read.", commands: 25 });
  expect(provider.refusals).toEqual([]);
  const last = provider.paid.at(-1)!;
  expect(provider.paid).toHaveLength(26);
  expect(last.thinking).toBe(25);
  expect(Buffer.byteLength(last.body)).toBeGreaterThan(3 * 1024 * 1024);
  expect(last.asked.messages.flatMap(m => m.content).filter(b => b.type === "tool_result")).toHaveLength(25);
}, 300_000);

it.skipIf(!binary)("lets the pinned Claude Code shorten its history when a request no longer fits, and goes on", async () => {
  sizes.request = 300_000;
  const { outcome, provider, printed } = await largeJob(binary!, n => n === 4 ? { thinks: [300], text: "<analysis>a</analysis>\n<summary>Three parts were read.</summary>" }
    : n <= 6 ? { thinks: [500], calls: [{ command: `python3 -c 'print(("%02d " % ${n} + "x" * 76 + "\\n") * 1500, end="")'` }] } : { text: "Read." });
  expect(outcome, JSON.stringify({ outcome, printed, refusals: provider.refusals, calls: provider.calls })).toMatchObject({ ok: true, answer: "Read." });
  // Three turns, the summary of all but the last of them, and a new conversation that starts without any thinking.
  expect(provider.refusals).toEqual([]);
  expect(provider.paid.map(p => p.thinking).slice(0, 5)).toEqual([0, 1, 2, 2, 0]);
  expect(provider.paid.slice(4).map(p => p.body).join("")).toContain("Three parts were read.");
}, 60_000);

it.skipIf(!binary)("gets a review out of the pinned Claude Code that reads a whole folder at once and then thinks for long", async () => {
  // The paid job of 2026-12-25: 1.71 dollars at max effort, and 660 KB in one answer's commands. It ended there without a word.
  const print = (part: number, lines: number) => `python3 -c 'print(("%02d " % ${part} + "x" * 76 + "\\n") * ${lines}, end="")'`;
  const repository = { owner: "octo", name: "hello", ref: "HEAD", bytes: Buffer.from("an archive") };
  const { outcome, provider, printed, said } = await largeJob(binary!, (n, asked) => {
    const last = JSON.stringify(asked.messages);
    if (asked.tool_choice) return { thinks: [2_000], text: "The three faults." };
    if (last.includes("little time or money left")) return { thinks: [60_000], text: "The three faults, thought about for long." };
    return n < 4 ? { thinks: [1_500], calls: [{ command: print(n, 100) }] } : { thinks: [2_000], calls: Array.from({ length: n === 4 ? 6 : 1 }, (_, i) => ({ command: print(i, 1_390) })) };
  }, { cents: 171, repository });
  const how = JSON.stringify({ outcome, printed, said, refusals: provider.refusals, calls: provider.paid.map(({ asked, usage }) => [asked.max_tokens, asked.output_config?.effort, usage]) });
  expect(outcome, how).toMatchObject({ ok: true, answer: "The three faults." });
  expect(provider.refusals, how).toEqual([]);
  expect((outcome as { costUsd?: number }).costUsd ?? 0).toBeLessThanOrEqual(1.71);
  expect(said.some(line => /printed 6\d{5} characters at once/.test(line)), how).toBe(true);
  expect(provider.paid[0]!.body).toContain("The job's money pays for about 190 KB of reading in all.");
  // The program knows nothing of what was left out, or that its last answer came in two parts.
  expect(provider.paid.at(-1)!.asked.tool_choice).toEqual({ type: "none" });
  if (process.env.AGENC_SHOW) console.log(how);
}, 120_000);
