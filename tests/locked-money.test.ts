// What a person meets while the key to their money, or another saved value, does not open: the ways back in, one press
// at a time (src/main/earlierKey.ts, marketHost.restoreBackup).
import { act, createElement, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LockedKeyNotice } from "../src/renderer/src/components/LockedKeyNotice.js";
import { LockedMoney } from "../src/renderer/src/components/market/LockedMoney.js";
import { RestoreBackup } from "../src/renderer/src/components/market/RestoreBackup.js";
import { MarketSettings, marketConnectionLine } from "../src/renderer/src/components/market/MarketSettings.js";
import { LOCKED_CHOICE_LINE, PaidAgentRow } from "../src/renderer/src/components/market/PaidAgentRow.js";
import type { EarlierKeyResult } from "../src/shared/market.js";
import { buttonNamed, installMiniDom, MiniEvent } from "./helpers/mini-dom.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const undo of cleanup.splice(0)) await undo(); vi.unstubAllGlobals(); });

async function mount<P extends object>(component: ComponentType<P>, props: P, agenc: object = {}) {
  const dom = installMiniDom();
  Object.assign(dom.window, { agenc });
  const { createRoot } = await import("react-dom/client");
  const container = dom.document.createElement("div");
  dom.document.body.appendChild(container);
  const root = createRoot(container as unknown as Element);
  cleanup.push(async () => { await act(async () => root.unmount()); });
  await act(async () => { root.render(createElement(component, props)); });
  return {
    text: () => container.textContent,
    button: (label: string) => buttonNamed(dom, label),
    type: (words: string) => act(async () => {
      const input = dom.document.querySelector("input")!;
      input.value = words;
      input.dispatchEvent(new MiniEvent("input"));
    }),
    press: (label: string) => act(async () => {
      const button = buttonNamed(dom, label);
      expect(button, label).toBeDefined();
      button!.dispatchEvent(new MiniEvent("click"));
    }),
  };
}

function locked(earlierKey: boolean, openEarlierKey?: () => Promise<EarlierKeyResult>, more: object = {}) {
  const props = { locked: { earlierKey }, retry: vi.fn(), onNotice: vi.fn(), refresh: vi.fn() };
  return { props, page: mount(LockedMoney, props, { openEarlierKey, ...more }) };
}

