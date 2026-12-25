import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { firstCall, jobTime, leastCents, modelsFor, PAID_EFFORTS, reviewedModels, startingModels, type PaidEffort, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import { paidRoomAgents, type PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { roomClaim } from "../../../tests/fixtures/room-agent/claim.js";
import { claimChoice, claimCoreEffort, takeClaimReservation } from "./jobRoom/connected/claimSpend.js";
import { leastEffort, paidJobMs } from "../../shared/paidAgent.js";
import { paidAgentStore } from "./paidAgent.js";
import {
  checkedChoice, keepCheckedChoice, LONGEST_JOB_MS, PAID_MODELS_FILE, paidCoreEffort, paidModelChoice,
  savePaidCoreEffort, savePaidModelChoice, settlePaidModels, startingHermes,
} from "./paidModelChoice.js";

const agents = Object.keys(paidRoomAgents) as PaidRoomAgent[];
const model = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find(row => row.id === id)!;
const opusMax: PaidModelChoice = { model: model("claude-opus-5-6"), effort: "max" };
const opusLow: PaidModelChoice = { model: model("claude-opus-5-6"), effort: "low" };
/** A model of a provider that publishes its own list. */
const listed: PaidModel = { id: "glm-6-test", name: "GLM 6 Test", context: 400_000, output: 64_000,
  rates: { input: 5_000, cached: 500, write: 5_000, output: 20_000 }, efforts: ["low", "high"], effort: "high", api: "chat" };
const seal = { isEncryptionAvailable: () => true, encryptString: (text: string) => Buffer.from(text), decryptString: (value: Buffer) => value.toString() };

let folder = "";
const file = () => join(folder, PAID_MODELS_FILE);
const written = () => JSON.parse(readFileSync(file(), "utf8")) as { version: number; agents: Record<string, Record<string, unknown> | null>; core?: unknown };
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "paid-models-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

describe("the model and effort for paid jobs", () => {
  it("are the starting ones until the person chooses, for every agent", () => {
    for (const agent of agents) expect(paidModelChoice(folder, agent), agent).toBe(startingModels[agent]);
    expect(paidCoreEffort(folder)).toBeUndefined();
    expect(existsSync(file())).toBe(false);
  });

  it("survive a restart, each agent's apart, with what the wallet goes by", () => {
    savePaidModelChoice(folder, "claude-code", opusMax);
    savePaidModelChoice(folder, "opencode-go", { model: listed, effort: "low" });
    savePaidCoreEffort(folder, "xhigh");
    expect(paidModelChoice(folder, "claude-code")).toEqual(opusMax);
    expect(paidModelChoice(folder, "opencode-go")).toEqual({ model: listed, effort: "low" });
    expect(paidModelChoice(folder, "pi-anthropic")).toBe(startingModels["pi-anthropic"]);
    expect(paidCoreEffort(folder)).toBe("xhigh");
    expect(written()).toMatchObject({ version: 1, core: { effort: "xhigh", ms: 60 * 60_000 }, agents: {
      "claude-code": { model: { id: "claude-opus-5-6" }, effort: "max", first: firstCall("claude-code", opusMax), ms: 120 * 60_000 },
      "opencode-go": { first: firstCall("opencode-go", { model: listed, effort: "low" }), ms: 13 * 60_000 } } });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    savePaidCoreEffort(folder, undefined);
    expect(paidCoreEffort(folder)).toBeUndefined();
    expect(paidModelChoice(folder, "claude-code")).toEqual(opusMax);
  });

  it("leave the login and its epoch as they are, and outlive a switch to Core and back", async () => {
    const store = paidAgentStore(folder, seal);
    await store.save("grok", "stand-in-xai-key-0123456789");
    const login = readFileSync(join(folder, ".paid-agent.json"), "utf8"), epoch = readFileSync(join(folder, ".paid-agent.json.epoch"), "utf8");
    savePaidModelChoice(folder, "grok", { model: model("grok-4.7"), effort: "xhigh" });
    expect(readFileSync(join(folder, ".paid-agent.json"), "utf8")).toBe(login);
    expect(readFileSync(join(folder, ".paid-agent.json.epoch"), "utf8")).toBe(epoch);
    await store.save("core", undefined);
    paidAgentStore(folder, seal);
    expect(paidModelChoice(folder, "grok")).toEqual({ model: model("grok-4.7"), effort: "xhigh" });
  });

  it("count a corrected price at once where the models stand in our code, and the stored facts for a list", () => {
    savePaidModelChoice(folder, "claude-code", opusMax);
    savePaidModelChoice(folder, "opencode", { model: listed, effort: "low" });
    const old = written();
    for (const id of ["claude-code", "opencode"]) (old.agents[id]!.model as { rates: { input: number } }).rates.input = 7;
    writeFileSync(file(), JSON.stringify(old));
    expect(paidModelChoice(folder, "claude-code")!.model.rates.input).toBe(40_000);
    expect(paidModelChoice(folder, "opencode")!.model.rates.input).toBe(7);
    settlePaidModels(folder, "claude-code");
    expect(written().agents["claude-code"]).toMatchObject({ model: { rates: { input: 40_000 } }, first: firstCall("claude-code", opusMax) });
    // The list was read again: its own price counts now, and a model it no longer has is gone.
    settlePaidModels(folder, "claude-code", { agent: "opencode", models: [listed] });
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: listed, effort: "low" });
    settlePaidModels(folder, "claude-code", { agent: "opencode-go", models: [{ ...listed, id: "another" }] });
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: listed, effort: "low" });
    settlePaidModels(folder, "claude-code", { agent: "opencode", models: [] });
    expect(paidModelChoice(folder, "opencode")).toEqual({ model: listed, effort: "low" });
    settlePaidModels(folder, "claude-code", { agent: "opencode", models: [{ ...listed, id: "another" }] });
    expect(paidModelChoice(folder, "opencode")).toBeNull();
  });

  it("stand in the file for the chosen agent before anyone chose, and nothing is written twice", () => {
    settlePaidModels(folder, "core");
    expect(existsSync(file())).toBe(false);
    settlePaidModels(folder, "dsh");
    expect(Object.keys(written().agents)).toEqual(["dsh"]);
    expect(written().agents.dsh).toMatchObject({ first: firstCall("dsh", startingModels.dsh), ms: jobTime(startingModels.dsh) });
    const before = statSync(file(), { bigint: true }).ino;
    settlePaidModels(folder, "dsh");
    expect(statSync(file(), { bigint: true }).ino).toBe(before);
  });

  it("are the ones of a Hermes login's own provider, and nobody's while that login cannot be read", () => {
    expect(startingHermes({ provider: "nous", model: "qwen/qwen3-32b" })).toBe(startingModels.hermes);
    expect(startingHermes({ provider: "deepseek", model: "deepseek-v4-pro" })).toEqual({ model: model("deepseek-v4-pro"), effort: "high" });
    // An older name of the small one, as the person's Hermes calls it.
    const flash = startingHermes({ provider: "deepseek", model: "deepseek-v4-flash" })!;
    expect(flash).toMatchObject({ model: { id: "deepseek-v4-flash", rates: model("deepseek-flash").rates }, effort: "high" });
    settlePaidModels(folder, "hermes", undefined, startingHermes(null));
    expect(existsSync(file())).toBe(false);
    settlePaidModels(folder, "hermes", undefined, flash);
    expect(paidModelChoice(folder, "hermes")).toEqual(flash);
    expect(written().agents.hermes).toMatchObject({ first: firstCall("hermes", flash) });
  });

  it("are nobody's guess: a file that cannot be read, a model that is gone or an effort it does not have is no choice", () => {
    savePaidModelChoice(folder, "claude-code", opusMax);
    const good = readFileSync(file(), "utf8"), entry = written().agents["claude-code"]!;
    const gone = (change: object) => JSON.stringify({ version: 1, agents: { "claude-code": { ...entry, ...change } } });
    for (const text of ["", "{", "[]", "null", JSON.stringify({ version: 2, agents: {} }), JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, agents: {}, more: 1 }),
      gone({ model: { ...opusMax.model, id: "claude-opus-3" } }), gone({ model: null }), gone({ effort: "none" }), gone({ effort: undefined }), good + " ".repeat(70_000)]) {
      writeFileSync(file(), text);
      expect(paidModelChoice(folder, "claude-code"), text.slice(0, 60)).toBeNull();
      settlePaidModels(folder, "claude-code");
      expect(paidModelChoice(folder, "claude-code"), text.slice(0, 60)).toBeNull();
    }
    // No link and no folder in its place, whoever wrote what it points to.
    writeFileSync(join(folder, "elsewhere"), good);
    rmSync(file());
    symlinkSync(join(folder, "elsewhere"), file());
    expect(paidModelChoice(folder, "claude-code")).toBeNull();
    rmSync(file());
    mkdirSync(file());
    expect(paidModelChoice(folder, "claude-code")).toBeNull();
  });

  it("have to be chosen again for every agent once the file cannot be read", () => {
    savePaidModelChoice(folder, "claude-code", opusMax);
    savePaidCoreEffort(folder, "low");
    writeFileSync(file(), "{");
    expect([paidModelChoice(folder, "claude-code"), paidModelChoice(folder, "grok"), paidCoreEffort(folder)]).toEqual([null, null, null]);
    savePaidModelChoice(folder, "grok", startingModels.grok);
    expect(paidModelChoice(folder, "grok")).toEqual(startingModels.grok);
    expect([paidModelChoice(folder, "claude-code"), paidCoreEffort(folder)]).toEqual([null, null]);
    savePaidCoreEffort(folder, "low");
    expect(paidCoreEffort(folder)).toBe("low");
  });

  it("take nothing that is no model or no effort", () => {
    expect(() => savePaidModelChoice(folder, "claude-code", { model: opusMax.model })).toThrow();
    expect(() => savePaidModelChoice(folder, "core" as PaidRoomAgent, opusMax)).toThrow();
    expect(() => savePaidCoreEffort(folder, "most" as "max")).toThrow();
    expect(existsSync(file())).toBe(false);
  });

  it("give a job the time of its effort, and a Google login's job less than the login lasts", () => {
    expect(paidJobMs("claude-code", opusMax)).toBe(LONGEST_JOB_MS);
    const neon = model("gemini-4-neon");
    expect(paidJobMs("antigravity", { model: neon, effort: "xhigh" })).toBe(60 * 60_000);
    expect(paidJobMs("antigravity-business", { model: neon, effort: "xhigh" })).toBe(45 * 60_000);
    expect(paidJobMs("antigravity-business", { model: neon, effort: "low" })).toBe(13 * 60_000);
    expect(LONGEST_JOB_MS).toBe(Math.max(...PAID_EFFORTS.map(effort => jobTime({ model: neon, effort }))));
  });
});

