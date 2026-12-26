import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent, type MiniDom } from "../../../../../tests/helpers/mini-dom.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { JobAcceptance } from "./MarketJobs.js";

afterEach(() => { vi.unstubAllGlobals(); });

const makeJob = (role: JobView["role"], acceptance: readonly string[], id = "job_1"): JobView => ({
  id,
  role,
  acceptance: [...acceptance],
  title: "Fixture title that is not a check",
  request: "Fixture request that is not a check",
}) as unknown as JobView;

async function mount(viewJob: JobView, write: (text: string) => Promise<void> = async () => {}) {
  const dom = installMiniDom();
  const clipboardWrite = vi.fn(write);
  const marketCall = vi.fn(async () => { throw new Error("Market calls are not part of copying"); });
  dom.window.agenc = { clipboardWrite, marketCall };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const render = async (next: JobView) => act(async () => { root.render(createElement(JobAcceptance, { job: next })); });
  await render(viewJob);
  return { dom, root, clipboardWrite, marketCall, render };
}

async function pressCopyChecks(dom: MiniDom) {
  const button = buttonNamed(dom, "Copy checks");
  expect(button).toBeDefined();
  await act(async () => {
    button!.dispatchEvent(new MiniEvent("click"));
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

describe("copying a job's displayed checks", () => {
  it.each(["buying", "working"] as const)("copies only the checks in order for a %s job", async role => {
    const punctuation = "Keep punctuation: 100%, café — 中文 🙂!";
    const repeated = "Repeat this line.";
    const outputLine = "Agreed outputs v1: at least one file; required files: result.md";
    const shownOutputLine = "This file has to come: result.md";
    const viewJob = makeJob(role, [punctuation, repeated, outputLine, repeated]);
    const page = await mount(viewJob);
    try {
      expect(page.dom.document.body.textContent).toContain(role === "buying" ? "Checks you asked for" : "Checks the buyer asked for");
      expect([...page.dom.document.querySelector(".market-acceptance")!.querySelectorAll("li")].map(row => row.textContent)).toEqual([
        punctuation, repeated, shownOutputLine, repeated,
      ]);
      await pressCopyChecks(page.dom);
      expect(page.clipboardWrite).toHaveBeenCalledTimes(1);
      expect(page.clipboardWrite).toHaveBeenCalledWith([punctuation, repeated, shownOutputLine, repeated].join("\n"));
      expect(page.marketCall).not.toHaveBeenCalled();
      expect(page.clipboardWrite.mock.calls[0]![0]).not.toContain("Fixture title");
      expect(page.clipboardWrite.mock.calls[0]![0]).not.toContain("Fixture request");
      const status = page.dom.document.querySelector('[role="status"]');
      expect(status?.textContent).toBe("Copied");
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(buttonNamed(page.dom, "Copy checks")).toBeDefined();
    } finally {
      await act(async () => page.root.unmount());
    }
  });

  it.each([
    { acceptance: [] as readonly string[] },
    { acceptance: [" ", ""] },
    { acceptance: ["Agreed outputs v1: text-only delivery allowed; no required files"] },
  ])("hides the button when no checks are displayed", async ({ acceptance }) => {
    const page = await mount(makeJob("buying", acceptance));
    try {
      expect(buttonNamed(page.dom, "Copy checks")).toBeUndefined();
      expect(page.dom.document.querySelector(".market-acceptance")).toBeNull();
    } finally {
      await act(async () => page.root.unmount());
    }
  });

  it("says when the clipboard refuses", async () => {
    const page = await mount(makeJob("working", ["A check"]), async () => { throw new Error("clipboard refused"); });
    try {
      await pressCopyChecks(page.dom);
      expect(page.clipboardWrite).toHaveBeenCalledWith("A check");
      const status = page.dom.document.querySelector('[role="status"]');
      expect(status?.textContent).toBe("Copy failed");
      expect(status?.getAttribute("class")).toContain("market-warn");
    } finally {
      await act(async () => page.root.unmount());
    }
  });

  it("clears the copy feedback when the job changes", async () => {
    const first = makeJob("buying", ["First check"], "job_1");
    const second = makeJob("buying", ["Second check"], "job_2");
    const page = await mount(first);
    try {
      await pressCopyChecks(page.dom);
      expect(page.dom.document.querySelector('[role="status"]')?.textContent).toBe("Copied");
      await page.render(second);
      expect(page.dom.document.querySelector('[role="status"]')).toBeNull();
      expect(buttonNamed(page.dom, "Copy checks")).toBeDefined();
      await pressCopyChecks(page.dom);
      expect(page.clipboardWrite).toHaveBeenLastCalledWith("Second check");
      expect(page.dom.document.querySelector('[role="status"]')?.textContent).toBe("Copied");
    } finally {
      await act(async () => page.root.unmount());
    }
  });
});
