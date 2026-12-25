/** Settings > Market: the model and the effort of paid jobs, picked with the keyboard as well, and what each choice says. */
import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installMiniDom, MiniEvent, type MiniElement } from "./helpers/mini-dom.js";
import { PaidAgentRow } from "../src/renderer/src/components/market/PaidAgentRow.js";
import type { MarketEarningState } from "../src/shared/market.js";
import { coreJobCents, effortFor, leastJobCents, paidModelLine } from "../src/shared/paidAgent.js";
import { listedProvider, modelsFor, reviewedModels, startingModels, type PaidEffort, type PaidModel, type PaidModelChoice } from "../src/shared/paidModels.js";
import { paidRoomAgents, type PaidAgentChoice, type PaidRoomAgent } from "../src/shared/paidRoomAgents.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); vi.unstubAllGlobals(); });

const model = (id: string): PaidModel => (Object.values(reviewedModels).flat() as PaidModel[]).find((row) => row.id === id)!;
const many: PaidModel[] = Array.from({ length: 40 }, (_, i) => ({ ...startingModels.opencode.model, id: `maker/model-${i + 1}`, name: `Model ${i + 1}` }));
type Paid = NonNullable<MarketEarningState["paidAgent"]>;

/** The row with the state it was given, and the state that each save answers with. */
async function settings(start: Partial<Paid>, api: object = {}) {
  const dom = installMiniDom();
  vi.stubGlobal("getComputedStyle", () => ({ width: "0px", height: "0px" }));
  let paid: Paid = { choice: "claude-code", available: true, ...start };
  const saves: Array<readonly [PaidAgentChoice, string | undefined, PaidEffort | undefined]> = [];
  Object.assign(dom.window, { agenc: {
    marketPaidModels: async () => ({ ok: true, models: many }),
    marketSetPaidModel: async (agent: PaidAgentChoice, id: string | undefined, effort: PaidEffort | undefined) => {
      saves.push([agent, id, effort]);
      const row = agent === "core" ? undefined : [...modelsFor(agent), ...many].find((one) => one.id === id);
      paid = agent === "core" ? { ...paid, core: { ...paid.core!, effort } } : { ...paid, model: { model: row!, ...(effort !== undefined && { effort }) } };
      return { ok: true, state: { paidAgent: paid } };
    },
    ...api,
  } });
  const { createRoot } = await import("react-dom/client");
  const box = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(box as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  const draw = () => root.render(createElement(PaidAgentRow, { state: paid, onSaved: (state: MarketEarningState) => { paid = state.paidAgent!; draw(); } }));
  await act(async () => draw());
  const list = (name: "Model" | "Effort") => box.querySelectorAll(".select-trigger").find((one) => one.getAttribute("aria-label") === `${name} for paid jobs`);
  const key = (name: string) => act(async () => { dom.document.activeElement.dispatchEvent(new MiniEvent("keydown", { key: name })); });
  return {
    saves, key, list, box,
    shown: (name: "Model" | "Effort") => list(name)?.querySelector(".select-label")?.textContent,
    open: async (name: "Model" | "Effort") => { list(name)!.focus(); await key("ArrowDown"); },
    entries: () => box.querySelectorAll('[role="option"]').map((entry: MiniElement) => entry.getAttribute("aria-label")),
    at: () => dom.document.activeElement.getAttribute("aria-label"),
    press: (label: string) => act(async () => { box.querySelectorAll('[role="option"]').find((entry) => entry.getAttribute("aria-label") === label)!.dispatchEvent(new MiniEvent("click")); }),
    type: async (text: string) => act(async () => { const field = box.querySelector(".select-search")!; (field as unknown as { value: string }).value = text; field.dispatchEvent(new MiniEvent("input")); }),
    text: () => box.textContent,
  };
}

describe("the two lists", () => {
  it.each(Object.keys(paidRoomAgents) as PaidRoomAgent[])("are there for %s, with what a job has to leave", async (agent) => {
    const row = await settings({ choice: agent, codexAvailable: true, chatgptConfigured: true, model: startingModels[agent],
      profiles: [{ id: agent as never, saved: true }] });
    const { model: started, effort } = startingModels[agent];
    expect(row.shown("Model")).toBe(started.name);
    expect(row.list("Effort") !== undefined).toBe(started.efforts.length > 0);
    expect(row.text()).toMatch(/A job has to leave at least \d+\.\d\d USDC for the model\. (?:(?:From|Below) \d+\.\d\d USDC [a-z ]+\. )?A job may take up to \d+ minutes\./);
    await row.open("Model");
    const names = (listedProvider(agent) === null ? modelsFor(agent) : [started, ...many]).map((one) => one.name);
    expect(row.entries()).toEqual(names);
    if (effort !== undefined) {
      await row.key("Escape");
      await row.open("Effort");
      expect(row.entries()).toHaveLength(started.efforts.length);
    }
  });

  it("take Opus 5.6 at max effort with the keyboard alone, and say its price and its time", async () => {
    const row = await settings({ model: startingModels["claude-code"] });
    // Haiku 4.5 has no effort to choose.
    expect(row.list("Effort")).toBeUndefined();
    await row.open("Model");
    expect(row.at()).toBe("Claude Haiku 4.5");
    await row.key("Home");
    await row.key("ArrowDown");
    expect(row.at()).toBe("Claude Opus 5.6");
    await row.key("Enter");
    expect(row.saves).toEqual([["claude-code", "claude-opus-5-6", "medium"]]);
    expect([row.shown("Model"), row.shown("Effort")]).toEqual(["Claude Opus 5.6", "Medium"]);
    await row.open("Effort");
    expect(row.entries()).toEqual(["Low", "Medium", "High", "Extra high", "Max"]);
    await row.key("End");
    await row.key("Enter");
    expect(row.saves.at(-1)).toEqual(["claude-code", "claude-opus-5-6", "max"]);
    expect(row.shown("Effort")).toBe("Max");
    expect(row.text()).toContain("A job has to leave at least 2.57 USDC for the model. Below 7.75 USDC a round of changes is done with less effort. A job may take up to 2 hours. One that fails after its first hour loses its deposit.");
  });

  it("keep the effort for a model that has it, and else take the one it has by itself", async () => {
    expect(effortFor(model("claude-sonnet-5-6"), "max")).toBe("max");
    expect(effortFor(model("grok-4.7"), "max")).toBe("high");
    expect(effortFor(model("claude-haiku-4-5-20251001"), "max")).toBeUndefined();
    const row = await settings({ model: { model: model("claude-opus-5-6"), effort: "max" } });
    await row.open("Model");
    await row.press("Claude Haiku 4.5");
    expect(row.saves).toEqual([["claude-code", "claude-haiku-4-5-20251001", undefined]]);
    expect(row.list("Effort")).toBeUndefined();
    // The same entry again changes nothing.
    await row.open("Model");
    await row.press("Claude Haiku 4.5");
    expect(row.saves).toHaveLength(1);
  });

  it("show a choice while it is checked, keep the focus, and take no other one meanwhile", async () => {
    let answer: (value: object) => void = () => {};
    const saves: unknown[] = [];
    const row = await settings({ model: startingModels["claude-code"] }, {
      marketSetPaidModel: (...choice: unknown[]) => { saves.push(choice); return new Promise((resolve) => { answer = resolve; }); } });
    await row.open("Model");
    await row.key("Home");
    await row.key("Enter");
    expect(row.shown("Model")).toBe("Claude Fable 5.2");
    expect(row.at()).toBe("Model for paid jobs");
    expect(row.text()).toContain("Checking this model with your account…");
    await row.open("Model");
    await row.press("Claude Opus 5.6");
    expect(saves).toHaveLength(1);
    await act(async () => answer({ ok: false, message: "Your account cannot use this model.", state: {} }));
    expect(row.shown("Model")).toBe("Claude Haiku 4.5");
    expect(row.text()).not.toContain("Checking");
  });

  it("say why a choice was not saved, and keep what was chosen before", async () => {
    const row = await settings({ model: startingModels["claude-code"] }, {
      marketSetPaidModel: async () => ({ ok: false, message: "Your account cannot use this model.", state: {} }) });
    await row.open("Model");
    await row.press("Claude Fable 5.2");
    expect(row.box.querySelector('[role="alert"]')!.textContent).toBe("Your account cannot use this model.");
    expect(row.shown("Model")).toBe("Claude Haiku 4.5");
  });

  it("ask for the model again when nobody can read the last one", async () => {
    const row = await settings({ model: null });
    expect(row.shown("Model")).toBe("Choose a model");
    expect(row.text()).toContain("Choose the model for paid jobs again.");
    expect(row.text()).not.toContain("USDC");
    expect(row.list("Effort")).toBeUndefined();
    await row.open("Model");
    await row.press("Claude Sonnet 5.6");
    expect(row.saves).toEqual([["claude-code", "claude-sonnet-5-6", "medium"]]);
    expect(row.text()).not.toContain("again");
  });

  it("are not there while another agent is only picked, nor for a choice that does not open", async () => {
    const row = await settings({ choice: "claude-code", codexAvailable: true, model: startingModels["claude-code"] });
    await act(async () => { row.box.querySelector(".select-trigger")!.dispatchEvent(new MiniEvent("click")); });
    await row.press("Codex (OpenAI API key)");
    expect(row.list("Model")).toBeUndefined();
    expect((await settings({ model: startingModels["claude-code"], locked: { earlierKey: false } })).list("Model")).toBeUndefined();
  });
});

describe("a long list", () => {
  const start: Partial<Paid> = { choice: "opencode", model: startingModels.opencode, profiles: [{ id: "opencode", saved: true }] };

  it("has a search field that takes the first key, and the arrows and Enter lead on from it", async () => {
    const row = await settings(start);
    await row.open("Model");
    expect(row.at()).toBe("Search models");
    expect(row.entries()).toHaveLength(41);
    await row.type("maker model-3");
    // By every word, in the name or in the provider's own id.
    expect(row.entries()).toEqual(["Model 3", ...Array.from({ length: 10 }, (_, i) => `Model ${30 + i}`)]);
    await row.type("maker 12");
    expect(row.entries()).toEqual(["Model 12"]);
    await row.type("nothing like it");
    expect(row.entries()).toEqual([]);
    expect(row.text()).toContain("Nothing found.");
    await row.key("ArrowDown");
    await row.key("Enter");
    expect(row.saves).toEqual([]);
    await row.type("maker model-3");
    await row.key("ArrowDown");
    expect(row.at()).toBe("Model 3");
    await row.key("ArrowDown");
    expect(row.at()).toBe("Model 30");
    await row.key("ArrowUp");
    await row.key("ArrowUp");
    expect(row.at()).toBe("Search models");
    await row.key("Enter");
    expect(row.saves).toEqual([["opencode", "maker/model-3", "high"]]);
    // Opened again it starts with the whole list.
    await row.open("Model");
    expect(row.entries()).toHaveLength(40);
  });

  it("that cannot be read says so and is asked for again, with the chosen model still there", async () => {
    let answers = 0;
    const row = await settings(start, { marketPaidModels: async () => (++answers === 1 ? { ok: false, message: "The list of models could not be read." } : { ok: true, models: many }) });
    expect(row.text()).toContain("The list of models could not be read.");
    expect(row.shown("Model")).toBe("DeepSeek V4.1 Flash");
    await act(async () => { row.box.querySelector(".market-take-jobs-retry")!.dispatchEvent(new MiniEvent("click")); });
    expect(row.text()).not.toContain("could not be read");
    await row.open("Model");
    expect(row.entries()).toHaveLength(41);
  });
});

describe("AgenC's own jobs", () => {
  it("have an effort and no model of their own", async () => {
    const row = await settings({ choice: "core", core: { provider: "openai", model: "gpt-6.2-sol" } });
    expect(row.list("Model")).toBeUndefined();
    expect(row.shown("Effort")).toBe("The model's own");
    expect(row.text()).toContain("Paid jobs use the default model of Settings > Providers. A job may take up to 13 minutes.");
    await row.open("Effort");
    expect(row.entries()).toEqual(["The model's own", "Low", "Medium", "High", "Extra high", "Max"]);
    await row.press("Max");
    expect(row.saves).toEqual([["core", undefined, "max"]]);
    expect(row.text()).toContain("A job may take up to 2 hours.");
    await row.open("Effort");
    await row.press("The model's own");
    expect(row.saves.at(-1)).toEqual(["core", undefined, undefined]);
  });

  it("say what a job has to leave for the model, once an effort is chosen", async () => {
    // What the room's check tells the wallet for Opus 5.6 at max effort (`coreJobSetting`).
    const row = await settings({ choice: "core", core: { provider: "anthropic", model: "claude-opus-5-6", effort: "max", leastCents: 140 } });
    expect(row.text()).toContain("Paid jobs use the default model of Settings > Providers. A job has to leave at least 2.32 USDC for the model. " +
      "6.21 USDC is always enough. A job may take up to 2 hours. One that fails after its first hour loses its deposit.");
    expect((await settings({ choice: "core", core: { provider: "anthropic", model: "claude-opus-5-6" } })).text()).not.toContain("has to leave");
  });

  it("have their effort chosen again when what was saved cannot be read", async () => {
    const row = await settings({ choice: "core", core: { provider: "openai", model: "gpt-6.2-sol", effort: null } });
    expect(row.text()).toContain("Choose the effort for paid jobs again.");
    expect(row.shown("Effort")).toBe("Choose an effort");
    await row.open("Effort");
    await row.press("The model's own");
    expect(row.saves).toEqual([["core", undefined, undefined]]);
    expect(row.text()).not.toContain("again.");
    expect(row.shown("Effort")).toBe("The model's own");
  });

  it("show no effort for a model without one", async () => {
    expect((await settings({ choice: "core", core: { provider: "somebody", model: "a-model-nobody-knows" } })).list("Effort")).toBeUndefined();
  });
});

it("names what the wallet takes AgenC's own job for, and what is enough for one with a file that a person picked", () => {
  // Measured with the wallet's own `admissionRounds` (agenc-worker): from `least` on it takes a plain job, from `enough` on every one.
  const wallet: Record<number, readonly [number, number]> = { 1: [1, 5], 9: [13, 37], 25: [41, 108], 41: [67, 181], 140: [232, 621] };
  for (const [call, [least, enough]] of Object.entries(wallet)) expect(coreJobCents(Number(call)), call).toEqual({ least, enough });
});

it("names what the wallet takes a job for, with two rounds of changes held back", () => {
  // Measured with the wallet's own rule (agenc-protocol, `supportsService` with `reserveRevisionBudget`): from here on it takes every job.
  const wallet: Record<PaidRoomAgent, number> = {
    "claude-code": 12, grok: 45, opencode: 1, "opencode-go": 20, hermes: 1, dsh: 10, antigravity: 50, "antigravity-business": 50,
    "codex-api": 7, "codex-plan": 1, "pi-openai": 1, "pi-anthropic": 30, "pi-opencode": 1, "pi-opencode-go": 15,
  };
  for (const [agent, cents] of Object.entries(wallet) as [PaidRoomAgent, number][]) expect(leastJobCents(agent, startingModels[agent]), agent).toBe(cents);
  const opusMax: PaidModelChoice = { model: model("claude-opus-5-6"), effort: "max" };
  expect([leastJobCents("claude-code", opusMax), leastJobCents("pi-anthropic", opusMax)]).toEqual([257, 247]);
});

it("says in one sentence what a job pays for when its buyer asks for changes", () => {
  const opus = model("claude-opus-5-6");
  const said = (agent: PaidRoomAgent, choice: PaidModelChoice) => /USDC for the model\. (.*?)A job may take/.exec(paidModelLine(agent, choice))![1]!.trim();
  expect(said("claude-code", { model: opus, effort: "max" })).toBe("Below 7.75 USDC a round of changes is done with less effort.");
  expect(said("pi-anthropic", { model: opus, effort: "max" })).toBe("Below 7.45 USDC a round of changes is done with less effort.");
  // Claude Code and Codex take a job that pays for its first round. A fifth of it can be too little even for the least effort.
  expect(said("claude-code", { model: opus, effort: "medium" })).toBe("From 1.45 USDC on it pays for a round of changes too, below 2.35 USDC with less effort.");
  expect(said("claude-code", { model: opus, effort: "low" })).toBe("From 1.45 USDC on it pays for a round of changes too.");
  expect(said("claude-code", startingModels["claude-code"])).toBe("From 0.40 USDC on it pays for a round of changes too.");
  // What every job that is taken pays for needs no word.
  for (const agent of ["pi-anthropic", "opencode", "hermes", "codex-plan"] as const) expect(said(agent, startingModels[agent]), agent).toBe("");
});

it("says a Google login's job ends before the login does", () => {
  const neon: PaidModelChoice = { model: model("gemini-4-neon"), effort: "xhigh" };
  expect(paidModelLine("antigravity", neon)).toContain("A job may take up to 1 hour.");
  expect(paidModelLine("antigravity-business", neon)).toContain("A job may take up to 45 minutes.");
  for (const agent of Object.keys(paidRoomAgents) as PaidRoomAgent[]) for (const row of modelsFor(agent)) for (const effort of row.efforts)
    expect(paidModelLine(agent, { model: row, effort })).not.toMatch(/NaN|undefined|—|\breal\b/);
});
