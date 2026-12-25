// Settings' and a chat's choice of model and effort: asked about with the agent's own account, then kept for the next job.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHOOSE_MODEL_AGAIN, MODEL_NOT_IN_ACCOUNT, MODEL_UNCHECKED, paidAgentLine } from "../../shared/paidAgent.js";
import { modelsFor, reviewedModels, startingModels, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import { paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { verifyAcpLogin } from "./jobRoom/acp/verification.js";
import { checkCodexKey, checkCodexPlan } from "./jobRoom/connected/codex/responses.js";
import { checkClaudeLogin } from "./jobRoom/connected/provider.js";
import { MarketHost, ModelRefused } from "./marketHost.js";
import { paidAgentStore, parkPaidEntitlement } from "./paidAgent.js";
import { paidJobModelLine } from "./paidJobModel.js";
import { PAID_MODELS_FILE, paidCoreEffort, paidModelChoice, savePaidModelChoice } from "./paidModelChoice.js";
import { MODEL_GONE, MODEL_REPRICED, paidModelSetting } from "./paidModelSetting.js";
import { modelProblem } from "./verifyRoomProvider.js";

vi.mock("./jobRoom/connected/provider.js", async original => ({ ...await original<typeof import("./jobRoom/connected/provider.js")>(), checkClaudeLogin: vi.fn() }));
vi.mock("./jobRoom/connected/codex/responses.js", async original => ({ ...await original<typeof import("./jobRoom/connected/codex/responses.js")>(), checkCodexKey: vi.fn(), checkCodexPlan: vi.fn() }));
vi.mock("./jobRoom/acp/verification.js", async original => ({ ...await original<typeof import("./jobRoom/acp/verification.js")>(), verifyAcpLogin: vi.fn() }));

const model = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find(row => row.id === id)!;
const opus = model("claude-opus-5-6");
const listed: PaidModel = { ...startingModels.opencode.model, id: "glm-6-test", name: "GLM 6 Test", efforts: ["low", "high"], effort: "high" };
let folder = "";
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "paid-model-setting-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** The setting for `agent` with a stand-in login, and what the provider's list holds. */
function setting(agent: PaidAgentChoice, more: Partial<Parameters<typeof paidModelSetting>[0]> = {}) {
  const chosen = { agent };
  const list = vi.fn(async () => [startingModels.opencode.model, listed] as readonly PaidModel[]);
  const made = paidModelSetting({ folder, agent: () => chosen.agent, login: async () => ({ id: agent as PaidRoomAgent, token: "stand-in-login" }), hermesProvider: () => null, list, ...more });
  return { ...made, list, chosen };
}
const said = (work: Promise<unknown>) => work.then(() => null, (error: unknown) => { expect(error).toBeInstanceOf(ModelRefused); return (error as Error).message; });

describe("a choice", () => {
  it("is asked about with the account before it is kept, and only when the model is another one", async () => {
    vi.mocked(checkClaudeLogin).mockResolvedValue("ok");
    const { save } = setting("claude-code");
    await save("claude-code", opus.id, "max");
    expect(vi.mocked(checkClaudeLogin).mock.lastCall!.at(0)).toBe("stand-in-login");
    expect(vi.mocked(checkClaudeLogin).mock.lastCall!.at(-1)).toEqual({ model: opus, effort: "max" });
    expect(paidModelChoice(folder, "claude-code")).toEqual({ model: opus, effort: "max" });
    // Another effort of the same model: nothing more to ask.
    await save("claude-code", opus.id, "low");
    expect(checkClaudeLogin).toHaveBeenCalledOnce();
    expect(paidModelChoice(folder, "claude-code")).toEqual({ model: opus, effort: "low" });
  });

  it("that the account cannot use, or nobody could check, changes nothing", async () => {
    const { save } = setting("claude-code");
    savePaidModelChoice(folder, "claude-code", { model: opus, effort: "max" });
    const before = readFileSync(join(folder, PAID_MODELS_FILE), "utf8");
    // The check only passes the request on: what the provider answers decides.
    const answers = (status: number) => vi.mocked(checkClaudeLogin).mockImplementation(async (_token, _signal, send) => { await send!("https://provider.invalid/"); return "unverified"; }) &&
      vi.fn<typeof fetch>(async () => new Response("{}", { status }));
    for (const [status, words] of [[404, MODEL_NOT_IN_ACCOUNT], [400, MODEL_NOT_IN_ACCOUNT], [200, MODEL_NOT_IN_ACCOUNT], [529, MODEL_UNCHECKED], [429, MODEL_UNCHECKED]] as const)
      expect(await modelProblem("claude-code", "stand-in-login", startingModels["claude-code"], answers(status)), String(status)).toBe(words);
    // The first request was answered, the one about the model was not.
    vi.mocked(checkClaudeLogin).mockImplementation(async (_token, _signal, send) => { await send!("https://provider.invalid/"); await send!("https://provider.invalid/").catch(() => {}); return "unverified"; });
    expect(await modelProblem("claude-code", "stand-in-login", startingModels["claude-code"], vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("{}")).mockRejectedValueOnce(new Error("lost")))).toBe(MODEL_UNCHECKED);
    vi.mocked(checkClaudeLogin).mockRejectedValue(new Error("no network, and a stand-in-login"));
    expect(await said(save("claude-code", "claude-fable-5-2", "high"))).toBe(MODEL_UNCHECKED);
    vi.mocked(checkClaudeLogin).mockResolvedValue("refused");
    expect(await said(save("claude-code", "claude-fable-5-2", "high"))).toMatch(/^Paid jobs could not use your saved Claude Code login\. Open Claude Code and sign in/);
    expect(await said(save("claude-code", "claude-opus-3", "high"))).toBe(MODEL_GONE);
    expect(await said(save("claude-code", opus.id, "none"))).toBe(MODEL_GONE);
    expect(readFileSync(join(folder, PAID_MODELS_FILE), "utf8")).toBe(before);
  });

  it("asks each provider about exactly the chosen model and effort", async () => {
    vi.mocked(checkClaudeLogin).mockResolvedValue("ok");
    vi.mocked(checkCodexKey).mockResolvedValue(undefined);
    vi.mocked(checkCodexPlan).mockResolvedValue(undefined as never);
    vi.mocked(verifyAcpLogin).mockResolvedValue("ok");
    for (const agent of Object.keys(paidRoomAgents) as PaidRoomAgent[]) {
      const row = modelsFor(agent).at(0)!, choice: PaidModelChoice = { model: row, ...(row.efforts.length > 0 && { effort: row.efforts.at(-1)! }) };
      expect(await modelProblem(agent, "stand-in-login", choice), agent).toBeNull();
      const check = agent === "claude-code" ? checkClaudeLogin : agent === "codex-api" ? checkCodexKey : agent === "codex-plan" ? checkCodexPlan : verifyAcpLogin;
      expect(vi.mocked(check).mock.lastCall!.at(-1), agent).toEqual(choice);
    }
  });

  it("says each provider's no in its own way: a login to renew, a key to replace, a model that is not there", async () => {
    vi.mocked(verifyAcpLogin).mockResolvedValueOnce("missing-entitlement").mockResolvedValueOnce("refused").mockResolvedValueOnce("refused");
    const ask = (agent: PaidRoomAgent) => modelProblem(agent, "stand-in-login", startingModels[agent]);
    expect(await ask("grok")).toBe(MODEL_NOT_IN_ACCOUNT);
    expect(await ask("grok")).toBe("Replace the Grok Build login in Settings > Market.");
    expect(await ask("antigravity-business")).toMatch(/Open Antigravity and sign in/);
    vi.mocked(checkCodexPlan).mockResolvedValueOnce("gpt-5.6-luna" as never);
    expect(await ask("codex-plan")).toBe(MODEL_NOT_IN_ACCOUNT);
    vi.mocked(checkCodexKey).mockImplementationOnce(async (_token, _signal, onRefusal) => { onRefusal(); throw new Error("Codex could not verify this key."); });
    expect(await ask("codex-api")).toMatch(/Codex/);
  });

  it("is not kept for an agent that was replaced meanwhile, or that has no login", async () => {
    const { save, chosen } = setting("claude-code");
    vi.mocked(checkClaudeLogin).mockImplementation(async () => { chosen.agent = "core"; return "ok"; });
    expect(await said(save("claude-code", opus.id, "max"))).toMatch(/^Another agent/);
    expect(existsSync(join(folder, PAID_MODELS_FILE))).toBe(false);
    const none = setting("claude-code", { login: async () => ({ id: "claude-code", token: null, reason: { code: "not-renewed", agent: "claude-code" } }) });
    expect(await said(none.save("claude-code", opus.id, "max"))).toBe("Desktop could not renew the Claude Code login. It tries again before the next job.");
  });

  it("takes away what stood in the last model's way", async () => {
    const seal = { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (value: Buffer) => value.toString() };
    const store = paidAgentStore(folder, seal);
    await store.save("grok", "stand-in-xai-key-0123456789");
    parkPaidEntitlement(folder, store.roomLogin()!.version!, "grok");
    expect(store.credential()).toBeNull();
    vi.mocked(verifyAcpLogin).mockResolvedValue("ok");
    await setting("grok").save("grok", "grok-4.3", "none");
    expect(store.credential()).not.toBeNull();
  });
});

describe("a model that a person named in a chat", () => {
  it("is found by its name, a part of it or its id, and nothing is asked or saved for that", async () => {
    vi.mocked(checkClaudeLogin).mockClear();
    const { named } = setting("claude-code");
    for (const words of ["Opus 5.6", "opus", "Claude Opus 5.6", "claude-opus-5-6", " OPUS  5.6 "]) expect(await named("claude-code", { model: words, effort: "max" }), words).toEqual({ model: opus, effort: "max" });
    // Without an effort: what the model does by itself, or the one that is chosen now when it has it.
    expect(await named("claude-code", { model: "opus" })).toEqual({ model: opus, effort: "medium" });
    savePaidModelChoice(folder, "claude-code", { model: opus, effort: "xhigh" });
    expect(await named("claude-code", { model: "Sonnet 5.6" })).toEqual({ model: model("claude-sonnet-5-6"), effort: "xhigh" });
    expect(await named("claude-code", { model: "haiku 4.5" })).toEqual({ model: model("claude-haiku-4-5-20251001") });
    // An effort alone is for the model that the agent has.
    expect(await named("claude-code", { effort: "max" })).toEqual({ model: opus, effort: "max" });
    expect(await named("codex-api", { model: "gpt 6.2 sol", effort: "max" })).toEqual({ model: model("gpt-6.2-sol"), effort: "max" });
    expect(checkClaudeLogin).not.toHaveBeenCalled();
    expect(paidModelChoice(folder, "claude-code")).toEqual({ model: opus, effort: "xhigh" });
  });

  it("that is none, or more than one, or cannot think that much, is answered with what there is", async () => {
    const { named } = setting("claude-code");
    expect(await said(named("claude-code", { model: "Opus 7" }))).toBe("Claude Code has no such model for paid jobs. It has Claude Fable 5.2, Claude Opus 5.6, Claude Sonnet 5.6, Claude Haiku 5.5, Claude Haiku 4.5.");
    expect(await said(named("claude-code", { model: "haiku" }))).toBe("More than one model has that name: Claude Haiku 5.5, Claude Haiku 4.5. Ask the person which one.");
    expect(await said(named("claude-code", { model: "?" }))).toMatch(/^Claude Code has no such model/);
    expect(await said(named("claude-code", { model: "opus", effort: "none" }))).toBe("Claude Opus 5.6 has these efforts: low, medium, high, xhigh, max.");
    expect(await said(named("claude-code", { effort: "max" }))).toBe("Claude Haiku 4.5 has no effort to choose.");
    writeFileSync(join(folder, PAID_MODELS_FILE), "damaged");
    expect(await said(named("claude-code", { effort: "max" }))).toBe(CHOOSE_MODEL_AGAIN);
    const many = setting("opencode", { list: async () => Array.from({ length: 30 }, (_, i) => ({ ...listed, id: `m-${i}`, name: `Model ${i}` })) });
    expect(await said(many.named("opencode", { model: "opus" }))).toMatch(/It has Model 0, .*Model 11 and 18 more\.$/);
  });

  it("from a list that cannot be read is not guessed", async () => {
    const away = setting("opencode", { list: async () => { throw new Error("fetch failed"); } });
    expect(await said(away.named("opencode", { model: "GLM 6 Test" }))).toBe("The list of models could not be read.");
    // Another effort of the model it has needs no list.
    for (const model of [{}, { model: startingModels.opencode.model.id }]) expect(await away.named("opencode", { ...model, effort: "max" })).toEqual({ model: startingModels.opencode.model, effort: "max" });
  });
});

describe("a provider's own list", () => {
  it("is read for its agents, and what it says counts at once for the chosen model", async () => {
    vi.mocked(verifyAcpLogin).mockResolvedValue("ok");
    const { models, save, list } = setting("opencode");
    expect((await models("opencode")).map(row => row.id)).toEqual(["deepseek-v4.1-flash", "glm-6-test"]);
    await save("opencode", "glm-6-test", "low");
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: listed, effort: "low" });
    const dearer: PaidModel = { ...listed, rates: { input: 9_000, cached: 900, write: 9_000, output: 90_000 } };
    list.mockResolvedValue([dearer]);
    await models("opencode");
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: dearer, effort: "low" });
    expect(await setting("claude-code").models("claude-code")).toEqual(reviewedModels.anthropic);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("that changed since a person's yes to a card changes nothing: a model is kept at the figures that the card showed", async () => {
    vi.mocked(verifyAcpLogin).mockResolvedValue("ok");
    const { named, save, list } = setting("opencode"), dearer: PaidModel = { ...listed, rates: { ...listed.rates, output: 90_000 } };
    const card = await named("opencode", { model: "GLM 6 Test", effort: "low" });
    list.mockResolvedValue([dearer]);
    expect(await said(save("opencode", "glm-6-test", "low", card.model))).toBe(MODEL_REPRICED);
    expect(paidModelChoice(folder, "opencode")).toEqual(startingModels.opencode);
    await save("opencode", "glm-6-test", "low", (await named("opencode", { model: "glm-6-test", effort: "low" })).model);
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: dearer, effort: "low" });
    // The same for another effort of the model that the agent has.
    expect(await said(save("opencode", "glm-6-test", "high", listed))).toBe(MODEL_REPRICED);
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: dearer, effort: "low" });
  });

  it("is the agent's own one: OpenCode's Go plan has other models and prices than its key", async () => {
    const lists = { key: "https://opencode.ai/zen/v1/models", go: "https://opencode.ai/zen/go/v1/models" };
    const send = vi.fn<typeof fetch>(async (url) => new Response(readFileSync(`tests/fixtures/paid-models/${String(url) === lists.go ? "go" : "zen"}.json`, "utf8")));
    for (const [agent, address, input] of [["opencode-go", lists.go, 3_000], ["pi-opencode-go", lists.go, 3_000], ["opencode", lists.key, 1_200], ["pi-opencode", lists.key, 1_200]] as const) {
      const own = mkdtempSync(join(folder, "list-"));
      const rows = await paidModelSetting({ folder: own, agent: () => agent, login: async () => undefined, hermesProvider: () => null, send }).models(agent);
      expect(send.mock.lastCall![0], agent).toBe(address);
      expect(rows.find(row => row.id === "deepseek-v4.1-flash")!.rates.input, agent).toBe(input);
    }
  });

  it("that was never read is said, in Settings and in a chat, and asked for again at once", async () => {
    let online = false;
    const send = vi.fn<typeof fetch>(async () => {
      if (!online) throw new TypeError("fetch failed");
      return new Response(readFileSync("tests/fixtures/paid-models/zen.json", "utf8"));
    });
    const own = paidModelSetting({ folder, agent: () => "opencode", login: async () => undefined, hermesProvider: () => null, send });
    expect(await said(own.models("opencode"))).toBe("The list of models could not be read.");
    expect(await said(own.named("opencode", { model: "Opus 5.6" }))).toBe("The list of models could not be read.");
    online = true;
    // "Try again" in Settings, a moment later.
    expect((await own.models("opencode")).map(row => row.id)).toContain("claude-opus-5-6");
    // While the provider cannot be reached, the list that was kept counts.
    online = false;
    expect((await own.models("opencode")).map(row => row.id)).toContain("claude-opus-5-6");
  });

  it("is not asked for a Hermes on a DeepSeek key", async () => {
    const { models, list } = setting("hermes", { hermesProvider: () => "deepseek" });
    expect(await models("hermes")).toEqual(reviewedModels.deepseek);
    expect(list).not.toHaveBeenCalled();
  });
});

