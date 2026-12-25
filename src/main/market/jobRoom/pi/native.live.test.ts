import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { PiRoomAgent } from "../../../../shared/piRoomAgents.js";
import { checkPiCapture } from "../../../../../tests/fixtures/room-pi/capture.mjs";
import { extractCapture } from "../../../../../tests/fixtures/room-acp/capture.mjs";
import { README, repositoryArchive, toldCommands } from "../../../../../tests/fixtures/repository/archive.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { answerStream } from "../../../../../tests/fixtures/room-agent/claude-provider.js";
import { monotonicMs } from "../claimClock.js";
import { runRoomAgent } from "../connected/run.js";
import { leftBehind } from "../files.js";
import { repositoryNote } from "../repository.js";
import { loadRoomAssets, readyRoomHost } from "../room.js";
import { object } from "../acp/profiles.js";
import { startingModels } from "../../../../shared/paidModels.js";
import { piPins } from "./images.js";
import { piProfiles } from "./profiles.js";

const mock = vi.hoisted(() => ({ send: vi.fn<typeof fetch>(), trace: [] as unknown[], capture: "" }));
vi.mock("../connected/upstream.js", async original => ({ ...await original<object>(), providerFetch: mock.send }));
vi.mock("../connected/channel.js", async (original) => {
  const base = await original<typeof import("../connected/channel.js")>();
  return {
    ...base,
    openModelChannel: ((dir, handle, stop) =>
      base.openModelChannel(
        dir,
        async (v) => {
          const reply = await handle(v);
          const msg = object(v) && object(v.message) ? v.message : {};
          const body = object(v) && object(v.body) ? v.body : {};
          mock.trace.push({
            type: msg.type,
            command: msg.command,
            event: msg.method,
            fields: Object.keys(body),
            stop: object(reply) && reply.stop,
            status: object(reply) && reply.status,
            tool: msg.toolName,
            reason: object(msg.message) && msg.message.stopReason,
          });
          return reply;
        },
        stop,
      )) satisfies typeof base.openModelChannel,
  };
});
vi.mock("../room.js", async (original) => {
  const base = await original<typeof import("../room.js")>();
  return {
    ...base,
    runInRoom: (async (...args) => {
      const result = await base.runInRoom(...args);
      if (mock.capture && args[1] === "pi-job" && result.exitCode === 0)
        extractCapture(args[0].dir, join(mock.capture, "guest.json.z"));
      return result;
    }) satisfies typeof base.runInRoom,
  };
});

const image = process.env.AGENC_PI_NATIVE;
const evidence = process.env.AGENC_PI_CAPTURE;
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
// On a Mac the room runs in vfkit: AGENC_VFKIT names the pinned vfkit.
const macHost = () => readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});

