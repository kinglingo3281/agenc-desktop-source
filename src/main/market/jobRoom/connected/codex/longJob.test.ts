import { createHash } from "node:crypto";
import { mkdtemp, open, rm, writeFile, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../../tests/fixtures/room-agent/claim.js";
import { reviewedModels } from "../../../../../shared/paidModels.js";
import { gatewayHost } from "../../acp/profiles.js";
import { monotonicMs } from "../../claimClock.js";
import { runInRoom, type RoomResult } from "../../room.js";
import { responsesProvider, type Script } from "../../testProviders.js";
import { MODEL_DISK } from "../channel.js";
import { runRoomAgent } from "../run.js";

vi.mock("../../room.js", async original => ({ ...await original<typeof import("../../room.js")>(), runInRoom: vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

// The room's side of the model channel (connected/channel.ts): a request in the first slot, the answer in the second.
const BLOCK = 4096, REPLY = BLOCK + 1024 * 1024;
async function exchange(disk: FileHandle, sequence: number, value: unknown): Promise<Record<string, any>> {
  const data = Buffer.from(JSON.stringify(value)), header = Buffer.alloc(8);
  await disk.write(data, 0, data.length, BLOCK);
  header.writeUInt32LE(sequence, 0);
  header.writeUInt32LE(data.length, 4);
  await disk.write(header, 0, 8, 0);
  for (let tries = 0; tries < 1_000; tries++) {
    await disk.read(header, 0, 8, REPLY);
    if (header.readUInt32LE(0) === sequence) {
      const reply = Buffer.alloc(header.readUInt32LE(4));
      await disk.read(reply, 0, reply.length, REPLY + BLOCK);
      return JSON.parse(reply.toString("utf8"));
    }
    await delay(5);
  }
  throw new Error("The host never answered.");
}

const KEY = "fake-openai-key-only-for-tests-0123456789", model = reviewedModels.openai[1];

/** One Codex job. The model asks for these commands, and each prints as much as the room's Codex hands on. */
async function job(script: Script) {
  const root = await mkdtemp(join(tmpdir(), "codex-long-")), file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const provider = responsesProvider("codex-api", model, KEY, script, { url: "https://api.openai.com/v1/responses", counts: true, parallel: true });
  vi.stubGlobal("fetch", provider.send);
  const ran: string[] = [], weights: number[] = [];
  vi.mocked(runInRoom).mockImplementation(async (room): Promise<RoomResult> => {
    const disk = await open(join(room.dir, MODEL_DISK), "r+"), input: any[] = [{ type: "message", role: "user", content: [{ type: "input_text", text: "Review it." }] }];
    let sequence = 0;
    try {
      while (true) {
        const body = { model: "gpt-5.4-mini", stream: true, store: false, input };
        weights.push(Buffer.byteLength(JSON.stringify(body)));
        const reply = await exchange(disk, ++sequence, { method: "POST", host: gatewayHost, path: "/v1/responses", authorization: "Bearer room-placeholder", body });
        if (reply.status !== 200) return { output: "", exitCode: 1, timedOut: false, truncated: false, failure: null, ms: 1 };
        const items = (reply.body as string).split("\n").filter(line => line.startsWith("data: ")).map(line => JSON.parse(line.slice(6))).filter(event => event.type === "response.output_item.done").map(event => event.item);
        input.push(...items);
        const call = items.find(item => item.type === "function_call");
        if (!call) return { output: JSON.stringify({ answer: items.at(-1).content[0].text }), exitCode: 0, timedOut: false, truncated: false, failure: null, ms: 1 };
        // As guest/agent/codex.py: the host's vote carries the command that runs, and 8 KB of its output go back.
        const vote = await exchange(disk, ++sequence, { permission: "Bash", input: JSON.parse(call.arguments) });
        ran.push(vote.updatedInput.command);
        input.push({ type: "function_call_output", call_id: call.call_id, output: vote.updatedInput.command.startsWith("echo") ? vote.updatedInput.command : "x".repeat(8192) });
      }
    } finally { await disk.close(); }
  });
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 60, assetsDir: root, env: {}, request: "Review it.", payCents: 9_000,
      claimSpend: roomClaim(join(root, "wallet"), 9_000, 9_000, "codex-api"), outboxDir: null, filesPrefix: null, log: () => {},
      roomAgent: { id: "codex-api", token: KEY, choice: { model, effort: "high" } } }, KEY, { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 60_000);
    return { outcome, ran, weights, refusals: provider.refusals };
  } finally { await rm(root, { recursive: true, force: true }); }
}

it("tells the model in time that the conversation is as long as Codex's room takes", async () => {
  // Every step writes 24 KB and reads 8 KB.
  const steps = Array.from({ length: 16 }, (_, i) => ["cat > /work/part-" + i + " <<'END'\n" + "y".repeat(24 * 1024) + "\nEND"]);
  const { outcome, ran, weights, refusals } = await job([...steps, "The review."]);
  expect(refusals).toEqual([]);
  expect(outcome).toMatchObject({ ok: true, answer: "The review." });
  expect(Math.max(...weights)).toBeLessThanOrEqual(512 * 1024);
  // 13 steps fill 416 KB. The commands after them are not run, and say why.
  expect(ran.slice(0, 13).some(command => command.startsWith("echo"))).toBe(false);
  expect(ran.slice(13)).toEqual(Array.from({ length: 3 }, () => expect.stringContaining("Give your final answer now")));
});

it("tells the model why a command of more than 32 KB is not run", async () => {
  const { outcome, ran } = await job([["cat > /work/page.html <<'END'\n" + "y".repeat(40 * 1024) + "\nEND"], "Done."]);
  expect(outcome).toMatchObject({ ok: true, answer: "Done." });
  expect(ran).toEqual([expect.stringContaining("not run: it is longer than 32 KB")]);
});