describe("what the check before a claim proved", () => {
  const version = "a".repeat(64), token = "stand-in-login-0123456789";

  it("is kept for one login and one agent, and the next check replaces it", () => {
    expect(checkedChoice(folder, version, "claude-code", token)).toBeNull();
    keepCheckedChoice(folder, version, "claude-code", opusMax, token);
    expect(checkedChoice(folder, version, "claude-code", token)).toEqual(opusMax);
    expect(checkedChoice(folder, "b".repeat(64), "claude-code", token)).toBeNull();
    expect(checkedChoice(folder, version, "pi-anthropic", token)).toBeNull();
    expect(checkedChoice(folder, version, "claude-code", token + "-renewed")).toBeNull();
    keepCheckedChoice(folder, version, "claude-code", opusLow, token);
    expect(checkedChoice(folder, version, "claude-code", token)).toEqual(opusLow);
    expect(() => keepCheckedChoice(folder, "../" + version, "claude-code", opusLow, token)).toThrow();
    expect(checkedChoice(folder, "not-a-version", "claude-code", token)).toBeNull();
  });

  it("is only ever a model of ours in a plain file of this user", () => {
    keepCheckedChoice(folder, version, "claude-code", opusMax, token);
    const kept = join(folder, ".paid-agent-checked-model.json"), text = readFileSync(kept, "utf8");
    expect(statSync(kept).mode & 0o777).toBe(0o600);
    writeFileSync(kept, text.replace("claude-opus-5-6", "claude-opus-3"));
    expect(checkedChoice(folder, version, "claude-code", token)).toBeNull();
    writeFileSync(kept, text);
    expect(checkedChoice(folder, version, "claude-code", token)).toEqual(opusMax);
    renameSync(kept, join(folder, "elsewhere"));
    symlinkSync(join(folder, "elsewhere"), kept);
    expect(checkedChoice(folder, version, "claude-code", token)).toBeNull();
  });
});

