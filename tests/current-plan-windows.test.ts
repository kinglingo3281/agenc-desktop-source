/**
 * The account windows shown for an outside agent expire at their own reset
 * instant. These checks pin that boundary with one fixed clock reading.
 */
import { describe, expect, it } from "vitest";
import { currentPlanWindows } from "../src/renderer/src/outsideUsageView.js";
import type { PlanWindow } from "../src/shared/chatUsage.js";

const NOW = Date.UTC(2026, 10, 18, 12, 0, 0);
const planWindow = (id: string, resetsAt?: number): PlanWindow => ({
  id, label: id, usedPercent: 10, ...(resetsAt === undefined ? {} : { resetsAt }),
});

describe("currentPlanWindows", () => {
  it.each([
    { name: "one millisecond before it", resetsAt: NOW + 1, kept: true },
    { name: "exactly at it", resetsAt: NOW, kept: false },
    { name: "one millisecond after it", resetsAt: NOW - 1, kept: false },
  ])("treats the reset $name as the expiry boundary", ({ resetsAt, kept }) => {
    const row = planWindow(`reset-${resetsAt}`, resetsAt);

    const result = currentPlanWindows([row], NOW);

    if (kept) {
      expect(result).toHaveLength(1);
      expect(result[0]).toBe(row);
    } else {
      expect(result).toEqual([]);
    }
  });

  it("keeps only the window still before its reset when both sides of the boundary are present", () => {
    const resettingSoon = planWindow("resetting-soon", NOW + 1);
    const justExpired = planWindow("just-expired", NOW - 1);

    expect(currentPlanWindows([resettingSoon, justExpired], NOW)).toEqual([resettingSoon]);
  });

  it("keeps a window with no reset time as the same object", () => {
    const noReset = planWindow("no-reset");

    const result = currentPlanWindows([noReset], NOW);

    expect(result).toHaveLength(1);
    expect(result[0]).toBe(noReset);
    expect(result[0]).not.toHaveProperty("resetsAt");
  });

  it("treats undefined input as no windows", () => {
    expect(currentPlanWindows(undefined, NOW)).toEqual([]);
  });

  it("returns an empty result for an empty window list", () => {
    expect(currentPlanWindows([], NOW)).toEqual([]);
  });

  it("keeps the input order stable without mutating the input", () => {
    const input = Object.freeze([
      Object.freeze(planWindow("expired-first", NOW - 200)),
      Object.freeze(planWindow("current-first", NOW + 100)),
      Object.freeze(planWindow("no-reset")),
      Object.freeze(planWindow("exact-reset", NOW)),
      Object.freeze(planWindow("current-second", NOW + 300)),
    ] as const);
    const before = input.map(row => ({ ...row }));

    const result = currentPlanWindows(input, NOW);

    expect(result.map(row => row.id)).toEqual(["current-first", "no-reset", "current-second"]);
    expect(input).toEqual(before);
    expect(result).not.toBe(input);
    expect(result[0]).toBe(input[1]);
    expect(result[1]).toBe(input[2]);
    expect(result[2]).toBe(input[4]);
  });
});