async function job(id: PiRoomAgent, file: boolean) {
  const root = await mkdtemp(join(tmpdir(), "pi-room-"));
  const credential =
    (id === "pi-anthropic" ? "sk-ant-api03-fake-" : "fake-") + randomBytes(32).toString("hex");
  const answer = "Your neighbourhood note is ready.";
  const note = "Welcome to the neighbourhood.";
  const outbox = file ? join(root, "out") : null;
  const repository = repositoryArchive(), { unpack, commit } = toldCommands(repositoryNote(repository, "/inbox"));
  let calls = 0;
  mock.trace.length = 0;
  mock.capture = evidence ? join(evidence, file ? id + "-file" : id) : "";
  mock.send.mockImplementation(async (url, init) => {
    const headers = new Headers(init?.headers);
    expect(id === "pi-anthropic" ? headers.get("x-api-key") : headers.get("authorization")?.replace(/^Bearer /, "")).toBe(credential);
    expect(init?.redirect).toBe("error");
    const data = JSON.parse(String(init?.body));
    expect(data.model).toBe(startingModels[id].model.id);
    if (String(url) === piProfiles[id].url + (id === "pi-openai" ? "/input_tokens" : "/count_tokens"))
      return Response.json({ object: "response.input_tokens", input_tokens: 320 });
    expect(String(url)).toBe(piProfiles[id].url);
    expect(data.stream).toBe(true);
    const tools = data.tools?.map((t: { name: string; function: { name: string } }) =>
      id === "pi-openai" || id === "pi-anthropic" ? t.name : t.function.name,
    );
    expect(tools).toEqual(["room_bash"]);
    const command = file && calls === 0;
    if (calls === 1) for (const read of [README.trim(), repository.commit]) expect(String(init?.body)).toContain(read);
    calls++;
    const args = JSON.stringify({
      command:
        "mkdir -p /work/outbox && printf '%s' 'Welcome to the neighbourhood.' > /work/outbox/welcome.txt && touch /work/outbox/index.html" +
        ` && ${unpack} && cat /work/repository/README.md && ${commit}`,
    });
    if (id === "pi-anthropic")
      return new Response(answerStream({ type: "message", role: "assistant", model: data.model, stop_reason: command ? "tool_use" : "end_turn",
        content: [command ? { type: "tool_use", id: "toolu_test", name: "room_bash", input: JSON.parse(args) } : { type: "text", text: answer }], usage: { input_tokens: 320, output_tokens: 20 } }));
    if (id === "pi-openai")
      return Response.json({
        model: data.model,
        status: "completed",
        output: [
          command
            ? { type: "function_call", call_id: "call_test", name: "room_bash", arguments: args, status: "completed" }
            : {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: answer }],
                status: "completed",
              },
        ],
        usage: { input_tokens: 320, output_tokens: 20, total_tokens: 340 },
      });
    return Response.json({
      model: data.model,
      choices: [
        {
          finish_reason: command ? "tool_calls" : "stop",
          message: command
            ? {
                role: "assistant",
                content: null,
                tool_calls: [
                  { id: "test", type: "function", function: { name: "room_bash", arguments: args } },
                ],
              }
            : { role: "assistant", content: answer },
        },
      ],
      usage: { prompt_tokens: 320, completion_tokens: 20, total_tokens: 340 },
    });
  });
  try {
    if (mock.capture) await mkdir(mock.capture, { recursive: true });
    if (outbox) await mkdir(outbox);
    const pin = evidence ? JSON.parse(await readFile(join(image!, "manifest.json"), "utf8")) : piPins[arch];
    const assets = await loadRoomAssets(image!, arch, pin);
    const r = await runRoomAgent(
      {
        agencCommand: "room-agent",
        assetsDir: image!,
        roomDir: join(root, "room"),
        env: {},
        seconds: 150,
        roomAgent: { id, token: credential },
        request: file ? "Write welcome.txt in the outbox." : "Write a friendly greeting.",
        ...(file && { repository }),
        payCents: 150,
        claimSpend: roomClaim(root, 150, 150, id),
        outboxDir: outbox,
        filesPrefix: file ? "agenc://files/" : null,
        log: () => {},
      },
      credential,
      await macHost(),
      assets,
      monotonicMs() + 150000,
    );
    expect(r, JSON.stringify({ r, calls, trace: mock.trace.slice(-85) })).toMatchObject({
      ok: true,
      commands: file ? 1 : 0,
      files: file ? 1 : 0,
    });
    expect(r.ok && r.answer).toContain(answer + (file ? leftBehind(["index.html: kind-not-carried"]) : ""));
    expect(calls).toBe(file ? 2 : 1);
    if (outbox) expect(await readFile(join(outbox, (await readdir(outbox))[0]!), "utf8")).toBe(note);
    if (mock.capture)
      checkPiCapture(
        await readFile(join(mock.capture, "guest.json.z")),
        mock.capture,
        id,
        credential,
        answer,
        calls,
        file ? note : undefined,
      );
    expect(await readdir(join(root, "room"))).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

for (const id of Object.keys(piProfiles) as PiRoomAgent[])
  it.skipIf(!image)(id + " completes the paid RPC turn in the VM", () => job(id, false), 180000);
it.skipIf(!image)(
  "Pi gets one permission, opens the buyer's repository and exports its promised file",
  () => job("pi-openai", true),
  180000,
);
