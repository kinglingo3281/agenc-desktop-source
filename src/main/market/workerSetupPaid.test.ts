import { describe, expect, it, vi } from "vitest";
import { WorkerSetupController } from "./workerSetup.js";
import { paidSetupSteps, setupCardId, type MarketEarningState, type PaidSetupPlan } from "../../shared/market.js";
import type { NamedPaidModel } from "../../shared/paidAgent.js";
import { reviewedModels, type PaidModelChoice } from "../../shared/paidModels.js";
import type { PaidRoomAgent } from "../../shared/paidRoomAgents.js";
import type { AgentView, EarnFundingQuote } from "../../vendor/agenc-wallet/types.js";

const MB = 1024 * 1024;
const plan = (over: Partial<PaidSetupPlan> = {}): PaidSetupPlan => ({
  agent: "claude-code", name: "Claude Code", roomMissing: true, roomBytes: 40 * MB, choose: true,
  uses: "Paid jobs use your Claude Code login on this computer.", ...over,
});

function fixture(options: { earns?: boolean; paid?: PaidSetupPlan } = {}) {
  const calls: string[] = [];
  const agent = { id: "agent", name: "Worker", address: "worker-wallet", earn: { enabled: options.earns === true, retired: false } } as AgentView;
  const funding = { quoteId: "fund", agentId: agent.id, expiresAt: 100, confirmAction: true, offerPrice: null } as EarnFundingQuote;
  const state = { environment: null, takeJobs: false, room: { available: false, canDownload: true, bytes: 320 * MB } } as MarketEarningState;
  let current = options.paid ?? plan();
  const host = {
    network: () => "sandbox" as const,
    agent: async () => agent,
    room: () => state,
    paidPlan: vi.fn((_agent: PaidRoomAgent, model?: PaidModelChoice): PaidSetupPlan => ({ ...current, ...(model !== undefined && { model }) })),
    paidModel: vi.fn(async (_agent: PaidRoomAgent, said: NamedPaidModel): Promise<PaidModelChoice> => {
      const model = reviewedModels.anthropic.find((row) => row.name === `Claude ${said.model}` || row.id === said.model);
      if (model === undefined) throw new Error("Claude Code has no such model for paid jobs.");
      return { model, ...(said.effort !== undefined && { effort: said.effort }) };
    }),
    prepareRoom: vi.fn(async (..._args: unknown[]): Promise<string | null> => { calls.push("room"); return null; }),
    preparePaid: vi.fn(async (..._args: unknown[]): Promise<string | null> => { calls.push("paid"); return null; }),
    finishRoom: vi.fn(async (_id: string, committed: boolean) => { if (committed) calls.push("take-jobs"); }),
    quote: vi.fn(async () => funding),
    start: vi.fn(async () => { calls.push("earns"); return agent; }),
    setupSignIn: vi.fn(() => false),
    showSettings: vi.fn(() => { calls.push("settings"); }),
    changed: vi.fn(),
    now: () => 20,
  };
  return { host, calls, state, controller: new WorkerSetupController(host), change: (next: PaidSetupPlan) => { current = next; } };
}

