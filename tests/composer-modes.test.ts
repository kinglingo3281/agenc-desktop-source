import { describe, expect, it } from "vitest";

import {
  COMPOSER_ADD_MODES,
  composerModesAfterSend,
  composerModesAfterRuntimeAuthority,
  displayedComposerModes,
  isExclusiveMode,
  isStickyMode,
  modePrefix,
  stripModePrefixes,
  toggleComposerMode,
} from "../src/renderer/src/components/composerModes.js";

describe("composer modes", () => {
  it("does not offer the agent-owned TODO tool in Add", () => {
    expect(COMPOSER_ADD_MODES.map((mode) => mode.key)).toEqual([
      "goal",
      "swarm",
      "plan",
    ]);
    expect(COMPOSER_ADD_MODES.some((mode) => mode.label === "TODO")).toBe(false);
    expect(
      COMPOSER_ADD_MODES.some(
        (mode) => mode.hint === "Track this message with a task list",
      ),
    ).toBe(false);
  });

  it("defines TODO as a composable per-message mode", () => {
    expect(isExclusiveMode("todo")).toBe(false);
    expect(isStickyMode("todo")).toBe(false);
  });

  it("combines Swarm and TODO when Swarm is selected first", () => {
    const withSwarm = toggleComposerMode([], "swarm");
    const combined = toggleComposerMode(withSwarm, "todo");

    expect(combined).toEqual(["swarm", "todo"]);
    expect(modePrefix(combined)).toContain("Swarm mode is on");
    expect(modePrefix(combined)).toContain("TODO mode:");
  });

  it("combines Swarm and TODO when TODO is selected first", () => {
    const withTodo = toggleComposerMode([], "todo");
    const combined = toggleComposerMode(withTodo, "swarm");

    expect(combined).toEqual(["todo", "swarm"]);
    expect(modePrefix(combined)).toContain("Swarm mode is on");
    expect(modePrefix(combined)).toContain("TODO mode:");
  });

  it("keeps Goal exclusive in either selection direction", () => {
    expect(toggleComposerMode(["swarm", "todo"], "goal")).toEqual(["goal"]);
    expect(toggleComposerMode(["goal"], "todo")).toEqual(["todo"]);
  });

  it("emits both instructions and recovers the exact user text", () => {
    const userText = "Research oil markets,\nthen summarize them.";
    const combined = modePrefix(["todo", "swarm"]);

    expect(combined).toContain("Swarm mode is on");
    expect(combined).toContain(
      "required fields are exactly `message` and `task_name`",
    );
    expect(combined).toContain("TODO mode:");
    expect(combined).toContain("TodoWrite");
    expect(stripModePrefixes(`${combined}${userText}`)).toBe(userText);
  });

  it("names each mode's tools exactly, so Core has them in the first request", () => {
    // Core loads the tools these words name before it builds the request (agenc-core discoverComposerModeTools).
    const named = (key: string) => [...new Set(modePrefix([key]).match(/\b(?:EnterPlanMode|ExitPlanMode|AskUserQuestion|spawn_agent|TodoWrite)\b/gu))].sort();
    expect(named("plan")).toEqual(["AskUserQuestion", "EnterPlanMode", "ExitPlanMode"]);
    expect(named("swarm")).toEqual(["spawn_agent"]);
    expect(named("todo")).toEqual(["TodoWrite"]);
    expect(modePrefix(["goal"])).toBe("");
  });

  it("clears the per-message mode after send while retaining sticky modes", () => {
    // Swarm and Plan are conversation stances. Goal is a one-run request,
    // so a follow-up cannot silently start a new autonomous workflow.
    expect(composerModesAfterSend(["swarm", "todo", "plan"])).toEqual([
      "swarm",
      "plan",
    ]);
    expect(composerModesAfterSend(["swarm", "todo", "goal"])).toEqual(["swarm"]);
    expect(composerModesAfterSend(["todo"])).toEqual([]);
  });

  it("shows an agent-owned Plan mode without adding it to the armed prompt modes", () => {
    const armed = ["todo"];

    expect(displayedComposerModes(armed, ["plan"])).toEqual(["todo", "plan"]);
    expect(armed).toEqual(["todo"]);
    expect(modePrefix(armed)).not.toContain("Plan mode is on");
  });

  it("does not duplicate a Plan indicator already armed from Add", () => {
    const effective = composerModesAfterRuntimeAuthority(
      ["todo", "plan"],
      ["plan"],
    );

    expect(effective).toEqual(["todo"]);
    expect(displayedComposerModes(effective, ["plan"])).toEqual([
      "todo",
      "plan",
    ]);
    expect(modePrefix(effective)).not.toContain("Plan mode is on");
  });

  it("does not uncover sticky Plan after runtime exits", () => {
    const consumed = composerModesAfterRuntimeAuthority(["plan"], ["plan"]);

    expect(displayedComposerModes(consumed, [])).toEqual([]);
    expect(toggleComposerMode(consumed, "plan")).toEqual(["plan"]);
  });
});
