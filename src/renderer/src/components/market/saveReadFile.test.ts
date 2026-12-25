// A file a view read in parts and checked is saved through the app, never by a link of the page.
import { createHash } from "node:crypto";
import { act, createElement, type ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import type { JobView } from "../../../../vendor/agenc-wallet/types.js";
import { SaveReadFile, type ReadFile } from "./SaveReadFile.js";
import { HeldResult } from "./HeldResult.js";
import { BuyerEvidence, CollectedDelivery } from "./JobExchangePanels.js";

afterEach(() => { vi.unstubAllGlobals(); });

type SaveResult =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly cancelled: true }
  | { readonly ok: false; readonly cancelled: false; readonly message: string };

type SaveCall = (name: string, bytes: Uint8Array) => Promise<SaveResult>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const settle = (action?: () => void) => act(async () => {
  action?.();
  await new Promise(resolve => setTimeout(resolve, 0));
});
const readFile = (text: string, name = "report.csv"): ReadFile => ({ name, bytes: Buffer.from(text) });

async function mountSaveReadFile(file: ReadFile, marketSaveReadFile: SaveCall) {
  const dom = installMiniDom();
  dom.window.agenc = { marketSaveReadFile };
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  let label = `Save verified ${file.name}`;
  const render = async (next: ReadFile) => {
    label = `Save verified ${next.name}`;
    await act(async () => { root.render(createElement(SaveReadFile, { file: next })); });
  };
  await render(file);
  return {
    dom,
    render,
    press: async () => {
      await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
    },
    unmount: async () => { await act(async () => root.unmount()); },
  };
}

const bytes = Buffer.from("order,total\n42,5.00\n");
const file = { name: "report.csv", type: "text/csv", bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
const hash = "2".repeat(64);
const parts: Record<string, Buffer> = { text: Buffer.from("Your report"), [file.name]: bytes, [file.sha256]: bytes };
const job = { id: "job_1", agentId: "agent", role: "buying", status: "delivered", task: "Task", acceptance: [], autoApproveAt: null, result: { text: "Your report", uri: null, hash, files: [file], verified: true } } as unknown as JobView;

async function marketCall(method: string, asked: { part: string; offset: number; hash?: string }) {
  const read = (part: Buffer) => ({ totalBytes: part.length, base64: part.toString("base64") });
  if (method === "jobs.exchange") return { ok: true, result: { text: "Your report", files: [file], hash, verified: true } };
  if (method === "work.inspect") return { ok: true, result: { ...read(parts[asked.part]!), hash: asked.hash, part: asked.part, next: null, files: [file], correctionCents: 0 } };
  if (method === "jobs.readDeliveryChunk") return { ok: true, result: { ...read(parts[asked.part]!), binding: { task: "Task", deliveryHash: hash }, manifest: "m", part: asked.part, offset: asked.offset } };
  return { ok: false, error: { code: "NOT_FOUND", message: "No." } };
}

const VIEWS: readonly [string, readonly string[], () => ReactElement][] = [
  ["a held result", ["Inspect full result", `report.csv (${bytes.length} bytes)`], () => createElement(HeldResult, { agentId: "agent", task: "Task", hash, refresh() {} })],
  ["a private delivery", ["Collect private delivery", "Read report.csv"], () => createElement(CollectedDelivery, { job, refresh() {} })],
  ["an inspected delivery", ["Inspect verified delivery", "report.csv"], () => createElement(BuyerEvidence, { job, refresh() {} })],
];

for (const [name, presses, view] of VIEWS) {
  it(`saves the checked bytes of ${name} and says where`, async () => {
    const dom = installMiniDom();
    const marketSaveReadFile = vi.fn(async () => ({ ok: true, path: "/home/you/report.csv" }));
    dom.window.agenc = { marketCall, marketSaveReadFile };
    const { createRoot } = await import("react-dom/client");
    const page = view();
    const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 40)); });
    try {
      await act(async () => { root.render(page); });
      for (const label of [...presses, "Save verified report.csv"]) {
        await act(async () => { buttonNamed(dom, label)!.dispatchEvent(new MiniEvent("click")); });
        await settle();
      }
      expect(dom.document.querySelectorAll("a")).toHaveLength(0);
      expect(marketSaveReadFile).toHaveBeenCalledOnce();
      const [savedName, saved] = marketSaveReadFile.mock.calls[0] as unknown as [string, Uint8Array];
      expect([savedName, Buffer.from(saved).toString()]).toEqual(["report.csv", bytes.toString()]);
      expect(dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    } finally { await act(async () => root.unmount()); }
  });
}

