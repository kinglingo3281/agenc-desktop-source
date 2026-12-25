import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { DisplayAttachment as Attachment } from "../src/shared/types.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const id = "c".repeat(64);
function tableBody(title = "Quarterly report", name = "alpha") {
  return {
    version: 1,
    title,
    columns: [{ key: "name", label: "Name" }, { key: "value", label: "Value" }],
    rows: [{ name, value: 12.5 }],
  };
}
const csvFor = (name: string) => `"Name","Value"\r\n"${name}","12.5"`;

function attachment(data: unknown): Attachment {
  return { kind: "table", id, digest: id, title: "Quarterly report", mimeType: "application/vnd.agenc.table+json", size: 100, data };
}

function deferred() {
  let resolve!: () => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<void>((resolvePromise, rejectPromise) => {
    resolve = () => resolvePromise();
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function mountTable(initial: unknown = tableBody()) {
  const dom = installMiniDom();
  const clipboardWrite = vi.fn(async (_text: string) => {});
  dom.window.agenc = { platform: "darwin", clipboardWrite };
  const { createRoot } = await import("react-dom/client");
  const { DisplayAttachment } = await import("../src/renderer/src/components/DisplayAttachment.js");
  const host = dom.document.body.appendChild(dom.document.createElement("div"));
  const root = createRoot(host as unknown as Element);
  const render = (data: unknown) => act(async () => {
    root.render(createElement(DisplayAttachment, {
      attachment: attachment(data), toolName: "Reports", sessionId: "session-1", onOpenImage: () => {},
    }));
  });
  await render(initial);
  const click = async (label: string) => {
    const button = buttonNamed(dom, label);
    if (button === undefined) throw new Error(`Missing button: ${label}`);
    await act(async () => { button.dispatchEvent(new MiniEvent("click")); });
  };
  const status = () => dom.document.querySelector('[role="status"]')?.textContent ?? null;
  return {
    dom,
    clipboardWrite,
    render,
    click,
    status,
    unmount: () => act(async () => root.unmount()),
  };
}

const resolveCopy = async (copy: { readonly resolve: () => void }) => act(async () => {
  copy.resolve();
  await Promise.resolve();
});
const rejectCopy = async (copy: { readonly reject: (reason?: unknown) => void }) => act(async () => {
  copy.reject(new Error("Clipboard unavailable"));
  await Promise.resolve();
});
const advance = async (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("reports a rejected copy and retries it, showing success only after the clipboard resolves", async () => {
  const box = await mountTable();
  try {
    vi.useFakeTimers();
    const first = deferred();
    const retry = deferred();
    box.clipboardWrite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => retry.promise);

    await box.click("Copy CSV");
    expect(box.clipboardWrite).toHaveBeenCalledExactlyOnceWith(csvFor("alpha"));
    expect(buttonNamed(box.dom, "Copied")).toBeUndefined();
    expect(box.status()).toBe("");

    await rejectCopy(first);
    expect(box.status()).toBe("Copy failed");
    expect(box.dom.document.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");
    expect(buttonNamed(box.dom, "Retry")).toBeDefined();

    await box.click("Retry");
    expect(box.clipboardWrite).toHaveBeenCalledTimes(2);
    expect(box.status()).toBe("");
    expect(buttonNamed(box.dom, "Copied")).toBeUndefined();

    await resolveCopy(retry);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();
    expect(box.status()).toBe("");
    await advance(1500);
    expect(buttonNamed(box.dom, "Copy CSV")).toBeDefined();
  } finally { await box.unmount(); }
});

it("uses only the newest clipboard result when successive copies are pending", async () => {
  const box = await mountTable();
  try {
    const first = deferred();
    const second = deferred();
    box.clipboardWrite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);

    await box.click("Copy CSV");
    await box.click("Copy CSV");
    expect(box.clipboardWrite).toHaveBeenCalledTimes(2);

    await resolveCopy(first);
    expect(buttonNamed(box.dom, "Copied")).toBeUndefined();
    expect(box.status()).toBe("");

    await rejectCopy(second);
    expect(box.status()).toBe("Copy failed");
    expect(buttonNamed(box.dom, "Copied")).toBeUndefined();
  } finally { await box.unmount(); }
});

it("does not let an earlier success timer clear feedback for a successive copy", async () => {
  const box = await mountTable();
  try {
    vi.useFakeTimers();
    const first = deferred();
    const second = deferred();
    box.clipboardWrite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);

    await box.click("Copy CSV");
    await resolveCopy(first);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();

    await advance(1000);
    await box.click("Copied");
    await resolveCopy(second);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();

    await advance(600);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();
    await advance(1000);
    expect(buttonNamed(box.dom, "Copy CSV")).toBeDefined();
  } finally { await box.unmount(); }
});

it("ignores a copy that finishes after switching tables and copies the replacement table", async () => {
  const box = await mountTable(tableBody("First table", "alpha"));
  try {
    vi.useFakeTimers();
    const first = deferred();
    const second = deferred();
    box.clipboardWrite.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);

    await box.click("Copy CSV");
    expect(box.clipboardWrite).toHaveBeenNthCalledWith(1, csvFor("alpha"));
    await box.render(tableBody("Replacement table", "beta"));
    expect(box.dom.document.querySelector("caption")!.textContent).toBe("Replacement table");
    expect(box.status()).toBe("");

    await resolveCopy(first);
    expect(buttonNamed(box.dom, "Copied")).toBeUndefined();
    expect(box.status()).toBe("");

    await box.click("Copy CSV");
    expect(box.clipboardWrite).toHaveBeenNthCalledWith(2, csvFor("beta"));
    await resolveCopy(second);
    expect(buttonNamed(box.dom, "Copied")).toBeDefined();
  } finally { await box.unmount(); }
});

it("ignores clipboard completion after unmount", async () => {
  const box = await mountTable();
  vi.useFakeTimers();
  const pending = deferred();
  box.clipboardWrite.mockImplementationOnce(() => pending.promise);
  await box.click("Copy CSV");
  await box.unmount();

  await resolveCopy(pending);
  await advance(2000);
  expect(box.dom.document.querySelector(".display-table")).toBeNull();
});
