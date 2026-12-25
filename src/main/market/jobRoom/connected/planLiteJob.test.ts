/**
 * A ChatGPT plan job on a Lite model, end to end on this computer: the job program's own run (`runRoomAgent`), its model
 * channel and its proxy, with a stand-in for the room's side of the channel (what guest/agent/codex.py and the room's
 * Codex send through it) and a stand-in for the plan's route answering with the Lite fixtures, sent with no content
 * type as 0.1.23's mainnet test request was (tests/fixtures/codex-room/lite-answer-*.sse). Nothing leaves this computer.
 */
import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { startingModels } from "../../../../shared/paidModels.js";
import { eventsWire, liteWire } from "../../../../../tests/fixtures/codex-room/provider.js";
import { instructionsItem, planToken, roomEvents, roomRequest } from "../../../../../tests/fixtures/codex-room/liteRoom.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { monotonicMs } from "../claimClock.js";
import { runInRoom, type RoomResult } from "../room.js";
import { MODEL_DISK } from "./channel.js";
import { runRoomAgent } from "./run.js";
import { LITE_HEADER } from "./codex/wire.js";

vi.mock("../room.js", async (original) => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// The room's side of the model channel (connected/channel.ts): a request in the first slot, the answer in the second.
const BLOCK = 4096, REPLY = BLOCK + 1024 * 1024;
async function exchange(disk: FileHandle, sequence: number, value: unknown): Promise<{ status: number; body: string } & Record<string, unknown>> {
  const data = Buffer.from(JSON.stringify(value));
  await disk.write(data, 0, data.length, BLOCK);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(sequence, 0);
  header.writeUInt32LE(data.length, 4);
  await disk.write(header, 0, 8, 0);
  for (let tries = 0; tries < 1000; tries++) {
    await disk.read(header, 0, 8, REPLY);
    if (header.readUInt32LE(0) === sequence) {
      const reply = Buffer.alloc(header.readUInt32LE(4));
      await disk.read(reply, 0, reply.length, REPLY + BLOCK);
      return JSON.parse(reply.toString("utf8"));
    }
    await delay(10);
  }
  throw new Error("The host never answered.");
}

/**
 * The room's Codex in one turn, as it goes through the channel: a model request with its history, the host's yes to
 * each room_shell command it runs (the command's output is empty here), and the turn's last message as the answer once
 * an answer ends the turn. A refused model request ends the turn without an answer, as the room's Codex then exits 1.
 */
async function guest(room: { dir: string }, command: string): Promise<RoomResult> {
  const prompt = JSON.parse(Buffer.from(command.replace(/^agent-job /, ""), "base64").toString("utf8")) as string;
  const disk = await open(join(room.dir, MODEL_DISK), "r+");
  let sequence = 0, item = 0;
  const history: object[] = [instructionsItem, { type: "message", id: "msg_00000000-0305-7a72-b587-01a1adb650b1", role: "user",
    content: [{ type: "input_text", text: prompt }] }];
  const ended = (answer: string | null, exitCode: number): RoomResult =>
    ({ output: answer === null ? "" : JSON.stringify({ answer }), exitCode, timedOut: false, truncated: false, failure: null, ms: 1 });
  try {
    while (true) {
      const reply = await exchange(disk, ++sequence, roomRequest(history));
      if (reply.status !== 200) return ended(null, 1);
      const events = roomEvents(reply.body);
      const items = events.filter((event) => event.type === "response.output_item.done").map((event) => event.item as Record<string, unknown>);
      const end = events.at(-1)!.response as { end_turn?: boolean };
      for (const done of items) {
        item++;
        if (done.type === "message") history.push({ type: "message", role: "assistant", id: done.id, ...(done.phase ? { phase: done.phase } : {}),
          content: (done.content as { text: string }[]).map((part) => ({ type: "output_text", text: part.text })) });
        else {
          const vote = await exchange(disk, ++sequence, { permission: "Bash", input: JSON.parse(done.arguments as string) });
          if (vote.behavior !== "allow") return ended(null, 1);
          history.push({ type: "function_call", id: done.id, name: "room_shell", arguments: done.arguments, call_id: done.call_id },
            { type: "function_call_output", call_id: done.call_id, output: "" });
        }
      }
      const last = items.at(-1)!;
      if (last.type === "message" && end.end_turn !== false) {
        const text = (last.content as { text: string }[]).map((part) => part.text).join("");
        return ended(text, 0);
      }
      if (item > 20) return ended(null, 1);
    }
  } finally {
    await disk.close();
  }
}

async function planJob(answers: (() => Response)[]) {
  const root = await mkdtemp(join(tmpdir(), "plan-lite-job-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    return answers.shift()!();
  }));
  vi.mocked(runInRoom).mockImplementation(async (room, command) => guest(room, command));
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 60, assetsDir: root, env: {},
      request: "Write a welcome file.", payCents: 23, claimSpend: roomClaim(join(root, "wallet"), 23, 23, "codex-plan"), outboxDir: null,
      filesPrefix: null, log: () => {}, roomAgent: { id: "codex-plan", token: planToken, choice: startingModels["codex-plan"] } },
    planToken, { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 60_000);
    return { outcome, sent };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// GPT-6 Luna: 0.10 and 0.50 dollars for a million tokens, and a tenth more for a region.
const cost = (input: number, output: number) => Math.ceil((input * 1_000 + output * 5_000) * 1.1) / 1e10;

it("runs a plan job on gpt-6-luna to its answer: a note and a room_shell call, then the answer, each read as Codex reads it", async () => {
  const { outcome, sent } = await planJob([() => liteWire("call"), () => liteWire("message")]);
  expect(outcome).toEqual({ ok: true, answer: "ready", costUsd: expect.any(Number), files: 0, commands: 1, pictures: 0 });
  expect((outcome as { costUsd: number }).costUsd).toBeCloseTo(cost(1690, 64) + cost(1210, 18), 12);
  // Both calls went to the plan's official route, as Lite requests for the checked model, with the stand-in login.
  expect(sent.map(({ url, headers, body }) => [url, headers[LITE_HEADER], headers["x-codex-routing-hint"], headers.authorization, body.model]))
    .toEqual(Array(2).fill(["https://chatgpt.com/backend-api/codex/responses", "true", "model=gpt-6-luna", "Bearer " + planToken, "gpt-6-luna"]));
  // The second carried the model's own items back under the provider's ids, which the room never saw.
  expect((sent[1]!.body.input as { id?: string }[]).map((item) => item.id).filter((id) => id?.startsWith("rs_") || id?.includes("fixture")))
    .toEqual(["rs_fixture_2", "msg_fixture_2", "fc_fixture_1"]);
});

it("ends a plan job whose answer the room still cannot read with what kind of answer came back", async () => {
  const { outcome, sent } = await planJob([() => eventsWire([{ type: "response.created", response: { id: "r" } }, { type: "response.in_progress" }])]);
  expect(sent).toHaveLength(1);
  expect(outcome).toEqual({ ok: false, reason: "The job room could not complete a model request within its limits. ChatGPT's answer ended " +
    "before it finished (no content type, 2 events [created, in_progress], no items)." });
});