it("clears save feedback when same-length replacement bytes arrive under the same name", async () => {
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return Promise.resolve<SaveResult>({ ok: true, path: calls === 1 ? "/home/you/first-report.csv" : "/home/you/replacement-report.csv" });
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await settle();
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/first-report.csv");
    await mounted.render(readFile("other bytes"));
    expect(mounted.dom.document.body.textContent).not.toContain("Saved to /home/you/first-report.csv");
    expect(mounted.dom.document.querySelectorAll('[role="status"]')).toHaveLength(0);
    await mounted.press();
    await settle();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
    expect(Buffer.from(marketSaveReadFile.mock.calls[1]![1] as Uint8Array).toString()).toBe("other bytes");
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/replacement-report.csv");
  } finally { await mounted.unmount(); }
});

it("keeps a late success with the file it came from after same-name replacement", async () => {
  const first = deferred<SaveResult>();
  const second = deferred<SaveResult>();
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await mounted.render(readFile("other bytes"));
    await mounted.press();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
    await settle(() => second.resolve({ ok: true, path: "/home/you/replacement-report.csv" }));
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/replacement-report.csv");
    await settle(() => first.resolve({ ok: true, path: "/home/you/first-report.csv" }));
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/replacement-report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("Saved to /home/you/first-report.csv");
  } finally { await mounted.unmount(); }
});

it("keeps a late failure with the file it came from after same-name replacement", async () => {
  const first = deferred<SaveResult>();
  const second = deferred<SaveResult>();
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await mounted.render(readFile("other bytes"));
    await mounted.press();
    await settle(() => second.resolve({ ok: true, path: "/home/you/replacement-report.csv" }));
    await settle(() => first.resolve({ ok: false, cancelled: false, message: "The first file could not be saved there." }));
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/replacement-report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("The first file could not be saved there.");
  } finally { await mounted.unmount(); }
});

it("keeps a late rejection with the file it came from after same-name replacement", async () => {
  const first = deferred<SaveResult>();
  const second = deferred<SaveResult>();
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return calls === 1 ? first.promise : second.promise;
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await mounted.render(readFile("other bytes"));
    await mounted.press();
    await settle(() => second.resolve({ ok: true, path: "/home/you/replacement-report.csv" }));
    await settle(() => first.reject(new Error("The first save failed.")));
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/replacement-report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("The file could not be saved there.");
  } finally { await mounted.unmount(); }
});

it("keeps cancellation neutral", async () => {
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return Promise.resolve<SaveResult>(calls === 1 ? { ok: true, path: "/home/you/report.csv" } : { ok: false, cancelled: true });
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await settle();
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    await mounted.press();
    await settle();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("could not be saved");
  } finally { await mounted.unmount(); }
});

it("lets a failed save be retried", async () => {
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return Promise.resolve<SaveResult>(calls === 1
      ? { ok: false, cancelled: false, message: "The chosen folder is full." }
      : { ok: true, path: "/home/you/report.csv" });
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await settle();
    expect(mounted.dom.document.body.textContent).toContain("The chosen folder is full.");
    await mounted.press();
    await settle();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("The chosen folder is full.");
  } finally { await mounted.unmount(); }
});

it("prevents duplicate saves for a pending file", async () => {
  const first = deferred<SaveResult>();
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return calls === 1 ? first.promise : Promise.resolve<SaveResult>({ ok: true, path: "/home/you/report-again.csv" });
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    const button = buttonNamed(mounted.dom, "Save verified report.csv")!;
    await act(async () => {
      button.dispatchEvent(new MiniEvent("click"));
      button.dispatchEvent(new MiniEvent("click"));
    });
    expect(marketSaveReadFile).toHaveBeenCalledTimes(1);
    await settle(() => first.resolve({ ok: true, path: "/home/you/report.csv" }));
    await mounted.press();
    await settle();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
  } finally { await mounted.unmount(); }
});

it("lets a rejected save be retried", async () => {
  let calls = 0;
  const marketSaveReadFile = vi.fn((_name: string, _bytes: Uint8Array): Promise<SaveResult> => {
    calls += 1;
    return calls === 1
      ? Promise.reject(new Error("The folder went away."))
      : Promise.resolve<SaveResult>({ ok: true, path: "/home/you/report.csv" });
  });
  const mounted = await mountSaveReadFile(readFile("first bytes"), marketSaveReadFile);
  try {
    await mounted.press();
    await settle();
    expect(mounted.dom.document.body.textContent).toContain("The file could not be saved there.");
    await mounted.press();
    await settle();
    expect(marketSaveReadFile).toHaveBeenCalledTimes(2);
    expect(mounted.dom.document.body.textContent).toContain("Saved to /home/you/report.csv");
    expect(mounted.dom.document.body.textContent).not.toContain("The file could not be saved there.");
  } finally { await mounted.unmount(); }
});
