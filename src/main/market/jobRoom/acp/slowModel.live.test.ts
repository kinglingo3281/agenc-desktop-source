import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { README, repositoryArchive, toldCommands } from "../../../../../tests/fixtures/repository/archive.js";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";
import { reviewedModels, startingModels, type PaidModelChoice } from "../../../../shared/paidModels.js";
import type { AcpRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { monotonicMs } from "../claimClock.js";
import { runRoomAgent } from "../connected/run.js";
import { leftBehind } from "../files.js";
import { repositoryNote } from "../repository.js";
import { loadRoomAssets, readyRoomHost } from "../room.js";
import { chatProvider, geminiProvider, type Script, type StandIn } from "../testProviders.js";
import { dshJob } from "./dshJob.js";
import { acpPins, dshPins } from "./images.js";

// Paid jobs with a model that thinks for minutes before every answer, with each agent's own program in its own room, and
// with the code that the buyer's order names.
//   AGENC_ACP_NATIVE=<folder of the shared room> AGENC_DSH_NATIVE=<folder of DeepSeek Harness's room>
//   AGENC_SLOW_MODEL=250   seconds the stand-in takes for each answer (0 = at once)
//   AGENC_SLOW_STEPS=14    how many commands the model asks for before its last one, one after another (1 = the short job)
//   AGENC_SLOW_PRINT=10000 how many bytes each of them prints, as reading a file does
//   AGENC_SLOW_AGENT=grok  one agent only, so that several can run side by side
//   AGENC_SLOW_OUT=<file>  what the room asked, in bytes
const transport = vi.hoisted(() => ({ send: vi.fn<typeof fetch>(), room: [] as { path: unknown; bytes: number; at: number }[], began: 0 }));
vi.mock("../connected/upstream.js", async original => ({ ...await original<object>(), providerFetch: transport.send }));
vi.mock("../connected/channel.js", async original => {
  const base = await original<typeof import("../connected/channel.js")>();
  return {
    ...base,
    openModelChannel: ((dir, handle, stop) => base.openModelChannel(dir, async v => {
      const asked = v as { path?: unknown; body?: unknown };
      if (typeof asked.path === "string") transport.room.push({ path: asked.path, bytes: Buffer.byteLength(JSON.stringify(asked.body ?? null)), at: Date.now() - transport.began });
      return handle(v);
    }, stop)) satisfies typeof base.openModelChannel,
  };
});

const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
const KEY = "fake-login-only-for-tests-0123456789";
const steps = Number(process.env.AGENC_SLOW_STEPS ?? 1), prints = Number(process.env.AGENC_SLOW_PRINT ?? 0);
const reads = prints ? ` && head -c ${prints} /dev/zero | tr '\\0' x` : "";
const script = ({ unpack, commit }: ReturnType<typeof toldCommands>): Script => [["ls -la /work", "cat /work/brief.md"], ...Array.from({ length: steps - 1 }, (_, i) => ["echo step " + (i + 2) + reads]),
  ["mkdir -p /work/outbox && echo hi > /work/outbox/note.txt && touch /work/outbox/index.html", `${unpack} && cat /work/repository/README.md && ${commit}`], "The note is in the outbox."];
const slow = Number(process.env.AGENC_SLOW_MODEL ?? 0) * 1000;
const model = (list: keyof typeof reviewedModels, id: string) => reviewedModels[list].find(row => row.id === id)!;
const jobs: Partial<Record<AcpRoomAgent, { choice: PaidModelChoice; stand: (script: Script) => StandIn }>> = {
  grok: { choice: { model: model("xai", "grok-4.7"), effort: "xhigh" },
    stand: script => chatProvider("grok", model("xai", "grok-4.7"), KEY, script, { url: "https://api.x.ai/v1/chat/completions", limit: "max_completion_tokens", tool: "run_terminal_command" }) },
  opencode: { choice: startingModels.opencode,
    stand: script => chatProvider("opencode", startingModels.opencode.model, KEY, script, { url: "https://opencode.ai/inference/openai/v1/chat/completions", reasoning: "reasoning_content", tool: "bash", session: false }) },
  hermes: { choice: startingModels.hermes,
    stand: script => chatProvider("hermes", startingModels.hermes.model, KEY, script, { url: "https://inference-api.nousresearch.com/v1/chat/completions", tool: "terminal", thinksWithout: false }) },
  antigravity: { choice: { model: model("gemini", "gemini-4-neon"), effort: "xhigh" },
    stand: script => geminiProvider("antigravity", model("gemini", "gemini-4-neon"), KEY, script, "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon") },
  dsh: { choice: { model: model("deepseek", "deepseek-v4-pro"), effort: "max" },
    stand: script => chatProvider("dsh", model("deepseek", "deepseek-v4-pro"), KEY, script, { url: "https://api.deepseek.com/v1/chat/completions", reasoning: "reasoning_content", tool: dshJob.tool }) },
};

for (const [id, { choice, stand }] of Object.entries(jobs) as [AcpRoomAgent, { choice: PaidModelChoice; stand: (script: Script) => StandIn }][]) {
  const image = id === "dsh" ? process.env.AGENC_DSH_NATIVE : process.env.AGENC_ACP_NATIVE, one = process.env.AGENC_SLOW_AGENT;
  it.skipIf(!image || (one !== undefined && one !== id))(`${id} waits for a model that takes its time, and opens the buyer's repository`, async () => {
    const root = await mkdtemp(join(tmpdir(), "slow-model-")), out = join(root, "out"), repository = repositoryArchive(), turns = script(toldCommands(repositoryNote(repository, "/inbox")));
    const provider = stand(turns), seconds = 300 + turns.length * (10 + slow / 1000);
    transport.room.length = 0;
    transport.began = Date.now();
    transport.send.mockReset().mockImplementation(async (url, init) => {
      if (slow && !String(url).endsWith(":countTokens")) await new Promise(resolve => setTimeout(resolve, slow));
      return provider.send(url, init);
    });
    try {
      const { mkdir } = await import("node:fs/promises");
      await mkdir(out);
      const assets = await loadRoomAssets(image!, arch, (id === "dsh" ? dshPins : acpPins)[arch]);
      const result = await runRoomAgent({ agencCommand: "room-agent", assetsDir: image!, roomDir: join(root, "room"), env: {}, seconds, request: "Write a note.", repository,
        payCents: 3000, claimSpend: roomClaim(root, 3000, 3000, id), outboxDir: out, filesPrefix: "agenc://files/", outputAgreement: { requiredFiles: ["note.txt"], allowTextOnly: false }, log: () => {}, roomAgent: { id, token: KEY, choice } },
      KEY, await readyRoomHost(process.env.AGENC_VFKIT ? { vfkit: process.env.AGENC_VFKIT } : {}), assets, monotonicMs() + seconds * 1000);
      if (process.env.AGENC_SLOW_OUT) await writeFile(process.env.AGENC_SLOW_OUT, JSON.stringify({ id, slow, result, refusals: provider.refusals, room: transport.room, provider: provider.asked.map(ask => Buffer.byteLength(JSON.stringify(ask.body))) }, null, 1));
      expect(result, JSON.stringify({ result, refusals: provider.refusals, room: transport.room })).toMatchObject({ ok: true, files: 1, answer: expect.stringContaining(leftBehind(["index.html: kind-not-carried"])) });
      expect(provider.refusals).toEqual([]);
      expect(provider.asked).toHaveLength(turns.length);
      for (const read of [README.trim(), repository.commit]) expect(JSON.stringify(provider.asked.at(-1)!.body)).toContain(read);
      const files = await readdir(out);
      expect(await readFile(join(out, files[0]!), "utf8")).toBe("hi\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 400_000 + (steps + 2) * (10_000 + slow * 5 / 4));
}