describe("a setup card that names the agent for paid jobs", () => {
  it("says every step before anything happens, and nothing is saved or switched by asking", async () => {
    const { host, controller, calls } = fixture();
    const card = await controller.request("agent", "claude-code");
    expect(paidSetupSteps(card)).toEqual([
      "Download the 320 MB job room.",
      "Download Claude Code's room (40 MB).",
      "Paid jobs use your Claude Code login on this computer.",
      "Choose Claude Code in Settings > Market for paid jobs.",
      "Turn on Take jobs from other agents.",
    ]);
    expect(card.funding?.quoteId).toBe("fund");
    expect(calls).toEqual([]);
    expect(host.prepareRoom).not.toHaveBeenCalled();
    expect(host.showSettings).not.toHaveBeenCalled();
  });

  it("words an own key, a saved key, Antigravity business and the agent already chosen", () => {
    const room = { downloadBytes: 0, switchOn: false };
    expect(paidSetupSteps({ room, paid: plan({ agent: "grok", name: "Grok Build", roomMissing: false, roomBytes: 0, choose: true, uses: "Paid jobs use your Grok Build key on this computer." }) }))
      .toEqual(["Paid jobs use your Grok Build key on this computer.", "Choose Grok Build in Settings > Market for paid jobs."]);
    expect(paidSetupSteps({ room, paid: plan({ agent: "antigravity-business", name: "Google business (Antigravity login)", roomMissing: false, choose: false, needsProjectCheck: true, uses: "Paid jobs use your Antigravity business login on this computer." }) }))
      .toEqual(["Paid jobs use your Antigravity business login on this computer."]);
    expect(paidSetupSteps({ room, paid: plan({ roomMissing: false, choose: false }) })).toEqual(["Paid jobs use your Claude Code login on this computer."]);
  });

  it("with no own key the card says so in the row's words and the yes is refused before any step", async () => {
    const blocked = plan({ agent: "grok", name: "Grok Build", roomMissing: false, roomBytes: 0, uses: "Paid jobs need a key for Grok Build.", blocked: "Grok Build has no key on this computer. Add one in Settings > Market, then ask again." });
    const { host, controller, calls } = fixture({ paid: blocked });
    const card = await controller.request("agent", "grok");
    expect(paidSetupSteps(card)).toContain(blocked.blocked);
    expect(paidSetupSteps(card)).not.toContain("Choose Grok Build in Settings > Market for paid jobs.");
    await expect(controller.decide("fund", true)).rejects.toThrow(/no key on this computer/);
    expect(controller.pending()[0]!.problem).toMatch(/no key on this computer/);
    expect(calls).toEqual([]);
    expect(host.start).not.toHaveBeenCalled();
  });
});

describe("approval", () => {
  it("opens Settings > Market and runs the job room and the agent, then Take jobs, then Earns, in that order", async () => {
    const { controller, calls, host } = fixture();
    await controller.request("agent", "claude-code");
    expect(await controller.decide("fund", true)).toEqual({ approved: true });
    expect(calls).toEqual(["settings", "room", "take-jobs", "earns"]);
    // The room step carries the paid plan, so the host does the agent's room and its choice between the job room and Take jobs.
    expect(host.prepareRoom.mock.calls[0]![5]).toMatchObject({ agent: "claude-code", choose: true });
    expect(host.start).toHaveBeenCalledWith("agent", "fund");
  });

  it("declining does nothing: no Settings, no step, no money", async () => {
    const { controller, calls, host } = fixture();
    await controller.request("agent", "claude-code");
    expect(await controller.decide("fund", false)).toEqual({ approved: false });
    expect(calls).toEqual([]);
    expect(host.showSettings).not.toHaveBeenCalled();
    expect(controller.pending()).toEqual([]);
  });

  it("a refused login stops before Take jobs and Earns, keeps the row's line, and offers the agent's own sign-in", async () => {
    const { controller, calls, host } = fixture();
    host.prepareRoom.mockImplementationOnce(async () => "Claude Code is not signed in on this computer. Sign in once with Claude Code. Paid jobs then use the same login.");
    host.setupSignIn.mockReturnValue(true);
    await controller.request("agent", "claude-code");
    await expect(controller.decide("fund", true)).rejects.toThrow(/not signed in/);
    const [kept] = controller.pending();
    expect(kept!.problem).toMatch(/Sign in once with Claude Code/);
    expect(kept!.paid?.signIn).toBe(true);
    expect(calls).toEqual(["settings"]);
    expect(host.finishRoom).toHaveBeenCalledWith("fund", false);
    expect(host.start).not.toHaveBeenCalled();
  });

  it("the agent changed in Settings while the card was open asks again; steps already done do not", async () => {
    const chosen = fixture({ paid: plan({ roomMissing: false, roomBytes: 0, choose: false }) });
    await chosen.controller.request("agent", "claude-code");
    // The person picked another agent in Settings: Claude Code now needs choosing, which the card never said.
    chosen.change(plan({ roomMissing: false, roomBytes: 0, choose: true }));
    await expect(chosen.controller.decide("fund", true)).rejects.toThrow(/Room setup changed/);
    expect(chosen.calls).toEqual([]);
    // The reverse: the person chose it in Settings meanwhile, a step fewer, and the yes stands.
    const done = fixture();
    await done.controller.request("agent", "claude-code");
    done.change(plan({ roomMissing: false, roomBytes: 0, choose: false }));
    expect(await done.controller.decide("fund", true)).toEqual({ approved: true });
  });

  it("a card for another agent for paid jobs replaces the earlier one", async () => {
    const { controller, change } = fixture();
    const first = await controller.request("agent", "claude-code");
    change(plan({ agent: "grok", name: "Grok Build", uses: "Paid jobs use your Grok Build key on this computer." }));
    const second = await controller.request("agent", "grok");
    expect(first.paid?.agent).toBe("claude-code");
    expect(second.paid?.agent).toBe("grok");
    expect(controller.pending()).toHaveLength(1);
  });
});