describe("Market while the key to the money does not open", () => {
  it("says which entry it would try before macOS asks, and tries it only on the press", async () => {
    let answer!: (result: EarlierKeyResult) => void;
    const open = vi.fn(() => new Promise<EarlierKeyResult>((resolve) => { answer = resolve; }));
    const { props, page } = locked(true, open);
    const view = await page;
    expect(view.text()).toContain("Chromium Safe Storage");
    expect(view.text()).toContain('macOS then asks if "security" may use it');
    expect(open).not.toHaveBeenCalled();
    await view.press("Try that entry");
    // While macOS waits for the person there is nothing to press twice.
    for (const label of ["Waiting for macOS…", "Restore a backup", "Try again"]) expect(view.button(label)?.hasAttribute("disabled"), label).toBe(true);
    await view.press("Waiting for macOS…");
    expect(open).toHaveBeenCalledOnce();
    await act(async () => { answer({ ok: true, wallet: "opened", opened: 0, locked: 0 }); });
    expect(props.onNotice).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/opens again\. Save a backup/));
    expect(props.refresh).toHaveBeenCalled();
  });

  it.each([
    ["a refusal", { ok: false, message: "macOS did not let AgenC read that entry. Nothing was changed." }, "macOS did not let AgenC read that entry. Nothing was changed."],
    ["another entry", { ok: true, wallet: "locked", opened: 0, locked: 0 }, "That entry does not open the key to your money."],
    ["only other keys", { ok: true, wallet: "locked", opened: 2, locked: 0 }, "That entry opened other saved keys, but not the key to your money."],
  ] as const)("says what came of it after %s, and never tries again by itself", async (_name, result, words) => {
    const open = vi.fn(async () => result as EarlierKeyResult);
    const { props, page } = locked(true, open);
    const view = await page;
    await view.press("Try that entry");
    expect(view.text()).toContain(words);
    expect(view.button("Try that entry")?.hasAttribute("disabled")).toBe(false);
    expect(props.onNotice).not.toHaveBeenCalled();
    await new Promise((done) => setTimeout(done, 20));
    expect(open).toHaveBeenCalledOnce();
  });

  it("offers a backup everywhere, and the other entry only where there is one to try", async () => {
    const pick = vi.fn(async () => ({ ok: true, handle: "h", info: { createdAt: 1_797_000_000_000, agents: 2, main: "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid" } }));
    const { page } = locked(false, undefined, { marketBackupPick: pick });
    const view = await page;
    expect(view.button("Try that entry")).toBeUndefined();
    expect(view.text()).not.toContain("Chromium");
    await view.press("Restore a backup");
    await view.press("Choose the backup file");
    expect(view.text()).toContain("It holds the balance 7Z9C…AGid and 2 agents.");
    expect(view.text()).toContain("moved aside on this computer, not deleted");
    // Nothing here can be backed up first while it is locked.
    expect(view.text()).not.toContain("Back it up first");
  });

  it.each([
    ["how it went", undefined, "Restored. Your balance and agents are the ones from your backup of "],
    ["what is left to do", "But the key to them could not be saved on this computer.", "But the key to them could not be saved on this computer."],
  ])("says after a restore %s", async (_name, note, words) => {
    const info = { createdAt: 1_797_000_000_000, agents: 2, main: "7Z9CYgQ4ytmGHW9a8qr998CiS6DJn7wdeWcCNQFBAGid" };
    const restore = vi.fn(async () => ({ ok: true, info, ...(note !== undefined && { note }) }));
    const onNotice = vi.fn();
    const view = await mount(RestoreBackup, { holdsMoney: false, onNotice, refresh: vi.fn(), onClose: vi.fn() },
      { marketBackupPick: async () => ({ ok: true, handle: "h", info }), marketBackupRestore: restore });
    await view.press("Choose the backup file");
    await view.type("invented-password");
    await view.press("Replace what is here");
    expect(restore).toHaveBeenCalledExactlyOnceWith("h", "invented-password");
    expect(onNotice).toHaveBeenCalledOnce();
    expect(onNotice.mock.calls[0]![0]).toMatch(/^Restored\. Your balance and agents are the ones from your backup of [^.]+\./);
    expect(onNotice.mock.calls[0]![0]).toContain(words);
  });
});

describe("a saved provider key that does not open", () => {
  const props = (earlierKey: boolean, left: readonly string[] = []) => ({
    name: "DEEPSEEK_API_KEY", locked: { names: ["DEEPSEEK_API_KEY"], earlierKey }, onOpened: vi.fn(async () => left),
  });

  it("says nothing was deleted and how to go on, with a button only where an entry can be tried", async () => {
    const view = await mount(LockedKeyNotice, props(false));
    expect(view.text()).toBe("The saved key does not open. Nothing was deleted. You can save the key again with Update key.");
    expect(view.button("Try that entry")).toBeUndefined();
  });

  it.each([
    ["the entry opened other keys only", { ok: true, opened: 1, locked: 1 }, ["DEEPSEEK_API_KEY"], "That entry does not open this key.", 1],
    ["the entry opened nothing but the wallet", { ok: true, wallet: "opened", opened: 0, locked: 0 }, ["DEEPSEEK_API_KEY"], "That entry does not open this key.", 0],
    ["the person refused", { ok: false, message: "macOS did not let AgenC read that entry. Nothing was changed." }, ["DEEPSEEK_API_KEY"],
      "macOS did not let AgenC read that entry. Nothing was changed.", 0],
    ["it opened", { ok: true, opened: 1, locked: 0 }, [], null, 1],
  ] as const)("tries the entry once for a press, and says it when %s", async (_name, answer, left, words, read) => {
    const openEarlierKey = vi.fn(async () => answer as EarlierKeyResult);
    const card = props(true, left);
    const view = await mount(LockedKeyNotice, card, { openEarlierKey });
    const before = view.text();
    expect(before).toContain("Chromium Safe Storage");
    expect(openEarlierKey).not.toHaveBeenCalled();
    await view.press("Try that entry");
    expect(openEarlierKey).toHaveBeenCalledOnce();
    expect(card.onOpened).toHaveBeenCalledTimes(read);
    if (words === null) expect(view.text()).toBe(before);
    else expect(view.text()).toContain(words);
  });
});

