import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { imageId, type AgentImageView } from "../../shared/agentRoomImage.js";
import type { MarketEarningState } from "../../shared/market.js";
import { MODEL_NOT_IN_ACCOUNT, paidAgentLine } from "../../shared/paidAgent.js";
import { reviewedModels, startingModels, type PaidModel, type PaidModelChoice } from "../../shared/paidModels.js";
import type { PaidAgentChoice, PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import { LoginRefused } from "./hostLogin/types.js";
import { MarketHost, ModelRefused } from "./marketHost.js";
import { setupRefusalLine } from "./workerSetup.js";

const MB = 1024 * 1024;
type Paid = NonNullable<MarketEarningState["paidAgent"]>;

/** A host whose Settings state is a stand-in: no wallet, no login, no key is read anywhere. */
function host(options: { installed?: PaidRoomAgent[]; profiles?: Paid["profiles"]; choice?: PaidAgentChoice; refuse?: Error; baseBytes?: number; noImages?: boolean; available?: boolean; refuseModel?: Error } = {}) {
  const installed = new Set<string>(options.installed ?? []);
  const saved: string[] = [];
  const settings: string[] = [];
  let choice: PaidAgentChoice = options.choice ?? "core";
  const models: Partial<Record<PaidRoomAgent, PaidModelChoice>> = {};
  const modelNow = (agent: PaidRoomAgent) => models[agent] ?? startingModels[agent];
  const images = (): AgentImageView[] => (["claude-code", "grok", "antigravity-business", "dsh"] as PaidRoomAgent[]).map((agent) => ({
    id: imageId(agent), group: agent === "claude-code" ? "claude-code" : agent === "dsh" ? "dsh" : "acp", name: agent, installed: installed.has(agent), hasFiles: installed.has(agent), bytes: installed.has(agent) ? 0 : 40 * MB + (options.baseBytes ?? 0), have: 0,
  }) as AgentImageView);
  let down = 0;
  const created = new MarketHost({
    userDataPath: mkdtempSync(join(tmpdir(), "agenc-paid-setup-")),
    resolveService: () => null,
    resolveNode: () => null,
    serviceEnv: () => ({}),
    unlockSecret: () => Buffer.alloc(32),
    earnExecutor: () => null,
    paidAgentState: () => ({ choice, available: options.available ?? true, ...(options.noImages ? {} : { images: images() }), ...(options.profiles && { profiles: options.profiles }) }),
    setPaidAgent: async (next: PaidAgentChoice, token?: string) => {
      if (token !== undefined) throw new Error("a token was passed");
      if (options.refuse) throw options.refuse;
      saved.push(next); choice = next;
    },
    paidModelNow: modelNow,
    setPaidModel: async (agent: PaidRoomAgent, id: string, effort: PaidModelChoice["effort"], shown?: PaidModel) => {
      if (options.refuseModel) throw options.refuseModel;
      saved.push(`${agent} ${id} ${effort}`);
      models[agent] = { model: reviewedModels.anthropic.find((row) => row.id === id)!, ...(effort !== undefined && { effort }) };
      // The figures that the person said yes to go along.
      expect(shown).toEqual(models[agent]!.model);
    },
    paidJobModel: () => choice === "core" ? "" : paidAgentLine(choice, modelNow(choice)),
    agentRooms: { action: (_a: string, id: string, _e: unknown, changed: () => void) => { down += 1; setTimeout(() => { installed.add(["claude-code", "grok", "antigravity-business", "dsh"].find((agent) => imageId(agent as PaidRoomAgent) === id)!); changed(); }, 5); }, views: images, removing: () => false, stop: () => {} } as never,
    showMarketSettings: () => settings.push("market"),
    earningLookMs: 10,
    onState: () => {},
    onEvent: () => {},
    log: () => {},
  } as never);
  return { host: created, saved, settings, downloads: () => down };
}

describe("what a setup card says about an agent for paid jobs", () => {
  it("an own login: no read, a room to download, the agent to choose", () => {
    const { host: h } = host();
    const plan = h.paidSetupPlan("claude-code");
    expect(plan).toMatchObject({ agent: "claude-code", roomMissing: true, roomBytes: 40 * MB, choose: true, uses: "Paid jobs use your Claude Code login on this computer." });
    expect(plan.blocked).toBeUndefined();
  });
  it("an own key, a pasted key, no key, and Antigravity business with its project check", () => {
    const own = host({ profiles: [{ id: "grok", saved: false, own: "Uses your Grok Build key on this computer (xai)." }] }).host.paidSetupPlan("grok");
    expect(own.uses).toBe("Paid jobs use your Grok Build key on this computer.");
    expect(own.blocked).toBeUndefined();
    const pasted = host({ profiles: [{ id: "grok", saved: true }] }).host.paidSetupPlan("grok");
    expect(pasted.uses).toBe("Paid jobs use the key you saved for Grok Build.");
    const none = host({ profiles: [{ id: "grok", saved: false }] }).host.paidSetupPlan("grok");
    expect(none.blocked).toMatch(/Grok Build has no key on this computer\. Add one in Settings > Market/);
    const business = host({ installed: ["antigravity-business"], choice: "antigravity-business" }).host.paidSetupPlan("antigravity-business");
    expect(business).toMatchObject({ roomMissing: false, choose: false, needsProjectCheck: true, uses: "Paid jobs use your Antigravity business login on this computer." });
    expect(business.blocked).toBeUndefined();
  });
  it("downloads dsh separately and requires ACP admission and the existing dsh login", async () => {
    const h = host({ profiles: [{ id: "dsh", saved: false, own: "Uses dsh." }] });
    const plan = h.host.paidSetupPlan("dsh");
    expect(plan).toMatchObject({ roomMissing: true, uses: "Paid jobs use your dsh login on this computer." });
    expect((await h.host.setPaidAgent("dsh", "pasted")).ok).toBe(false);
    // This stub has no wallet capability. The same guard as the shared ACP room applies.
    expect(await h.host.setUpPaidAgent("card", plan, new AbortController().signal, () => true)).toMatch(/^This agent's room needs a Market update\. Market updates itself when paid jobs are idle\.$/);
    expect(h.downloads()).toBe(1);
    expect(h.saved).toEqual([]);
    const blocked = host({ profiles: [{ id: "dsh", saved: false, unavailable: "Check dsh." }] });
    expect(blocked.host.paidSetupPlan("dsh").blocked).toBe("Check dsh.");
    expect(host().host.paidSetupPlan("dsh").blocked).toContain("dsh web");
  });
  it("the plan carries no credential: only words, sizes and flags", () => {
    const text = JSON.stringify(host({ profiles: [{ id: "grok", saved: true, own: "Uses your Grok Build key on this computer (xai)." }] }).host.paidSetupPlan("grok"));
    expect(text).not.toMatch(/sk-|xai-|Bearer|token/i);
  });
});

describe("a model that the person named", () => {
  const opusMax: PaidModelChoice = { model: reviewedModels.anthropic.find((row) => row.id === "claude-opus-5-6")!, effort: "max" };
  const run = (h: ReturnType<typeof host>, model: PaidModelChoice, current = () => true) =>
    h.host.setUpPaidAgent("card", h.host.paidSetupPlan("claude-code", model), new AbortController().signal, current);

  it("is saved after the agent, and is no step any more once the agent has it", async () => {
    const h = host({ installed: ["claude-code"] });
    expect(h.host.paidSetupPlan("claude-code", opusMax).model).toEqual(opusMax);
    expect(await run(h, opusMax)).toBeNull();
    expect(h.saved).toEqual(["claude-code", "claude-code claude-opus-5-6 max"]);
    expect(h.host.paidSetupPlan("claude-code", opusMax)).not.toHaveProperty("model");
    expect(h.host.paidSetupPlan("claude-code", { ...opusMax, effort: "high" }).model?.effort).toBe("high");
    expect(await run(h, opusMax)).toBeNull();
    expect(h.saved).toHaveLength(2);
  });

  it("that the account cannot use stops the setup, and the card says what the jobs run on", async () => {
    const h = host({ installed: ["claude-code"], refuseModel: new ModelRefused(MODEL_NOT_IN_ACCOUNT) });
    expect(await run(h, opusMax)).toBe("Your account cannot use this model. Paid jobs use Claude Code with Claude Haiku 4.5 in the job room.");
    expect(h.saved).toEqual(["claude-code"]);
  });

  it("is not saved when the setup was stopped meanwhile", async () => {
    const h = host({ installed: ["claude-code"] });
    expect(await run(h, opusMax, () => h.saved.length === 0)).toMatch(/stopped/);
    expect(h.saved).toEqual(["claude-code"]);
  });
});

describe("an agent whose room has no image of its own (Claude Code rides in the base room)", () => {
  it("is here when Settings says it is, with no room to download", () => {
    const plan = host({ noImages: true }).host.paidSetupPlan("claude-code");
    expect(plan).toMatchObject({ roomMissing: false, roomBytes: 0, choose: true });
  });
  it("is refused with a plain line when Settings says it is not", () => {
    expect(() => host({ noImages: true, available: false }).host.paidSetupPlan("claude-code")).toThrow("Claude Code has no room on this computer.");
  });
  it("downloads nothing and saves the choice", async () => {
    const h = host({ noImages: true });
    expect(await h.host.setUpPaidAgent("card", h.host.paidSetupPlan("claude-code"), new AbortController().signal, () => true)).toBeNull();
    expect(h.downloads()).toBe(0);
    expect(h.saved).toEqual(["claude-code"]);
  });
});

describe("the steps after the yes, in Settings' own code paths", () => {
  it("downloads the agent's room through the room downloader, then saves the choice with no token", async () => {
    const h = host();
    const plan = h.host.paidSetupPlan("claude-code");
    const problem = await h.host.setUpPaidAgent("card", plan, new AbortController().signal, () => true);
    expect(problem).toBeNull();
    expect(h.downloads()).toBe(1);
    expect(h.saved).toEqual(["claude-code"]);
    // Done again: nothing downloads and nothing is saved twice.
    expect(await h.host.setUpPaidAgent("card", h.host.paidSetupPlan("claude-code"), new AbortController().signal, () => true)).toBeNull();
    expect(h.downloads()).toBe(1);
    expect(h.saved).toEqual(["claude-code"]);
  });
  it("a refused login comes back as its own line, with the sign-in marker when signing in helps", async () => {
    const h = host({ installed: ["claude-code"], refuse: new LoginRefused("Claude Code is not signed in on this computer.", true) });
    const plan = h.host.paidSetupPlan("claude-code");
    const problem = await h.host.setUpPaidAgent("card", plan, new AbortController().signal, () => true);
    expect(problem).toBe("Claude Code is not signed in on this computer.");
    expect(h.host.paidSetupSignIn("card")).toBe(true);
    expect(h.saved).toEqual([]);
  });
  it("Antigravity's login with no project is said in Settings' words, with no sign-in and no paste field", () => {
    expect(setupRefusalLine("Enter the Google Cloud project ID.")).toMatch(/holds no Google Cloud project\. Enter a project ID in Settings > Market/);
    expect(setupRefusalLine("Claude Code is not signed in on this computer.")).toBe("Claude Code is not signed in on this computer.");
  });
  it("nothing is saved when the setup was stopped, and a key-less agent is refused before any download", async () => {
    const h = host();
    expect(await h.host.setUpPaidAgent("card", h.host.paidSetupPlan("claude-code"), new AbortController().signal, () => false)).toMatch(/stopped/);
    expect(h.saved).toEqual([]);
    const blocked = host({ profiles: [{ id: "grok", saved: false }] });
    expect(await blocked.host.setUpPaidAgent("card", blocked.host.paidSetupPlan("grok"), new AbortController().signal, () => true)).toMatch(/no key on this computer/);
    expect(blocked.downloads()).toBe(0);
  });
});