describe("the model of one job", () => {
  /** More money than any call here needs. */
  const ample = { cents: 5_000, bytes: 1_000, calls: 1 };
  it("is written with the claim by its first round, and every later round has it, whatever was chosen since", () => {
    const wallet = join(folder, "wallet"), first = roomClaim(wallet, 300, 600);
    expect(claimChoice(first, "claude-code", opusMax, ample)).toEqual(opusMax);
    const record = takeClaimReservation(first, 300);
    record(0.5);
    record.close();
    const second = roomClaim(wallet, 150, 600);
    expect(claimChoice(second, "claude-code", opusLow, ample)).toEqual(opusMax);
    expect(claimChoice(second, "claude-code", null, ample)).toEqual(opusMax);
    // The spend record still opens beside it, and no other agent takes the job over.
    takeClaimReservation(second, 150).close();
    expect(claimChoice(second, "pi-anthropic", opusLow, ample)).toBeNull();
    const file = join(first.round, "..", "model");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ agent: "claude-code", effort: "max", first: firstCall("claude-code", opusMax), least: firstCall("claude-code", opusLow), ms: 120 * 60_000 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("is done for the buyer's changes at the most effort that a fifth of the pay holds, never more than it was taken for", () => {
    const at = (cents: number, needs: object = {}, taken: PaidModelChoice = opusMax, agent: PaidRoomAgent = "claude-code") => {
      const wallet = mkdtempSync(join(folder, "wallet-"));
      const first = roomClaim(wallet, 3 * cents, 5 * cents, agent), money = { cents: 3 * cents, bytes: 1_000, calls: 1, ...needs };
      // The first round has what the job was taken for. The wallet makes sure that its money holds that.
      expect(claimChoice(first, agent, taken, money)).toEqual(taken);
      return claimChoice(roomClaim(wallet, cents, 5 * cents, agent), agent, null, { ...money, cents });
    };
    const cost = (effort: PaidEffort, bytes = 1_000) => leastCents("claude-code", { model: opusMax.model, effort }, bytes);
    for (const [cents, effort] of [[cost("max"), "max"], [cost("max") - 1, "xhigh"], [cost("xhigh"), "xhigh"], [cost("xhigh") - 1, "high"], [cost("high") - 1, "low"], [cost("low"), "low"]] as const)
      expect(at(cents), `${cents} cents`).toEqual({ model: opusMax.model, effort });
    // A job at 2.57 USDC, the least that the wallet takes one for: 51 cents for its changes.
    expect(at(51)).toEqual({ model: opusMax.model, effort: "high" });
    // A long request and a file to deliver need more.
    expect(at(cost("max"), { bytes: 100_000 })?.effort).toBe("xhigh");
    expect(at(cost("max"), { calls: 2 })?.effort).toBe("high");
    expect(at(cost("max"), {}, opusLow)).toEqual(opusLow);
    // The wallet starts no round that does not hold the least effort. It has none to choose from.
    expect(at(1)).toEqual({ model: opusMax.model, effort: "low" });
    expect(at(1, {}, startingModels["claude-code"])).toEqual(startingModels["claude-code"]);
    for (const agent of ["codex-api", "codex-plan", "grok", "antigravity"] as const) {
      const taken = { model: modelsFor(agent)[0]!, effort: modelsFor(agent)[0]!.efforts.at(-1)! };
      expect(at(5_000, {}, taken, agent), agent).toEqual(taken);
      const least = leastCents(agent, leastEffort(taken), 1_000);
      expect(leastCents(agent, at(least, {}, taken, agent)!, 1_000), agent).toBe(least);
    }
  });

  it("is the one its agent starts with for a job that an earlier version took, and nothing without a check or with a record nobody can read", () => {
    const old = join(folder, "old");
    roomClaim(old, 100, 200);
    expect(claimChoice(roomClaim(old, 100, 200), "claude-code", opusMax, ample)).toEqual(startingModels["claude-code"]);
    const fresh = roomClaim(join(folder, "fresh"), 100);
    expect(claimChoice(fresh, "claude-code", null, ample)).toBeNull();
    expect(existsSync(join(fresh.round, "..", "model"))).toBe(false);
    const file = join(fresh.round, "..", "model");
    for (const text of ["", "{", "null", JSON.stringify({ agent: "claude-code" }), JSON.stringify({ agent: "claude-code", model: opusMax.model })]) {
      writeFileSync(file, text);
      expect(claimChoice(fresh, "claude-code", opusMax, ample), text.slice(0, 40)).toBeNull();
    }
    chmodSync(file, 0o600);
    expect(() => claimChoice({ ...fresh, round: join(folder, "0") }, "claude-code", opusMax, ample)).toThrow("Missing wallet claim round.");
  });

  it("is for a job of AgenC's own the effort that the wallet wrote down as it took the job, none without a record, and no job with one nobody can read", () => {
    const claim = roomClaim(join(folder, "core"), 1500, 1500, "core"), file = join(claim.round, "..", "model");
    savePaidCoreEffort(folder, "low");
    expect(claimCoreEffort(claim)).toBeUndefined();
    // The wallet keeps the entry of our file as it stands there.
    savePaidCoreEffort(folder, "max");
    writeFileSync(file, JSON.stringify({ agent: "core", ...(JSON.parse(readFileSync(join(folder, PAID_MODELS_FILE), "utf8")) as { core: object }).core }));
    savePaidCoreEffort(folder, "low");
    expect(claimCoreEffort(claim)).toBe("max");
    for (const text of ["", "{", "null", JSON.stringify({ agent: "core" }), JSON.stringify({ agent: "core", effort: "ultra" }), JSON.stringify({ agent: "claude-code", effort: "max" })]) {
      writeFileSync(file, text);
      expect(claimCoreEffort(claim), text).toBeNull();
    }
    expect(() => claimCoreEffort({ round: join(folder, "0") })).toThrow("Missing wallet claim round.");
  });
});