describe("Settings > Market with a saved value that does not open", () => {
  const paid = (locked?: { earlierKey: boolean }, more: object = {}) =>
    ({ choice: "claude-code", available: true, ...(locked && { locked }), ...more }) as Parameters<typeof PaidAgentRow>[0]["state"];

  it("says it on the agent's row, in place of what it says of a login, and reads the row again after the press", async () => {
    const opened = { takeJobs: true, paidAgent: paid() };
    const agenc = { openEarlierKey: vi.fn(async () => ({ ok: true, opened: 1, locked: 0 })), marketEarning: vi.fn(async () => opened) };
    const onSaved = vi.fn();
    const view = await mount(PaidAgentRow, { state: paid({ earlierKey: true }, { loginLine: "Open Claude Code and sign in." }), onSaved }, agenc);
    expect(view.text()).toContain(LOCKED_CHOICE_LINE);
    expect(view.text()).toContain("Chromium Safe Storage");
    for (const line of ["Uses your Claude Code login", "Open Claude Code and sign in."]) expect(view.text()).not.toContain(line);
    expect(agenc.openEarlierKey).not.toHaveBeenCalled();
    await view.press("Try that entry");
    expect(agenc.openEarlierKey).toHaveBeenCalledOnce();
    expect(onSaved).toHaveBeenCalledExactlyOnceWith(opened);
    expect(view.text()).not.toContain("That entry does not open it.");
  });

  it("offers no entry where there is none to try, and says nothing of it while the choice opens", async () => {
    const other = await mount(PaidAgentRow, { state: paid({ earlierKey: false }), onSaved: vi.fn() });
    expect(other.text()).toContain(LOCKED_CHOICE_LINE);
    expect(other.button("Try that entry")).toBeUndefined();
    const fine = await mount(PaidAgentRow, { state: paid(), onSaved: vi.fn() });
    expect(fine.text()).not.toContain(LOCKED_CHOICE_LINE);
    expect(fine.text()).toContain("Uses your Claude Code login on this computer.");
  });

  it("does not say that Market connects through a saved address that does not open", () => {
    const saved = { saved: "rpc.example.com", environment: null };
    expect(marketConnectionLine(saved, false)).toBe("Set. Market connects through rpc.example.com.");
    expect(marketConnectionLine({ ...saved, locked: { earlierKey: true } }, false)).toBe(
      "Saved: rpc.example.com. It does not open, so Market connects through AgenC's connection. Nothing was deleted. You can remove it and add it again.");
  });

  it("tries the entry under the connection's row and shows the row as it is then", async () => {
    let locked: { earlierKey: boolean } | undefined = { earlierKey: true };
    const never = () => new Promise<never>(() => {});
    const agenc = {
      marketConnection: vi.fn(async () => ({ saved: "rpc.example.com", environment: null, ...(locked && { locked }) })),
      openEarlierKey: vi.fn(async () => { locked = undefined; return { ok: true, connection: true, opened: 1, locked: 0 }; }),
      marketEarning: never, onMarketEarning: () => () => {}, marketSharedReads: never, marketReviewWarnings: never, marketCall: never,
    };
    const view = await mount(MarketSettings, {}, agenc);
    expect(view.text()).toContain("Saved: rpc.example.com. It does not open");
    await view.press("Try that entry");
    expect(agenc.openEarlierKey).toHaveBeenCalledOnce();
    expect(view.text()).toContain("Set. Market connects through rpc.example.com.");
    expect(view.text()).toContain("If it does not answer, Market goes on through AgenC's connection until it does.");
    expect(view.button("Try that entry")).toBeUndefined();
  });
});
