import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { modelsFor, type PaidModelChoice } from "../../../../shared/paidModels.js";
import { paidRoomAgents, type PaidRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { roomModelProxy } from "../acp/proxy.js";
import { roomAcpSession } from "../acp/session.js";
import { roomPiSession } from "../pi/session.js";
import { repositoryNote } from "../repository.js";
import { monotonicMs } from "../claimClock.js";
import { notRun, runInRoom } from "../room.js";
import { createCodexProxy } from "./codex/responses.js";
import { createProviderProxy } from "./provider.js";
import { runRoomAgent } from "./run.js";
import { ROOM_HOLDS } from "../roomFull.js";
import { readingNote } from "../modelCall.js";

vi.mock("../room.js", async original => ({ ...await original<typeof import("../room.js")>(), runInRoom: vi.fn() }));
vi.mock("./provider.js", async original => ({ ...await original<typeof import("./provider.js")>(), createProviderProxy: vi.fn() }));
vi.mock("./codex/responses.js", async original => ({ ...await original<typeof import("./codex/responses.js")>(), createCodexProxy: vi.fn() }));
vi.mock("../acp/proxy.js", () => ({ roomModelProxy: vi.fn() }));
vi.mock("../acp/session.js", () => ({ roomAcpSession: vi.fn(() => ({ answer: () => "Reviewed.", commands: () => 1 })) }));
vi.mock("../pi/session.js", () => ({ roomPiSession: vi.fn(() => ({ answer: () => "Reviewed.", commands: () => 1 })) }));
afterEach(() => vi.clearAllMocks());

const stub = { loginRefused: () => false, finished: () => false, costUsd: () => 0, problem: () => null, takeCommand: () => null, releaseCommand: () => undefined, matchesAnswer: () => false, request: async () => ({ status: 403, type: "", body: "" }) };

const agents = Object.keys(paidRoomAgents) as PaidRoomAgent[];
const RULE = "Give the result in your answer. Files go out from /work/outbox only: at most 8, each of at most 256 KB and of one of these kinds: .png, .webp, .pdf, .zip, .txt, .md, .csv, .json. " +
  "Put code, a web page or a folder into one .zip file, and a patch into a .txt file. Leave nothing else in that folder.";
const ABOUT = "\n\nFrom AgenC, about this job: ";
/** Claude Code shortens its own conversation. Every other agent is told how much its room holds. */
const holds = (id: PaidRoomAgent, before: string) => id === "claude-code" ? "" : before + ROOM_HOLDS;
async function run(id: PaidRoomAgent, more: Partial<Parameters<typeof runRoomAgent>[0]> = {}, proxied: object = stub) {
  vi.mocked(runInRoom).mockResolvedValue(notRun("Stopped."));
  for (const proxy of [createProviderProxy, createCodexProxy, roomModelProxy]) vi.mocked(proxy).mockReturnValue(proxied as never);
  const root = await mkdtemp(join(tmpdir(), "choice-run-"));
  const file = { file: "image", sha256: createHash("sha256").update("test").digest("hex"), bytes: 4 };
  await writeFile(join(root, file.file), "test");
  const assets = { dir: root, kernel: "", rootfs: "", version: 5, pin: { version: 5, arch: "x86_64" as const, kernel: file, rootfs: file } };
  const model = modelsFor(id)[0]!, choice: PaidModelChoice = { model, ...(model.efforts.length > 0 && { effort: model.efforts.at(-1)! }) };
  try {
    const outcome = await runRoomAgent({ roomDir: join(root, "agent_1"), agencCommand: "room-agent", seconds: 30, assetsDir: root, env: {}, request: "Write a haiku.", payCents: 500,
      claimSpend: roomClaim(join(root, "wallet"), 500, 500, id), outboxDir: null, filesPrefix: null, log: () => {}, roomAgent: { id, token: "stand-in-login", choice }, ...more },
    "stand-in-login", { kind: "kvm", qemu: "", bwrap: "" }, assets, monotonicMs() + 30_000);
    const made = [createProviderProxy, createCodexProxy, roomModelProxy].flatMap(proxy => vi.mocked(proxy).mock.calls as unknown[][]);
    expect(made).toHaveLength(1);
    return { choice, outcome, limits: made[0]!.at(-1) as { firstPrompt: string } };
  } finally { await rm(root, { recursive: true, force: true }); }
}

it.each(agents)("hands %s's proxy the model and effort of the job", async id => {
  const { choice, limits } = await run(id);
  expect(limits).toMatchObject({ choice, firstPrompt: "Write a haiku." + holds(id, ABOUT) });
  expect(vi.mocked(runInRoom).mock.calls[0]![3]).toEqual([]);
});

it.each(agents)("puts the buyer's repository on the input disk of %s's room, tells the agent after the job's text, and delivers a review without files", async id => {
  const repository = { owner: "octo", name: "hello", ref: "main", bytes: Buffer.from("an archive") };
  // Its answer, and then what the room lists when the agent left no file (guest/export.py).
  for (const output of ['{"answer":"Reviewed."}', "JOBROOM-EXPORT 1\nSKIP buyers-repository.tar.gz kind-not-carried\nDONE\n"])
    vi.mocked(runInRoom).mockResolvedValueOnce({ ...notRun(""), failure: null, exitCode: 0, output });
  const outboxDir = await mkdtemp(join(tmpdir(), "choice-out-"));
  const { choice, outcome, limits } = await run(id, { repository, outboxDir, filesPrefix: "agenc://files/", outputAgreement: { requiredFiles: [], allowTextOnly: true } }, { ...stub, finished: () => true, matchesAnswer: () => true });
  await rm(outboxDir, { recursive: true, force: true });
  expect(outcome).toMatchObject({ ok: true, answer: "Reviewed.", files: 0 });
  const [, command, , inbox, , channel] = vi.mocked(runInRoom).mock.calls[0]!;
  expect([inbox, channel]).toEqual([[{ name: "buyers-repository.tar.gz", bytes: repository.bytes }], true]);
  // Claude Code reads by the hundred kilobytes, so it hears what the job's money pays for.
  const told = "Write a haiku." + repositoryNote(repository, "/inbox") + " " + RULE + " " + (id === "claude-code" ? readingNote(id, choice, 500) : ROOM_HOLDS);
  expect(limits.firstPrompt).toBe(told);
  const sessions = [...vi.mocked(roomAcpSession).mock.calls.map(call => call[1]), ...vi.mocked(roomPiSession).mock.calls.map(call => call[0])];
  expect(sessions.length > 0 ? sessions : [JSON.parse(Buffer.from(command.replace("agent-job ", ""), "base64").toString())]).toEqual([told]);
});

/** A finished job of this agent whose room hands out these lines, with what was agreed about its files. */
async function delivered(id: PaidRoomAgent, exported: readonly string[], outputAgreement = { requiredFiles: [] as string[], allowTextOnly: true }) {
  vi.clearAllMocks();
  for (const output of ['{"answer":"Reviewed."}', ["JOBROOM-EXPORT 1", ...exported, "DONE", ""].join("\n")])
    vi.mocked(runInRoom).mockResolvedValueOnce({ ...notRun(""), failure: null, exitCode: 0, output });
  const outboxDir = await mkdtemp(join(tmpdir(), "choice-out-")), said: string[] = [];
  try {
    return { ...await run(id, { outboxDir, filesPrefix: "agenc://files/", outputAgreement, log: line => { said.push(line); } }, { ...stub, finished: () => true, matchesAnswer: () => true }), said };
  } finally { await rm(outboxDir, { recursive: true, force: true }); }
}
const NOTE = ["FILE note.txt 3", Buffer.from("hi\n").toString("base64"), "END"];

it.each(agents)("tells %s how its files go out, in every job", async id => {
  const { limits, outcome } = await delivered(id, NOTE);
  expect(limits.firstPrompt).toBe("Write a haiku." + ABOUT + RULE + holds(id, " "));
  expect(outcome).toMatchObject({ ok: true, files: 1 });
  expect((outcome as { answer: string }).answer).toMatch(/^Reviewed\.\n\n---\nFiles with this delivery:\n1\. note\.txt /);
});

it("delivers a finished job although a file that cannot go out lies beside it, and names that file to the buyer", async () => {
  const { outcome, said } = await delivered("claude-code", ["SKIP - bad-name", ...NOTE, "SKIP index.html kind-not-carried", "SKIP report.pdf larger-than-256-kb"]);
  expect(outcome).toMatchObject({ ok: true, files: 1 });
  expect((outcome as { answer: string }).answer).toContain("Reviewed.\n\nFrom AgenC: some of the agent's files could not go out with this delivery.\n" +
    "- a file or folder whose name cannot go out\n- index.html: a delivery cannot carry this kind of file\n- report.pdf: larger than 256 KB\n\n---\nFiles with this delivery:\n1. note.txt ");
  expect(said).toContain("file left behind: index.html: kind-not-carried");
  // Text alone was enough for this job, so nothing else has to be there.
  expect((await delivered("grok", ["SKIP index.html kind-not-carried"])).outcome).toMatchObject({ ok: true, files: 0, answer: expect.stringMatching(/kind of file$/) });
});

it("writes a few lines about a folder full of files, whatever their number", async () => {
  const { outcome, said } = await delivered("codex-plan", [...NOTE, ...Array.from({ length: 5_000 }, (_, i) => `SKIP a-page-of-the-book-${i}.html kind-not-carried`)]);
  expect(outcome).toMatchObject({ ok: true, files: 1, answer: expect.stringContaining("- and 4992 more") });
  // The wallet stops a program that writes more than 256 KB of them.
  expect(Buffer.byteLength(said.join("\n"))).toBeLessThan(2_000);
  expect(said.at(-1)).toBe("files left behind: 4992 more");
});

it("still refuses a delivery without what was promised", async () => {
  const refused = { ok: false, reason: "The room could not verify the promised files." };
  expect((await delivered("claude-code", [...NOTE, "SKIP report.pdf larger-than-256-kb"], { requiredFiles: ["report.pdf"], allowTextOnly: false })).outcome).toMatchObject(refused);
  expect((await delivered("claude-code", ["SKIP index.html kind-not-carried"], { requiredFiles: [], allowTextOnly: false })).outcome).toMatchObject(refused);
  expect((await delivered("claude-code", ["not a line of the export"])).outcome).toMatchObject(refused);
});