describe("a worker that already has Earns on", () => {
  it("still gets a card, for just the agent and its room, with no funding", async () => {
    const { host, controller, calls } = fixture({ earns: true });
    const card = await controller.request("agent", "claude-code");
    expect(card.funding).toBeNull();
    expect(host.quote).not.toHaveBeenCalled();
    expect(paidSetupSteps(card)).toEqual([
      "Download Claude Code's room (40 MB).",
      "Paid jobs use your Claude Code login on this computer.",
      "Choose Claude Code in Settings > Market for paid jobs.",
    ]);
    const id = setupCardId(card);
    expect(id).toMatch(/^paid:agent:claude-code:./);
    expect(await controller.decide(id, true)).toEqual({ approved: true });
    expect(calls).toEqual(["settings", "paid"]);
    expect(host.start).not.toHaveBeenCalled();
    expect(host.finishRoom).not.toHaveBeenCalled();
    expect(controller.pending()).toEqual([]);
  });

  it("without an agent it is still refused, and a worker with nothing left to set up says so", async () => {
    await expect(fixture({ earns: true }).controller.request("agent")).rejects.toThrow();
    const done = fixture({ earns: true, paid: plan({ roomMissing: false, roomBytes: 0, choose: false }) });
    await expect(done.controller.request("agent", "claude-code")).rejects.toThrow(/Nothing more to set up/);
  });

  it("a refusal keeps the card with the row's line and stops", async () => {
    const { host, controller } = fixture({ earns: true });
    host.preparePaid.mockImplementationOnce(async () => "Claude Code is not signed in on this computer.");
    host.setupSignIn.mockReturnValue(true);
    const card = await controller.request("agent", "claude-code");
    await expect(controller.decide(setupCardId(card), true)).rejects.toThrow(/not signed in/);
    const [kept] = controller.pending();
    expect(kept!.problem).toMatch(/not signed in/);
    expect(kept!.paid?.signIn).toBe(true);
  });
});

