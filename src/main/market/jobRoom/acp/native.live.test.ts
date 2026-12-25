import { createHash } from "node:crypto";
import { splitDelivery } from "../../../../vendor/agenc-wallet/delivery-files.js";
import { readDshKey } from "../../hostLogin/ownKeys.js";
import { marketJobRoomsDir } from "../../marketRooms.js";
import { paidAgentStore } from "../../paidAgent.js";
import { verifyRoomProvider } from "../../verifyRoomProvider.js";
import { dshMarketBridge } from "./dshJob.js";
import { standinKey } from "../../../../../tests/fixtures/room-acp/standin-key.mjs";
import { monotonicMs } from "../claimClock.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import type { AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { checkCapture, extractCapture } from "../../../../../tests/fixtures/room-acp/capture.mjs";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { loadRoomAssets, readyRoomHost } from "../room.js";
import { runJob, type JobOptions } from "../job.js";
import { runRoomAgent } from "../connected/run.js";
import { acpPins, dshPins } from "./images.js";
import { startingModels } from "../../../../shared/paidModels.js";
import { providerApi } from "./providerApi.js";
import { acpFirstCallPrices, acpProfiles, isGoogleAgent, object } from "./profiles.js";

const transport = vi.hoisted(() => ({ send: vi.fn<typeof fetch>(), trace: [] as unknown[], id: "", permissionMs: 0, forbidden: "", methods: [] as string[] }));
vi.mock("../connected/upstream.js", async original => ({ ...await original<object>(), providerFetch: transport.send }));
vi.mock("../connected/channel.js", async (original) => {
  const base = await original<typeof import("../connected/channel.js")>();
  return {
    ...base,
    openModelChannel: ((dir, handle, stop) =>
      base.openModelChannel(
        dir,
        async (v) => {
          const record = object(v) ? v : {};
          const msg = object(record.message) ? record.message : {};
          if (transport.permissionMs && msg.method === "session/request_permission" && object(msg.params) &&
              object(msg.params.toolCall) && object(msg.params.toolCall.rawInput)) {
            msg.params.toolCall.rawInput.timeout = transport.permissionMs;
          }
          const result = await handle(v);
          if (transport.forbidden) {
            if (JSON.stringify([v, result]).includes(transport.forbidden)) throw new Error("A credential crossed the room channel.");
            if (object(result) && object(result.send) && typeof result.send.method === "string") {
              transport.methods.push(result.send.method);
              if (result.send.method === "session/new")
                expect(result.send.params).toMatchObject({ cwd: "/work", mcpServers: [dshMarketBridge] });
            }
          }
          transport.trace.push({
            type: record.acp,
            method: msg.method,
            id: msg.id,
            error: object(msg.error) ? msg.error.code : undefined,
            path: record.path,
            status: object(result) ? result.status : undefined,
          });
          return result;
        },
        stop,
      )) satisfies typeof base.openModelChannel,
  };
});

