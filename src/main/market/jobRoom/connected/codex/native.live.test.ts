import { expect, it, vi } from "vitest";
import { startingModels } from "../../../../../shared/paidModels.js";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { monotonicMs } from "../../claimClock.js";
import { loadRoomAssets, readyRoomHost } from "../../room.js";
import { leftBehind } from "../../files.js";
import { repositoryNote } from "../../repository.js";
import { runRoomAgent } from "../run.js";
import { README, repositoryArchive, toldCommands } from "../../../../../../tests/fixtures/repository/archive.js";
import { roomClaim } from "../../../../../../tests/fixtures/room-agent/claim.js";
import { splitDelivery } from "../../../../../vendor/agenc-wallet/delivery-files.js";
import { liteStreamReply, streamReply } from "../../../../../../tests/fixtures/codex-room/provider.js";
import { checkCapture } from "../../../../../../tests/fixtures/codex-room/capture.js";
import { roomBytes } from "../../../../../shared/paidModels.js";
import { codexPins } from "../images.js";
import { CODEX_RESPONSES } from "../../../hostLogin/routes.js";
import { CODEX_ROOM_VERSION, LITE_HEADER, MODEL } from "./wire.js";

const spy = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("../upstream.js", async original => ({ ...await original<object>(), providerFetch: spy }));
const native = process.env.AGENC_CODEX_ROOM_NATIVE,
  fixture = process.env.AGENC_CODEX_ROOM_CAPTURE;
// A stand-in ChatGPT login: the plan route needs the account claim the host sends as chatgpt-account-id.
const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
const planToken = () =>
  b64({ alg: "none", kid: "practice-only" }) + "." +
  b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + "." +
  randomBytes(24).toString("hex");