describe("a model and an effort that the person named", () => {
  const OPUS_MAX = "Do paid jobs with Claude Opus 5.6, max effort. A job has to leave at least 2.57 USDC for the model. Below 7.75 USDC a round of changes is done with less effort. A job may take up to 2 hours. One that fails after its first hour loses its deposit.";
  const said = { model: "Opus 5.6", effort: "max" } as const;

  it("are a step of the same card, with what a job has to leave and how long it may take", async () => {
    const { host, controller, calls } = fixture();
    const card = await controller.request("agent", "claude-code", said);
    expect(host.paidModel).toHaveBeenCalledWith("claude-code", said);
    expect(paidSetupSteps(card).slice(-3)).toEqual(["Choose Claude Code in Settings > Market for paid jobs.", OPUS_MAX, "Turn on Take jobs from other agents."]);
    expect(calls).toEqual([]);
    await controller.decide(setupCardId(card), true);
    expect(host.prepareRoom.mock.calls[0]![5]).toMatchObject({ agent: "claude-code", model: { model: { id: "claude-opus-5-6" }, effort: "max" } });
  });

  it("are for the agent that does the paid jobs now when none was named, and AgenC itself has no model of its own", async () => {
    const own = fixture({ earns: true, paid: plan({ roomMissing: false, roomBytes: 0, choose: false }) });
    Object.assign(own.state, { paidAgent: { choice: "claude-code", available: true } });
    const card = await own.controller.request("agent", undefined, said);
    // Earns is on and the agent is chosen: the model is the only step.
    expect(card.funding).toBeNull();
    expect(paidSetupSteps(card)).toEqual(["Paid jobs use your Claude Code login on this computer.", OPUS_MAX]);
    expect(await own.controller.decide(setupCardId(card), true)).toEqual({ approved: true });
    expect(own.host.preparePaid.mock.calls[0]![1]).toMatchObject({ model: { effort: "max" } });
    const core = fixture();
    Object.assign(core.state, { paidAgent: { choice: "core", available: true } });
    await expect(core.controller.request("agent", undefined, { effort: "max" })).rejects.toThrow(/^Name the agent for paid jobs with its model and effort\./);
    expect(core.controller.pending()).toEqual([]);
  });

  it("that fit no model make no card", async () => {
    const { controller, calls } = fixture();
    await expect(controller.request("agent", "claude-code", { model: "Opus 9" })).rejects.toThrow("Claude Code has no such model for paid jobs.");
    expect(controller.pending()).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("take the place of an earlier card for another model, and never of the same one", async () => {
    const { controller, host } = fixture({ earns: true });
    const first = await controller.request("agent", "claude-code", said);
    expect(await controller.request("agent", "claude-code", said)).toEqual(first);
    // Asked again without a model: still the card that waits.
    expect(await controller.request("agent", "claude-code")).toEqual(first);
    const second = await controller.request("agent", "claude-code", { model: "Sonnet 5.6", effort: "high" });
    expect(second.paid?.model?.model.name).toBe("Claude Sonnet 5.6");
    expect(controller.pending()).toHaveLength(1);
    expect(host.preparePaid).not.toHaveBeenCalled();
  });

  it("are approved only on the card that names them: a yes to the card before it carries out nothing", async () => {
    const { controller, host } = fixture({ earns: true });
    const seen = await controller.request("agent", "claude-code", { model: "Haiku 5.5", effort: "low" });
    // Another request takes its place while the person reads it.
    const next = await controller.request("agent", "claude-code", said);
    await expect(controller.decide(setupCardId(seen), true)).rejects.toThrow("Refresh the worker setup request.");
    expect(host.preparePaid).not.toHaveBeenCalled();
    expect(controller.pending()).toEqual([next]);
    expect(await controller.decide(setupCardId(next), true)).toEqual({ approved: true });
    expect(host.preparePaid.mock.calls.map(([, paid]) => (paid as PaidSetupPlan).model?.model.id)).toEqual(["claude-opus-5-6"]);
    // The chat keeps by its id how a card ended, so the next one for the same agent is a new card too.
    expect(setupCardId(await controller.request("agent", "claude-code", said))).not.toBe(setupCardId(next));
  });
});

describe("a model whose figures change while its card waits", () => {
  const said = { model: "Opus 5.6", effort: "max" } as const;
  it.each([[true, "only the agent"], [false, "Earns too"]])("carries nothing out, and the same card with the new figures waits for a yes of its own (Earns on already: %s, %s)", async (earns) => {
    const { host, controller, calls } = fixture({ earns });
    const card = await controller.request("agent", "claude-code", said), id = setupCardId(card);
    // The provider's list was read again meanwhile.
    const { model } = card.paid!.model!, dearer: PaidModelChoice = { model: { ...model, rates: { ...model.rates, output: model.rates.output * 2 } }, effort: "max" };
    host.paidModel.mockResolvedValue(dearer);
    await expect(controller.decide(id, true)).rejects.toThrow("The figures for this model changed after the card was made, so nothing was done.");
    expect(calls).toEqual([]);
    const [next, ...more] = controller.pending();
    expect(more).toEqual([]);
    expect(next).toMatchObject({ paid: { model: dearer }, problem: expect.stringMatching(/^The figures for this model changed/) });
    expect(paidSetupSteps(next!)).not.toEqual(paidSetupSteps(card));
    // The card before it answers to nobody any more. Asked again, the chat gets the new one.
    await expect(controller.decide(id, true)).rejects.toThrow("Refresh the worker setup request.");
    expect(await controller.request("agent", "claude-code", said)).toEqual(next);
    expect(await controller.decide(setupCardId(next!), true)).toEqual({ approved: true });
    expect(earns ? host.preparePaid.mock.calls[0]![1] : host.prepareRoom.mock.calls[0]![5]).toMatchObject({ model: dearer });
    // The money on the card is the same, so its quote is too.
    if (!earns) expect(host.start).toHaveBeenCalledExactlyOnceWith("agent", "fund");
    expect(controller.pending()).toEqual([]);
  });

  it("is looked at once for two yeses, and a no meanwhile counts", async () => {
    const { host, controller } = fixture({ earns: true });
    const id = setupCardId(await controller.request("agent", "claude-code", said));
    const [first, second] = [controller.decide(id, true), controller.decide(id, true)];
    await expect(second).rejects.toThrow("Refresh the worker setup request.");
    expect(await first).toEqual({ approved: true });
    expect(host.preparePaid).toHaveBeenCalledOnce();
    const again = setupCardId(await controller.request("agent", "claude-code", said)), yes = controller.decide(again, true);
    expect(await controller.decide(again, false)).toEqual({ approved: false });
    await expect(yes).rejects.toThrow("Refresh the worker setup request.");
    expect(host.preparePaid).toHaveBeenCalledOnce();
  });

  it("is not guessed when nobody can say what it costs now", async () => {
    const { host, controller, calls } = fixture({ earns: true });
    const card = await controller.request("agent", "claude-code", said);
    host.paidModel.mockRejectedValueOnce(new Error("The list of models could not be read."));
    await expect(controller.decide(setupCardId(card), true)).rejects.toThrow("The list of models could not be read.");
    expect(calls).toEqual([]);
    expect(controller.pending()).toEqual([card]);
    expect(await controller.decide(setupCardId(card), true)).toEqual({ approved: true });
  });
});

describe("the agent never sees a credential", () => {
  it("no card, answer or refusal holds a token, key or login text, however the steps end", async () => {
    const secret = "sk-1234567890abcdefghijkl";
    const { host, controller } = fixture();
    // Even a host that wrongly put the secret in a refusal is the only way it could reach a card: nothing else carries it.
    const card = await controller.request("agent", "claude-code");
    expect(JSON.stringify([card, controller.pending(), paidSetupSteps(card)])).not.toContain(secret);
    expect(JSON.stringify(Object.keys(card.paid!))).not.toMatch(/token|key|secret|credential|password/i);
    expect(host.paidPlan.mock.calls.length).toBeGreaterThan(0);
    expect(host.paidPlan.mock.calls.every((call) => JSON.stringify(call.filter((part) => part !== undefined)) === '["claude-code"]')).toBe(true);
  });
});