describe("Settings' requests", () => {
  const host = (deps: object) => new MarketHost({ userDataPath: folder, resolveService: () => null, resolveNode: () => null, serviceEnv: () => ({}), unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null, onState: () => {}, onEvent: () => {}, log: () => {}, paidAgentState: () => ({ choice: "claude-code", available: true }), ...deps } as never);

  it("reach the setting only for the agent chosen now, with a model and an effort of ours", async () => {
    const setPaidModel = vi.fn(async () => {}), market = host({ setPaidModel });
    expect(await market.setPaidModel("claude-code", opus.id, "max")).toMatchObject({ ok: true, state: { paidAgent: { choice: "claude-code" } } });
    expect(setPaidModel).toHaveBeenCalledExactlyOnceWith("claude-code", opus.id, "max");
    for (const bad of [["grok", "grok-4.7", "high"], ["core", undefined, "high"], ["claude-code", undefined, "high"], ["claude-code", 7, "high"], ["claude-code", opus.id, "most"], ["../x", opus.id, "max"]] as const)
      expect(await market.setPaidModel(bad[0], bad[1], bad[2]), JSON.stringify(bad)).toMatchObject({ ok: false, message: "The model could not be saved. Try again." });
    expect(setPaidModel).toHaveBeenCalledOnce();
  });

  it("say only our own words when something fails", async () => {
    const refuse = (error: Error) => host({ setPaidModel: async () => { throw error; }, paidModels: async () => { throw error; } });
    expect(await refuse(new ModelRefused(MODEL_NOT_IN_ACCOUNT)).setPaidModel("claude-code", opus.id, "max")).toMatchObject({ ok: false, message: MODEL_NOT_IN_ACCOUNT });
    const other = refuse(new Error("EACCES stand-in-login"));
    expect(await other.setPaidModel("claude-code", opus.id, "max")).toMatchObject({ ok: false, message: "The model could not be saved. Try again." });
    expect(await other.paidModels("opencode")).toEqual({ ok: false, message: "The list of models could not be read." });
  });
});

