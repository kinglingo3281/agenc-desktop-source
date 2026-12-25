import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { modelsFor, startingModels } from "../../../../shared/paidModels.js";
import type { AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { monotonicMs } from "../claimClock.js";
import { MODEL_DISK } from "../connected/channel.js";
import { runRoomAgent } from "../connected/run.js";
import { runInRoom, type RoomResult } from "../room.js";
import { acpProfiles, chatPath, gatewayHost } from "./profiles.js";

vi.mock("../room.js", async original => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// The room's side of the model channel (connected/channel.ts): a request in the first slot, the answer in the second.
const BLOCK = 4096, REPLY = BLOCK + 1024 * 1024;
async function exchange(disk: FileHandle, sequence: number, value: unknown): Promise<Record<string, any>> {
  const data = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(8);
  await disk.write(data, 0, data.length, BLOCK);
  header.writeUInt32LE(sequence, 0);
  header.writeUInt32LE(data.length, 4);
  await disk.write(header, 0, 8, 0);
  for (let tries = 0; tries < 500; tries++) {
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

/** As agent/background_review.py of the pinned Hermes begins it. */
const REVIEW = "Review the conversation above and update the skill library. Be ACTIVE — most sessions produce at least one skill update, even if small.";
const TITLE = [{ role: "system", content: "You name chat sessions." }, { role: "user", content: "Write a note." }];
type Late = { readonly messages: (asked: object[], answer: string) => object[]; readonly tools: boolean };
const review: Late = { messages: (asked, answer) => [...asked, { role: "assistant", content: answer }, { role: "user", content: REVIEW }], tools: true };
const title: Late = { messages: () => TITLE, tools: false };

/** One job whose agent asks for something more when its answer is out: before it says that its turn is over, or after. */
async function job(id: AcpRoomAgent & ("grok" | "hermes"), late: Late, when: "before" | "after") {
  const root = await mkdtemp(join(tmpdir(), "after-answer-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const model = id === "grok" ? modelsFor("grok")[0]! : startingModels.hermes.model;
  const send = vi.fn(async () => new Response(["The note is written.", null].map(content => "data: " + JSON.stringify({ model: model.id, choices: [{ index: 0, delta: content === null ? {} : { role: "assistant", content },
    finish_reason: content === null ? "stop" : null }], ...(content === null && { usage: { prompt_tokens: 30, completion_tokens: 5, total_tokens: 35 } }) }) + "\n\n").join("") + "data: [DONE]\n\n",
  { headers: { "content-type": "text/event-stream" } }));
  vi.stubGlobal("fetch", send);
  let more: Record<string, any> = {};
  vi.mocked(runInRoom).mockImplementation(async (room): Promise<RoomResult> => {
    const disk = await open(join(room.dir, MODEL_DISK), "r+");
    let sequence = 0;
    const acp = (message: object) => exchange(disk, ++sequence, { acp: "message", message: { jsonrpc: "2.0", ...message } });
    const ask = (messages: object[], tools = true) => exchange(disk, ++sequence, { method: "POST", host: gatewayHost, path: chatPath, authorization: "Bearer room-placeholder",
      body: { model: acpProfiles[id].guest, messages, stream: true, ...(tools && { tools: [{ type: "function", function: { name: acpProfiles[id].tool, parameters: {} } }] }) } });
    try {
      await exchange(disk, ++sequence, { acp: "start" });
      await acp({ id: 1, result: { protocolVersion: 1 } });
      const turn = await acp({ id: 2, result: { sessionId: "s" } });
      const messages = [{ role: "user", content: turn.send.params.prompt[0].text }];
      const answer = (await ask(messages)).body.match(/"content":"([^"]+)"/)[1];
      await acp({ method: "session/update", params: { sessionId: "s", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: answer } } } });
      const further = async () => { more = await ask(late.messages(messages, answer), late.tools); };
      if (when === "before") await further();
      const { done } = await acp({ id: 3, result: { stopReason: "end_turn" } });
      if (when === "after") await further();
      return { output: '{"complete":true}', exitCode: done ? 0 : 1, timedOut: false, truncated: false, failure: null, ms: 1 };
    } finally { await disk.close(); }
  });
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 60, assetsDir: root, env: {}, request: "Write a note.", payCents: 500,
      claimSpend: roomClaim(join(root, "wallet"), 500, 500, id), outboxDir: null, filesPrefix: null, log: () => {},
      roomAgent: { id, token: "stand-in-login-0123456789", choice: { model, ...(id === "grok" && { effort: "low" as const }) } } },
    "stand-in-login-0123456789", { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 60_000);
    return { outcome, more, asked: send.mock.calls.length };
  } finally { await rm(root, { recursive: true, force: true }); }
}
const delivered = { ok: true, answer: "The note is written.", costUsd: expect.any(Number), files: 0, commands: 0, pictures: 0 };

it("answers Hermes's look back at the job itself, without the model", async () => {
  const { outcome, more, asked } = await job("hermes", review, "before");
  expect(outcome).toEqual(delivered);
  expect(more).toMatchObject({ status: 200, type: "text/event-stream", body: expect.stringContaining("Nothing to save.") });
  expect(asked).toBe(1);
});

it.each([["hermes", review], ["hermes", title], ["grok", title]] as const)("keeps a finished job when %s asks for more after its last word", async (id, late) => {
  const { outcome, more, asked } = await job(id, late, "after");
  expect(outcome).toEqual(delivered);
  expect(more.status).toBe(403);
  expect(asked).toBe(1);
});

it("lets the model answer the same words of anybody else", async () => {
  // Another agent that goes on after an answer goes on with the job.
  const { outcome, asked } = await job("grok", review, "before");
  expect(outcome).toEqual(delivered);
  expect(asked).toBe(2);
});
