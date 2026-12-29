import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { GitSetupRun } from "../../../shared/gitPanel.js";
import { installMiniDom } from "../../../../tests/helpers/mini-dom.js";
import { WorktreeSetupStep } from "./WorktreeSetupStep.js";

function fixture(state: GitSetupRun["state"], tail: string): GitSetupRun {
  return {
    state,
    startedAt: "2026-01-02T03:04:05.000Z",
    tail,
    ...(state === "running" ? { holds: true } : {}),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("announces setup state changes outside collapsed details without log output", async () => {
  vi.useFakeTimers();
  const dom = installMiniDom();
  const first = fixture("running", "synthetic setup log one");
  const refresh = fixture("running", "synthetic setup log two");
  const finished = fixture("passed", "synthetic completion log");
  const read = vi.fn()
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(refresh)
    .mockResolvedValueOnce(finished);
  Object.assign(dom.window, { agenc: { gitPanelSetupRun: read } });
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  try {
    await act(async () => root.render(createElement(WorktreeSetupStep, { cwd: "/synthetic/worktree" })));
    const details = dom.document.querySelector("details.worktree-setup-step");
    const status = dom.document.querySelector('[role="status"]');
    expect(details?.hasAttribute("open")).toBe(false);
    expect(status?.closest("details")).toBeNull();
    expect(status?.getAttribute("class")).toBe("visually-hidden");
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toBe("Worktree setup running, your message waits for it");
    expect(status?.textContent).not.toContain(first.tail);
    const announced = status?.firstChild;

    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(read).toHaveBeenCalledTimes(2);
    expect(details?.querySelector("pre")?.textContent).toBe(refresh.tail);
    expect(status?.textContent).toBe("Worktree setup running, your message waits for it");
    expect(status?.textContent).not.toContain(refresh.tail);
    expect(status?.firstChild).toBe(announced);

    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(read).toHaveBeenCalledTimes(3);
    expect(details?.querySelector("pre")?.textContent).toBe(finished.tail);
    expect(status?.textContent).toBe("Worktree setup passed");
    expect(status?.textContent).not.toContain(finished.tail);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    await act(async () => root.unmount());
  }
});