const evidence = process.env.AGENC_ACP_CAPTURE;
const sharedImage = process.env.AGENC_ACP_NATIVE;
const dshImage = process.env.AGENC_DSH_NATIVE;
vi.mock("../room.js", async (original) => {
  const base = await original<typeof import("../room.js")>();
  return {
    ...base,
    runInRoom: (async (...args) => {
      const result = await base.runInRoom(...args);
      if (args[5] === "acp-export" && (result.failure || result.timedOut || result.exitCode !== 0))
        transport.trace.push({
          export: true,
          code: result.exitCode,
          timedOut: result.timedOut,
          failure: result.failure,
          ms: result.ms,
        });
      if (evidence && args[1].startsWith("acp-job ") && result.exitCode === 0) {
        const dir = join(evidence, transport.id);
        await mkdir(dir, { recursive: true });
        extractCapture(args[0].dir, join(dir, "guest.json.z"));
      }
      return result;
    }) satisfies typeof base.runInRoom,
  };
});
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
// On a Mac the room runs in vfkit: AGENC_VFKIT names the pinned vfkit.
const macHost = () => readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
// Native startup and the optional exporter share this synthetic claim deadline.
const jobSeconds = 180;
it.skipIf(!sharedImage || evidence || process.platform !== "linux")(
  "allows only the pinned process to own the gateway socket",
  () => {
    const guest = join(process.cwd(), "src/main/market/jobRoom/guest/acp/toolroom.py");
    const test = join(process.cwd(), "tests/fixtures/room-acp/gateway-peer.py");
    execFileSync(
      "bwrap",
      [
        "--unshare-net",
        "--unshare-pid",
        "--die-with-parent",
        "--ro-bind",
        "/usr",
        "/usr",
        "--symlink",
        "usr/bin",
        "/bin",
        "--symlink",
        "usr/lib",
        "/lib",
        "--symlink",
        "usr/lib64",
        "/lib64",
        "--dev",
        "/dev",
        "--proc",
        "/proc",
        "--tmpfs",
        "/tmp",
        "--ro-bind",
        guest,
        "/toolroom.py",
        "--ro-bind",
        test,
        "/check.py",
        "/usr/bin/python3",
        "-IB",
        "/check.py",
      ],
      { timeout: 10000 },
    );
  },
);
for (const id of Object.keys(acpProfiles) as AcpRoomAgent[]) {
  const image = id === "dsh" ? dshImage : sharedImage;
  it.skipIf(!image || (id === "dsh" && !!evidence))(
    id + " completes a native ACP turn inside the VM",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "native-acp-"));
      const token = standinKey();
      const answer = "Welcome to the neighbourhood, new friend!";
      const minimum = Math.ceil(acpFirstCallPrices[id].baseTicks / 100_000_000);
      const business = id === "antigravity-business";
      const grant = business
        ? "vertex." +
          Buffer.from(
            JSON.stringify({ project: "fake-test-project", access: token, expires: Date.now() + 300000 }),
          ).toString("base64url")
        : token;
      const url = providerApi(id, startingModels[id], { project: "fake-test-project" })!.url;
      transport.id = id;
      transport.forbidden = id === "dsh" ? token : "";
      transport.methods.length = 0;
      transport.trace.length = 0;
      const calls: string[] = [];
      transport.send.mockImplementation(async (input, init) => {
        const route = String(input);
        const google = isGoogleAgent(id);
        const headers = new Headers(init?.headers);
        expect(headers.get(google && !business ? "x-goog-api-key" : "authorization")).toBe(
          google && !business ? token : "Bearer " + token,
        );
        expect(init?.redirect).toBe("error");
        calls.push(route);
        expect(route).toBe(url);
        const promptBytes = Buffer.byteLength(String(init?.body));
        if (google && promptBytes > 32768) return Response.json({}, {status:413});
        return Response.json(
          google
            ? {
                modelVersion: startingModels[id].model.id,
                candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: answer }] } }],
                usageMetadata: { promptTokenCount: promptBytes, candidatesTokenCount: 10, totalTokenCount: promptBytes + 10 },
              }
            : {
                model: startingModels[id].model.id,
                choices: [{ finish_reason: "stop", message: { role: "assistant", content: answer } }],
                usage: {
                  prompt_tokens: 150,
                  completion_tokens: 10,
                  total_tokens: 160,
                  cost_in_usd_ticks: 3600000,
                },
              },
        );
      });
      try {
        const pin = evidence
          ? JSON.parse(await readFile(join(image!, "manifest.json"), "utf8"))
          : (id === "dsh" ? dshPins : acpPins)[arch];
        const assets = await loadRoomAssets(image!, arch, pin);
        const r = await runRoomAgent(
          {
            agencCommand: "room-agent",
            assetsDir: image!,
            roomDir: join(root, "room"),
            env: {},
            seconds: jobSeconds,
            roomAgent: { id, token: grant },
            request: "Write a friendly greeting.",
            payCents: minimum,
            claimSpend: roomClaim(root, minimum, minimum, id),
            outboxDir: null,
            filesPrefix: null,
            log: () => {},
          },
          grant,
          await macHost(),
          assets,
          monotonicMs() + jobSeconds * 1000,
        );
        expect(r, JSON.stringify({ r, trace: transport.trace.slice(-20) })).toMatchObject({
          ok: true,
          answer,
        });
        if (id === "dsh") expect(transport.methods).toEqual(["initialize", "session/new", "session/prompt"]);
        expect(calls.filter(called => called === url)).toHaveLength(1);
        if (evidence) {
          const dir = join(evidence, id);
          checkCapture(await readFile(join(dir, "guest.json.z")), dir, id, token, answer);
        }
        expect(await readdir(join(root, "room"))).toEqual([]);
      } finally {
        transport.forbidden = "";
        transport.permissionMs = 0;
        await rm(root, { recursive: true, force: true });
      }
    },
    (jobSeconds + 20) * 1000,
  );
}