it("keeps the effort of AgenC's own jobs, and leaves it to the model again", async () => {
  const { save } = setting("core");
  await save("core", undefined, "high");
  expect(paidCoreEffort(folder)).toBe("high");
  await save("core", undefined, undefined);
  expect(paidCoreEffort(folder)).toBeUndefined();
});

it("names the model and the effort in the line about paid jobs", () => {
  expect(paidAgentLine("claude-code", { model: opus, effort: "max" })).toBe("Paid jobs use Claude Code with Claude Opus 5.6, max effort, in the job room.");
  expect(paidAgentLine("claude-code", startingModels["claude-code"])).toBe("Paid jobs use Claude Code with Claude Haiku 4.5 in the job room.");
  expect(paidAgentLine("codex-api", { model: model("gpt-6.2-sol"), effort: "high" })).toBe("Paid jobs use Codex with GPT-6.2 Sol, high effort, on your OpenAI API key.");
  expect(paidAgentLine("codex-plan", startingModels["codex-plan"])).toBe("Paid jobs use Codex with GPT-6 Luna, low effort, on your ChatGPT plan login.");
  expect(paidAgentLine("grok", null)).toBe(CHOOSE_MODEL_AGAIN);
  expect(paidJobModelLine({ provider: "deepseek", model: "deepseek-flash" }, "high")).toBe("Paid jobs run on your DeepSeek API key, model deepseek flash, high effort.");
  expect(paidJobModelLine({ provider: "deepseek", model: null })).toBe("Paid jobs run on your DeepSeek API key, with its default model.");
});