const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
for (const [kind, image] of [
  ["native", native],
  ["observed", fixture],
] as const)
  for (const id of ["codex-api", "codex-plan"] as const) {
    it.skipIf(!image)(
      "runs a " + kind + " " + id + " turn, opens the buyer's repository and exports the tool's file",
      async () => {
        const root = await mkdtemp(join(tmpdir(), "room-codex-"));
        const token = id === "codex-plan" ? planToken() : "stand-in-" + randomBytes(24).toString("hex");
        // A plan runs the model its check chose (the PC's plan lists gpt-6-luna); the API key, the dated snapshot.
        const model = id === "codex-plan" ? "gpt-6-luna" : MODEL;
        const calls: string[] = [], asked: string[] = [];
        const request = "Write a welcome file.", repository = repositoryArchive(), { unpack, commit } = toldCommands(repositoryNote(repository, "/inbox"));
        const bodies: { input: { type?: string; id?: string; namespace?: string }[] }[] = [];
        spy.mockImplementation(async (url, init) => {
          expect(init?.headers).toMatchObject({ authorization: "Bearer " + token });
          const path = String(url);
          calls.push(path);
          asked.push(String(init!.body));
          if (id === "codex-plan") {
            // The plan's Lite model gets the request the pinned Codex sends one (0.1.23).
            expect(init?.headers).toMatchObject({ [LITE_HEADER]: "true", version: CODEX_ROOM_VERSION, "chatgpt-account-id": "acct-practice" });
            const body = JSON.parse(String(init!.body));
            bodies.push(body);
            expect(body.tools).toBeUndefined();
            expect(body.input[0]).toMatchObject({ type: "additional_tools", role: "developer" });
            expect(JSON.stringify(body.input[0].tools)).toContain('"room_shell"');
            expect(String(init!.body)).not.toMatch(/exec_command|skills_instructions/);
          }
          // What the pinned app-server itself puts into a first request, which the wallet prices.
          if (calls.length === 1) expect(Buffer.byteLength(String(init?.body)) - Buffer.byteLength(JSON.stringify(request))).toBeLessThanOrEqual(roomBytes[id]);
          expect(path).toBe(id === "codex-plan" ? CODEX_RESPONSES : "https://api.openai.com/v1/responses");
          expect(JSON.parse(String(init!.body)).model).toBe(model);
          const history = JSON.parse(String(init!.body)).input as { type?: string }[];
          return (id === "codex-plan" ? liteStreamReply : streamReply)(
            history.some((p) => p.type === "function_call_output")
              ? [
                  {
                    type: "message",
                    role: "assistant",
                    content: [{ type: "output_text", text: "The file is ready." }],
                  },
                ]
              : [
                  ...(id === "codex-plan" ? [{ type: "reasoning", id: "rs_native_1", summary: [], encrypted_content: "opaque-native" }] : []),
                  {
                    type: "function_call",
                    call_id: "call_room_1",
                    name: "room_shell",
                    ...(id === "codex-plan" && { id: "fc_native_1", namespace: "functions" }),
                    arguments: JSON.stringify({
                      command: "mkdir -p /work/outbox && touch /work/outbox/index.html && { id -u; cat /proc/self/cgroup; python3 -c 'import fcntl,socket,struct; s=socket.socket(); flags=fcntl.ioctl(s,0x8913,struct.pack(\"256s\",b\"lo\")); print(\"up\" if flags[16] & 1 else \"down\")'; } > /work/outbox/answer.txt" +
                        ` && ${unpack} && cat /work/repository/README.md && ${commit}`,
                    }),
                  },
                ],
            model,
            id === "codex-plan" ? model : undefined,
          );
        });
        try {
          const opts = {
            agencCommand: "room-agent",
            roomAgent: { id, token, ...(id === "codex-plan" && { choice: startingModels[id] }) },
            roomDir: join(root, "seller"),
            env: {},
            assetsDir: image!,
            seconds: 90,
            request,
            repository,
            payCents: 156,
            claimSpend: roomClaim(root, 156, 156, id),
            outboxDir: join(root, "out"),
            filesPrefix: "agenc://files/",
            outputAgreement: { requiredFiles: [], allowTextOnly: true },
            log: () => {},
          };
          const assets = await loadRoomAssets(
            image!,
            arch,
            kind === "native"
              ? codexPins[arch]
              : JSON.parse(await readFile(join(image!, "manifest.json"), "utf8")),
          );
          const host = await readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
          const result = await runRoomAgent(opts, token, host, assets, monotonicMs() + 90_000);
          expect(result, JSON.stringify({ result, calls })).toMatchObject({ ok: true, commands: 1 });
          if (!result.ok) throw new Error();
          const delivered = splitDelivery(result.answer);
          expect(delivered.text).toContain("The file is ready." + leftBehind(["index.html: kind-not-carried"]));
          const command = await readFile(join(opts.outboxDir, delivered.files[0]!.sha256), "utf8");
          expect.soft(command).toMatch(/^1002\n/);
          expect.soft(command).toMatch(/0::\/[a-f0-9]{32}\n/);
          expect.soft(command).toMatch(/down\n$/);
          if (kind === "observed") {
            const base = process.env.AGENC_CODEX_ROOM_EVIDENCE;
            await checkCapture(delivered.files, opts.outboxDir, token, base && join(base, id));
          }
          expect(calls.length).toBe(2);
          for (const read of [README.trim(), repository.commit]) expect(asked[1]).toContain(read);
          if (id === "codex-plan") {
            // The second request names the model's call as the provider did, and the room never saw that id.
            expect(bodies[1]!.input.find((item) => item.type === "function_call")).toMatchObject({ id: "fc_native_1", namespace: "functions" });
            // Its reasoning goes back before it, as Codex sends it.
            const at = bodies[1]!.input.findIndex((item) => item.type === "function_call");
            expect(bodies[1]!.input[at - 1]).toMatchObject({ type: "reasoning", id: "rs_native_1", encrypted_content: "opaque-native" });
            expect(bodies[1]!.input.find((item) => item.type === "function_call_output")?.id).toMatch(/^fco_/);
          }
        } finally {
          await rm(root, { recursive: true, force: true });
        }
      },
      120_000,
    );
  }

// 0.1.23's first mainnet plan job failed its first call with nothing said about why: the room now says it.
it.skipIf(!native)("says why the plan's route refused a native plan job's call, and nothing of its words", async () => {
  const root = await mkdtemp(join(tmpdir(), "room-codex-refused-"));
  const token = planToken();
  spy.mockImplementation(async () => Response.json({ error: { type: "invalid_request_error", param: "tools", message: "No such tool " + token } }, { status: 400 }));
  try {
    const opts = {
      agencCommand: "room-agent", roomAgent: { id: "codex-plan" as const, token, choice: startingModels["codex-plan"] },
      roomDir: join(root, "seller"), env: {}, assetsDir: native!, seconds: 90, request: "Write a welcome file.", payCents: 23,
      claimSpend: roomClaim(root, 23, 23, "codex-plan"), outboxDir: join(root, "out"), filesPrefix: "agenc://files/", log: () => {},
    };
    const assets = await loadRoomAssets(native!, arch, codexPins[arch]);
    const host = await readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {});
    const result = await runRoomAgent(opts, token, host, assets, monotonicMs() + 90_000);
    expect(result).toEqual({ ok: false, reason:
      "The job room could not complete a model request within its limits. ChatGPT answered 400 invalid_request_error (param: tools)." });
    expect(spy).toHaveBeenCalledOnce();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
