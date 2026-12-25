/**
 * A Claude Code job end to end on this computer: the job program's own run (`runRoomAgent`), its model channel and its
 * proxy, with a stand-in for the room's side of the channel (what guest/agent/run.py and the pinned Claude Code send) and
 * the strict stand-in for the provider (tests/fixtures/room-agent/claude-provider.ts). Nothing leaves this computer.
 */
import { createHash } from "node:crypto";
import { mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { claudeProvider, type Turn } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { claudeRoom } from "../../../../../tests/fixtures/room-agent/claude-room.js";
import { reviewedModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { monotonicMs } from "../claimClock.js";
import { MAX_SESSION_SECS, runInRoom, type RoomResult } from "../room.js";
import { MODEL_DISK, MODEL_SLOT } from "./channel.js";
import { noDeliveryLine, plainJobFailure, ROOM_TOO_SMALL } from "../../jobFailure.js";
import { runRoomAgent } from "./run.js";

vi.mock("../room.js", async (original) => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const login = "fake-host-only-claude-login";
const opusMax: PaidModelChoice = { model: reviewedModels.anthropic.find(row => row.id === "claude-opus-5-6")!, effort: "max" };
const BLOCK = 4096, REPLY = BLOCK + MODEL_SLOT;

/** The room: one print session of Claude Code, whose tool results are the commands it was allowed to run. */
async function guest(dir: string, command: string, result: (ran: string) => string): Promise<RoomResult> {
  const prompt = JSON.parse(Buffer.from(command.replace(/^agent-job /, ""), "base64").toString("utf8")) as string;
  const disk = await open(join(dir, MODEL_DISK), "r+");
  let sequence = 0;
  const exchange = async <T>(value: unknown): Promise<T> => {
    const data = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(8);
    await disk.write(data, 0, data.length, BLOCK);
    header.writeUInt32LE(++sequence, 0);
    header.writeUInt32LE(data.length, 4);
    await disk.write(header, 0, 8, 0);
    for (let tries = 0; tries < 3000; tries++) {
      await disk.read(header, 0, 8, REPLY);
      if (header.readUInt32LE(0) !== sequence) { await delay(5); continue; }
      const reply = Buffer.alloc(header.readUInt32LE(4));
      await disk.read(reply, 0, reply.length, REPLY + BLOCK);
      return JSON.parse(reply.toString("utf8")) as T;
    }
    throw new Error("The host never answered.");
  };
  const ended = (answer: string | null): RoomResult =>
    ({ output: answer === null ? "" : JSON.stringify({ answer }), exitCode: answer === null ? 1 : 0, timedOut: false, truncated: false, failure: null, ms: 1 });
  const room = claudeRoom({ request: v => exchange<{ status: number; body: string }>(v) }, prompt);
  let declined = 0;
  try {
    for (let turn = 0; turn < 40; turn++) {
      const answer = await room.ask();
      if (answer.status === 400 && answer.error.includes("prompt is too long")) {
        // Claude Code asks for a summary of all but its last turn, and goes on from it with that turn.
        const history = room.messages, kept = history.slice(-2);
        room.rewrite([...history.slice(0, -3), { ...history.at(-3)!, content: [...history.at(-3)!.content, { type: "text", text: "CRITICAL: Respond with TEXT ONLY. Do NOT call any tools. Write a summary." }] }], "5cb");
        const summary = await room.ask();
        room.rewrite([{ role: "user", content: [{ type: "text", text: "This session is being continued. " + String(summary.content[0]!.text) }] }, ...kept]);
        continue;
      }
      if (answer.status !== 200 || (answer.stop === "refusal" && ++declined > 1)) return ended(null);
      for (const call of answer.content.filter(b => b.type === "tool_use")) {
        const vote = await exchange<{ behavior: string }>({ permission: call.name, input: call.input });
        if (vote.behavior !== "allow") return ended(null);
      }
      room.take(answer, result);
      if (answer.stop === "end_turn" && answer.content.length > 0) return ended(answer.content.map(b => String(b.text)).join(""));
    }
    return ended(null);
  } finally {
    await disk.close();
  }
}

async function claudeJob(turns: (call: number) => Turn, { cents = 1500, seconds = 7000, choice = opusMax as PaidModelChoice | null, request = "Review this code.", result = (ran: string) => "ran " + ran, log = (_line: string) => {}, claim = undefined as { folder: string; budget: number } | undefined } = {}) {
  const root = await mkdtemp(join(tmpdir(), "claude-job-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const provider = claudeProvider((_asked, call) => turns(call), { login });
  vi.stubGlobal("fetch", provider.send);
  vi.mocked(runInRoom).mockImplementation(async (room, command) => guest(room.dir, command, result));
  const claimSpend = claim ? roomClaim(claim.folder, cents, claim.budget) : roomClaim(join(root, "wallet"), cents);
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds, assetsDir: root, env: {},
      request, payCents: cents, claimSpend, outboxDir: null, filesPrefix: null, log,
      roomAgent: { id: "claude-code", token: login, ...(choice && { choice }) } }, login, { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + seconds * 1000);
    return { outcome, provider, receipt: JSON.parse(await readFile(claimSpend.receipt, "utf8").catch(() => "{}")) as { costUsd?: number | null } };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("does a job with the model and effort the seller chose, over five tool turns, in one session of its whole time", async () => {
  const { outcome, provider, receipt } = await claudeJob(n => n <= 5 ? { thinks: [9_000], calls: [{ command: "step " + n }] } : { thinks: [1_000], text: "The review." });
  expect(outcome).toEqual({ ok: true, answer: "The review.", costUsd: expect.any(Number), files: 0, commands: 5, pictures: 0 });
  expect(provider.refusals).toEqual([]);
  expect(provider.paid).toHaveLength(6);
  for (const { asked } of provider.paid) expect(asked).toMatchObject({ model: "claude-opus-5-6", max_tokens: 128_000, output_config: { effort: "max" } });
  expect(provider.paid.at(-1)!.thinking).toBe(5);
  expect(receipt.costUsd).toBe((outcome as { costUsd: number }).costUsd);
  // The whole session is one command of the room. It was cut at 15 minutes.
  expect(vi.mocked(runInRoom).mock.calls[0]![2]).toBeGreaterThan(6900);
  expect(vi.mocked(runInRoom).mock.calls[0]![2]).toBeLessThanOrEqual(MAX_SESSION_SECS);
});

it("does a job of a seller who chose nothing with the model it starts with", async () => {
  const { outcome, provider } = await claudeJob(() => ({ text: "Done." }), { cents: 20, choice: null });
  expect(outcome).toMatchObject({ ok: true, answer: "Done." });
  expect(provider.paid[0]!.asked).toMatchObject({ model: "claude-haiku-4-5-20251001" });
  expect(provider.paid[0]!.asked).not.toHaveProperty("thinking");
});

it("tells Claude Code in time that a room of version 5 carries no more, and goes on from its summary", async () => {
  // Each result is 40,000 characters. The room's gateway stops a request at 512 KB, and the job with it.
  const lines: string[] = [];
  const { outcome, provider } = await claudeJob(n => n === 11 ? { thinks: [400], text: "<summary>Ten parts were read.</summary>" } : n <= 14 ? { thinks: [900], calls: [{ command: "read " + n }] } : { text: "All read." },
    { cents: 5000, result: ran => ran + " " + "x".repeat(40_000), log: line => lines.push(line) });
  expect(outcome).toMatchObject({ ok: true, answer: "All read." });
  expect(provider.refusals).toEqual([]);
  // The summary is asked for with the thinking of all turns but the last. The conversation after it starts without any.
  expect(provider.paid.map(p => p.thinking)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 9, 0, 1, 2, 3]);
  for (const { body } of provider.paid) expect(Buffer.byteLength(body)).toBeLessThan(512 * 1024);
  expect(lines).toEqual(["Claude Code's history was shortened: the room on this computer carries 512 KB at once"]);
});

it("says plainly that a job's text needs the new room, before anything is asked or paid", async () => {
  const { outcome, provider } = await claudeJob(() => ({ text: "Done." }), { request: "x".repeat(400_000) });
  expect(outcome).toEqual({ ok: false, reason: ROOM_TOO_SMALL });
  expect(provider.calls).toBe(0);
  expect(plainJobFailure([noDeliveryLine(ROOM_TOO_SMALL)])).toBe("This job is too long for the Claude Code room on this computer. Download the new room in Settings > Market.");
  expect(noDeliveryLine(ROOM_TOO_SMALL)).toContain(ROOM_TOO_SMALL);
});

it("says why when Claude declines a job, and keeps what it did cost", async () => {
  const { outcome, provider, receipt } = await claudeJob(() => ({ stop: "refusal" }));
  expect(outcome).toEqual({ ok: false, reason: "The job room could not complete a model request within its limits. Claude declined this job." });
  // Claude Code asks once more with a note of its own.
  expect(provider.paid).toHaveLength(2);
  expect(receipt.costUsd).toBeGreaterThan(0);
});

it("goes through an overload, a silence and a broken answer in the middle of a job, and pays for each call once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const calls = Array.from({ length: 4 }, (_, i) => ({ thinks: [4_000], calls: [{ command: "step " + (i + 1) }] }));
  const turns: Turn[] = [calls[0]!, { status: 529, type: "overloaded_error", headers: { "retry-after": "0" } }, calls[1]!, { thinks: [4_000], breaks: { after: 4, how: "silence" } }, calls[2]!,
    { thinks: [4_000], text: "Half of the", breaks: { after: 6, how: "cut" } }, calls[3]!, { status: 429, type: "rate_limit_error", headers: { "retry-after": "0" } }, { thinks: [900], text: "The review." }];
  const working = claudeJob(n => { if (n === 4) setImmediate(() => void vi.advanceTimersByTimeAsync(6 * 60_000)); return turns[n - 1]!; }, { cents: 2500 });
  const { outcome, provider, receipt } = await working;
  expect(outcome).toMatchObject({ ok: true, answer: "The review.", commands: 4 });
  expect(provider.calls).toBe(9);
  expect(provider.refusals).toEqual(["529 overloaded_error", "429 rate_limit_error"]);
  // The two answers that never ended are in the stand-in's list too: they may have been billed. Each keeps its held sum.
  expect(provider.paid.map(p => p.thinking)).toEqual([0, 1, 2, 2, 3, 3, 4]);
  const held = 2 * 128_000 * 22 / 1e6;
  expect(receipt.costUsd).toBeGreaterThan(held);
  expect(receipt.costUsd).toBeLessThan(held + 1.2);
}, 20_000);

it("does a round of changes the buyer asked for as a conversation of its own, on what the claim has left", async () => {
  const folder = await mkdtemp(join(tmpdir(), "claude-claim-"));
  try {
    const first = await claudeJob(n => n <= 2 ? { thinks: [3_000], calls: [{ command: "step " + n }] } : { thinks: [500], text: "Version one." }, { cents: 1000, claim: { folder, budget: 2000 } });
    const second = await claudeJob(n => n === 1 ? { thinks: [3_000], calls: [{ command: "change it" }] } : { text: "Version two." }, { cents: 1000, claim: { folder, budget: 2000 },
      request: "Review this code.\n\nThe buyer looked at your delivery and asks for changes: Name the file of each finding." });
    expect([first.outcome, second.outcome]).toMatchObject([{ ok: true, answer: "Version one." }, { ok: true, answer: "Version two." }]);
    expect(second.provider.paid.map(p => p.thinking)).toEqual([0, 1]);
    expect(JSON.stringify(second.provider.paid[0]!.asked.messages)).toContain("asks for changes");
    expect(second.provider.refusals).toEqual([]);
    expect(first.receipt.costUsd! + second.receipt.costUsd!).toBeLessThan(20);
    // The claim is used up: no third round on it.
    const third = await claudeJob(() => ({ text: "Version three." }), { cents: 1000, claim: { folder, budget: 2000 } });
    expect(third.outcome).toMatchObject({ ok: false });
    expect(third.provider.calls).toBe(0);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

it("ends in the middle when the money does, says so, and never spends more than the job had", async () => {
  const { outcome, provider, receipt } = await claudeJob(n => ({ thinks: [35_000], calls: [{ command: "step " + n }] }), { cents: 600 });
  expect(outcome).toEqual({ ok: false, reason: "The job room could not complete a model request within its limits. The next model call does not fit the job's allowance." });
  expect(provider.calls).toBeGreaterThan(2);
  expect(receipt.costUsd).toBeGreaterThan(3);
  expect(receipt.costUsd).toBeLessThanOrEqual(6);
});