async function practiceLogin(root: string, token: string) {
  const dshHome = join(root, "dsh");
  await mkdir(dshHome);
  const read = async () => readDshKey({ DSH_HOME: dshHome, DEEPSEEK_API_KEY: token }, root);
  const store = paidAgentStore(join(root, "seller"), {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  }, {}, { dsh: read });
  const current = await read();
  if (!current) throw new Error("No practice login.");
  await store.saveOwn("dsh", current);
  const login = await store.doorLogin();
  if (!login?.version || login.token !== token) throw new Error("Practice login refused.");
  const problem = await verifyRoomProvider(join(root, "seller"), "dsh", login.version, login.token, new AbortController().signal,
    store.freshLogin, async (url, init) => {
      expect(String(url)).toBe("https://api.deepseek.com/v1/models");
      expect(new Headers(init?.headers).get("authorization") === "Bearer " + token).toBe(true);
      return Response.json({ data: [{ id: "deepseek-flash" }] });
    });
  expect(problem).toBeNull();
  return login.token;
}

const commandCases = [
  ...(["grok", "opencode", "hermes", "antigravity", "dsh"] as const).map((id) => ({ id, stop: null })),
  { id: "grok" as const, stop: "short approval" },
  { id: "antigravity" as const, stop: "exit" },
  { id: "antigravity" as const, stop: "timeout" },
];
for (const { id, stop } of commandCases) {
  const image = id === "dsh" ? dshImage : sharedImage;
  it.skipIf(!image || !!evidence)(
    stop
      ? "reaps the " + id + " command cgroup on " + stop
      : id + " writes a delivery file with the allowed room command",
    async () => {
      const root = await mkdtemp(join(tmpdir(), "acp-outbox-"));
      const token = id === "dsh" ? await practiceLogin(root, standinKey()) : standinKey();
      transport.forbidden = id === "dsh" ? token : "";
      transport.methods.length = 0;
      const profile = acpProfiles[id];
      const minimum = Math.ceil(2 * acpFirstCallPrices[id].baseTicks / 100_000_000);
      let proposed = false;
      transport.permissionMs = stop === "short approval" ? 1000 : 0;
      const answer = "Your note is ready.";
      const marker = "1002 private grouped";
      const command = [
        "mkdir -p /work/outbox",
        "net=private; if python3 -I -c 'import socket,sys; s=socket.socket(); s.settimeout(.25); sys.exit(0 if s.connect_ex((\"127.0.0.1\",18321)) == 0 else 1)'; then net=shared; fi",
        "group=ungrouped; if grep -Eq '0::/[a-f0-9]{32}$' /proc/self/cgroup; then group=grouped; fi",
        'printf \'%s %s %s\' "$(id -u)" "$net" "$group" > /work/outbox/note.txt',
        ...(stop === "short approval" ? ["sleep 2 && touch /work/outbox/late.txt"] : []),
        ...(stop === "exit" ? ["(sleep 1 && touch /work/outbox/late.txt) &"] : []),
        ...(stop === "timeout" ? ["(sleep 5 && touch /work/outbox/late.txt) & sleep 7"] : []),
      ].join("; ");
      const requests: unknown[] = [];
      transport.trace.length = 0;
      transport.send.mockImplementation(async (url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(String(url)).toBe(providerApi(id, startingModels[id])!.url);
        if (id === "dsh") {
          expect(new Headers(init?.headers).get("authorization") === "Bearer " + token).toBe(true);
          expect(body.tools?.map((t: { function: { name: string } }) => t.function.name)).toEqual([profile.tool]);
          expect(body.model).toBe(startingModels.dsh.model.id);
        }
        if (id === "antigravity") {
          const promptBytes = Buffer.byteLength(String(init?.body));
          if (promptBytes > 32768) return Response.json({}, {status:413});
          const cmd = command;
          if (proposed) await new Promise((resolve) => setTimeout(resolve, 1200));
          const offer = !proposed && !!body.tools;
          proposed ||= offer;
          requests.push({
            offer,
            parts: body.contents.map((m: { parts: object[] }) => m.parts.map((p) => Object.keys(p))),
          });
          const part = offer
            ? {
                functionCall: { name: "run_command", args: { CommandLine: cmd } },
                thoughtSignature: "c3RhbmQtaW4=",
              }
            : { text: answer };
          return Response.json({
            modelVersion: startingModels[id].model.id,
            candidates: [{ finishReason: "STOP", content: { role: "model", parts: [part] } }],
            usageMetadata: { promptTokenCount: promptBytes, candidatesTokenCount: 10, totalTokenCount: promptBytes + 10 },
          });
        }
        if (proposed) await new Promise((resolve) => setTimeout(resolve, 1200));
        const tool = body.tools?.[0]?.function?.name;
        const used = [...body.messages].reverse().find((m: { role: string }) => m.role === "tool");
        requests.push({ tool, output: used?.content?.slice(0, 450) });
        const message =
          !proposed && tool
            ? {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "provider-owned",
                    type: "function",
                    function: {
                      name: tool,
                      arguments: JSON.stringify({
                        command: command,
                      }),
                    },
                  },
                ],
              }
            : { role: "assistant", content: answer };
        proposed ||= !!message.tool_calls;
        return Response.json({
          model: startingModels[id].model.id,
          choices: [{ finish_reason: message.tool_calls ? "tool_calls" : "stop", message }],
          usage: { prompt_tokens: 150, completion_tokens: 10, total_tokens: 160, cost_in_usd_ticks: 3600000 },
        });
      });
      try {
        const out = join(root, "out");
        await mkdir(out);
        const options: JobOptions = {
          ...(process.env.AGENC_VFKIT && { vfkit: process.env.AGENC_VFKIT }),
          agencCommand: "room-agent",
          assetsDir: id === "dsh" ? dirname(image!) : image!,
          // runJob probes the parent of the rooms folder. A flat fixture would
          // probe /tmp on Linux, which also exists inside the guest.
          roomDir: join(marketJobRoomsDir(root), "room"),
          env: {},
          seconds: jobSeconds,
          roomAgent: { id, token },
          request: "Create note.txt in the outbox, then explain the delivery.",
          payCents: minimum,
          claimSpend: roomClaim(root, minimum, minimum, id),
          ...(id === "dsh" && { outputAgreement: { requiredFiles: ["note.txt"], allowTextOnly: false } }),
          outboxDir: out,
          filesPrefix: "agenc://files/",
          log: () => {},
        };
        // Exercise the selected image, both room self-test boots and the buyer's output agreement.
        if (id === "dsh") expect(dirname(dirname(options.roomDir))).toBe(root);
        const r = id === "dsh" ? await runJob(options) : await runRoomAgent(
          options, token, await macHost(), await loadRoomAssets(image!, arch, acpPins[arch]),
          monotonicMs() + jobSeconds * 1000,
        );
        expect(r, JSON.stringify({ r, requests, trace: transport.trace.slice(-30) })).toMatchObject({
          ok: true,
          files: 1,
          commands: 1,
        });
        expect(proposed).toBe(true);
        expect(requests).toHaveLength(2);
        const files = await readdir(out);
        expect(files).toHaveLength(1);
        expect(await readFile(join(out, files[0]!), "utf8")).toBe(marker);
        if (id === "dsh" && r.ok) {
          expect(transport.methods).toEqual(["initialize", "session/new", "session/prompt"]);
          // The practice buyer accepts only the agreed file and verifies the delivery address.
          const delivery = splitDelivery(r.answer);
          expect(delivery.text).toBe(answer);
          expect(delivery.files).toEqual([{ name: "note.txt", type: "text/plain", bytes: marker.length, sha256: files[0] }]);
          const received = await readFile(join(out, delivery.files[0]!.sha256));
          expect(createHash("sha256").update(received).digest("hex")).toBe(delivery.files[0]!.sha256);
          expect(received.toString()).toBe(marker);
        }
      } finally {
        transport.forbidden = "";
        transport.permissionMs = 0;
        await rm(root, { recursive: true, force: true });
      }
    },
    (jobSeconds + 20) * 1000,
  );
}
