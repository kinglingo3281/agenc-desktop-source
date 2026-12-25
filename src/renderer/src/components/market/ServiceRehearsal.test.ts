import { act, createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ServicePin } from "../../../../vendor/agenc-wallet/seller-terms.js";
import { buttonNamed, installMiniDom, MiniEvent } from "../../../../../tests/helpers/mini-dom.js";
import { ServiceRehearsal, type RehearseRequest } from "./ServiceRehearsal.js";

afterEach(() => { vi.unstubAllGlobals(); });

const pin: ServicePin = { digest: "service-version", runtimeDigest: "runtime", permissionDigest: "permissions", capabilities: "1" };
const finished = { pin, tools: ["python"], costUsd: 0.02, files: [{ name: "answer.txt", bytes: 6, sha256: "ab".repeat(32) }] };
const duplicateLine = (name: string) => `Duplicate input filename "${name}". Choose files with different names.`;

const file = (name: string, text: string) => new File([text], name, { type: "text/plain" });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause?: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function installDigestMock() {
  const digest = vi.fn(async (): Promise<ArrayBuffer> => new Uint8Array(32).buffer as ArrayBuffer);
  vi.stubGlobal("crypto", { subtle: { digest } });
  return digest;
}

async function renderRehearsal() {
  const dom = installMiniDom();
  vi.stubGlobal("Event", MiniEvent);
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(dom.document.body.appendChild(dom.document.createElement("div")) as unknown as Element);
  const rehearse = vi.fn(async (_draft: RehearseRequest, _sample: string) => finished);
  const changes: (ServicePin | null)[] = [];
  const settle = () => act(async () => { await new Promise<void>(resolve => setTimeout(resolve, 0)); });
  const alert = () => dom.document.querySelector('[role="alert"]')?.textContent ?? "";
  const choose = async (selected: File[]) => {
    await act(async () => {
      const field = dom.document.querySelector("input")! as unknown as { files: File[]; dispatchEvent(event: MiniEvent): void };
      field.files = selected;
      field.dispatchEvent(new MiniEvent("change"));
    });
    await settle();
  };
  const type = async (index: number, value: string) => {
    await act(async () => {
      const field = dom.document.querySelectorAll("textarea")[index]!;
      field.value = value;
      field.dispatchEvent(new MiniEvent("input"));
    });
  };
  const pressRehearse = async () => {
    await act(async () => {
      const button = buttonNamed(dom, "Rehearse");
      expect(button).toBeTruthy();
      button!.dispatchEvent(new MiniEvent("click"));
    });
    await settle();
  };
  await act(async () => root.render(createElement(ServiceRehearsal, {
    rehearse, onChange: chosen => { changes.push(chosen); }, disabled: false,
  })));
  return { dom, rehearse, changes, alert, choose, type, pressRehearse, settle,
    unmount: async () => { await act(async () => root.unmount()); } };
}

describe("duplicate service rehearsal input filenames", () => {
  it("rejects equal filenames with different contents before hashing", async () => {
    const digest = installDigestMock();
    const view = await renderRehearsal();
    try {
      await view.choose([file("same.py", "print('one')"), file("same.py", "print('two')")]);
      expect(digest).not.toHaveBeenCalled();
      expect(view.alert()).toBe(duplicateLine("same.py"));
      expect(buttonNamed(view.dom, "Rehearse")).toBeUndefined();
      expect(view.rehearse).not.toHaveBeenCalled();
      expect(view.changes).toEqual([null]);
    } finally { await view.unmount(); }
  });

  it("invalidates a finished rehearsal when a replacement selection has duplicates", async () => {
    installDigestMock();
    const view = await renderRehearsal();
    try {
      await view.choose([file("main.py", "print('ok')"), file("reference.txt", "reference")]);
      await view.type(0, "answer.txt");
      await view.type(1, "Write the answer.");
      await view.pressRehearse();
      expect(view.rehearse).toHaveBeenCalledTimes(1);
      expect(view.changes.at(-1)).toBe(pin);
      expect(view.dom.document.body.textContent).toContain("Rehearsal passed.");

      await view.choose([file("same.py", "print('one')"), file("same.py", "print('two')")]);
      expect(view.alert()).toBe(duplicateLine("same.py"));
      expect(view.changes.at(-1)).toBe(null);
      expect(view.dom.document.body.textContent).not.toContain("Rehearsal passed.");
      expect(buttonNamed(view.dom, "Rehearse")).toBeUndefined();
      expect(view.rehearse).toHaveBeenCalledTimes(1);
    } finally { await view.unmount(); }
  });

  it("recovers with a valid set and rehearses every chosen file under its own name", async () => {
    installDigestMock();
    const view = await renderRehearsal();
    try {
      await view.choose([file("same.py", "print('one')"), file("same.py", "print('two')")]);
      expect(view.alert()).toBe(duplicateLine("same.py"));

      await view.choose([file("main.py", "print('ok')"), file("reference.txt", "reference")]);
      expect(view.alert()).toBe("");
      expect(view.dom.document.body.textContent).toContain("main.py");
      expect(view.dom.document.body.textContent).toContain("reference.txt");
      await view.type(0, "answer.txt");
      await view.type(1, "Write the answer.");
      await view.pressRehearse();

      expect(view.rehearse).toHaveBeenCalledTimes(1);
      const [draft, sample] = view.rehearse.mock.calls[0]!;
      expect(sample).toBe("Write the answer.");
      expect(draft.entry).toBe("main.py");
      expect(draft.outputs).toEqual(["answer.txt"]);
      expect(draft.referenceFiles).toBe(true);
      expect(draft.files.map(each => each.name)).toEqual(["main.py", "reference.txt"]);
      expect(draft.files.map(each => new TextDecoder().decode(each.bytes))).toEqual(["print('ok')", "reference"]);
    } finally { await view.unmount(); }
  });

  it("keeps the duplicate rejection when an old hash finishes late", async () => {
    const digest = installDigestMock();
    const late = deferred<ArrayBuffer>();
    digest.mockImplementationOnce(() => late.promise);
    const view = await renderRehearsal();
    try {
      await view.choose([file("main.py", "print('late')")]);
      expect(digest).toHaveBeenCalledTimes(1);
      await view.choose([file("same.py", "print('one')"), file("same.py", "print('two')")]);
      expect(view.alert()).toBe(duplicateLine("same.py"));

      late.resolve(new Uint8Array(32).buffer as ArrayBuffer);
      await view.settle();
      expect(digest).toHaveBeenCalledTimes(1);
      expect(view.alert()).toBe(duplicateLine("same.py"));
      expect(buttonNamed(view.dom, "Rehearse")).toBeUndefined();
      expect(view.dom.document.querySelectorAll("li").some(row => row.textContent.includes("main.py"))).toBe(false);
      expect(view.changes.at(-1)).toBe(null);
      expect(view.rehearse).not.toHaveBeenCalled();
    } finally { await view.unmount(); }
  });

  it("keeps the count and byte limits ahead of hashing", async () => {
    const digest = installDigestMock();
    const view = await renderRehearsal();
    try {
      await view.choose(Array.from({ length: 15 }, (_, index) => file(`part-${index}.py`, "x")));
      expect(view.alert()).toBe("Choose up to 14 files totalling 4 MB.");
      const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], "big.py");
      await view.choose([big]);
      expect(view.alert()).toBe("Choose up to 14 files totalling 4 MB.");
      expect(digest).not.toHaveBeenCalled();
      expect(view.rehearse).not.toHaveBeenCalled();
    } finally { await view.unmount(); }
  });
});
