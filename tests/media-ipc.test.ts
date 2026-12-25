/** What the main process learns about a chat's files on the way to the window, and what the window may save from it. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgencPreloadApi } from "../src/preload/index.js";
import type { DaemonBridge } from "../src/main/daemon.js";
import type { BrowserPane } from "../src/main/browserPane.js";
import type { IpcEvent, PromptRequest } from "../src/shared/types.js";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
  api: null as unknown,
  save: vi.fn(),
  open: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { getPath: () => tmpdir(), getVersion: () => "test", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  Menu: {}, clipboard: {}, dialog: { showSaveDialog: mocks.save, showOpenDialog: mocks.open }, nativeTheme: {}, shell: {}, net: {},
  ipcMain: { handle: (name: string, handler: (event: unknown, ...args: unknown[]) => unknown) => mocks.handlers.set(name, handler) },
  ipcRenderer: { on: vi.fn(), invoke: async (name: string, ...args: unknown[]) => {
    const frame = {};
    return mocks.handlers.get(name)!({ sender: { mainFrame: frame }, senderFrame: frame }, ...args);
  } },
  contextBridge: { exposeInMainWorld: (_name: string, api: unknown) => { mocks.api = api; } }, webFrame: {}, webUtils: {},
}));
vi.mock("../src/main/daemon.js", () => ({ DaemonBridge: class {}, spawnPathEnv: () => ({}) }));
vi.mock("../src/main/keystore.js", () => ({
  decryptProviderKeys: () => { throw new Error("Unexpected credential read"); }, listProviderKeys: () => [],
  getProviderKey: vi.fn(), setProviderKey: vi.fn(), deleteProviderKey: vi.fn(),
}));

import { registerIpc } from "../src/main/ipc.js";
import { mediaFiles } from "../src/main/mediaFiles.js";
import "../src/preload/index.js";

const api = () => mocks.api as AgencPreloadApi;
let root: string;
let push: (event: IpcEvent) => void;
const file = (...names: string[]): string => {
  const path = join(root, ...names);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, names.at(-1)!);
  return path;
};

beforeEach(() => {
  vi.stubEnv("AGENC_DESKTOP_TIMELINE", "1");
  mocks.handlers.clear();
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenc-media-ipc-")));
  mocks.save.mockReset().mockImplementation(async () => ({ canceled: false, filePath: join(root, "saved") }));
  registerIpc({
    setPush: (listener: typeof push) => { push = listener; },
    snapshot: { sessions: [{ sessionId: "s1", cwd: join(root, "project") }] },
    transcript: async () => ({ schemaVersion: 2, sessionId: "s1", entries: [{ id: "u", role: "user", text: `see ${join(root, "pictures", "old.png")}` }] }),
    prompt: () => ({ accepted: true }),
  } as unknown as DaemonBridge, {} as BrowserPane);
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }); });

describe("a chat's files on their way to the window", () => {
  it("are known from the chat list, an opened chat, a sent message, an attachment and a message from elsewhere", async () => {
    const [made, old, sent, attached, live] = [file("project", "made.png"), file("pictures", "old.png"), file("pictures", "sent.png"), file("pictures", "attached.png"), file("pictures", "live.png")];
    for (const path of [made, old, sent, attached, live]) expect(await mediaFiles.find(path, 0), path).toBeNull();
    await api().getState();
    expect(await mediaFiles.find(made, 0)).toBe(made);
    await api().transcript("s1");
    expect(await mediaFiles.find(old, 0)).toBe(old);
    await api().prompt({ sessionId: "s1", content: `look at ${sent}`, operationId: "o", clientMessageId: "c" } as PromptRequest);
    expect(await mediaFiles.find(sent, 0)).toBe(sent);
    expect(await api().fileInfo(attached)).toMatchObject({ exists: true });
    expect(await mediaFiles.find(attached, 0)).toBe(attached);
    push({ kind: "turn-event", sessionId: "s1", event: { type: "user_message_committed", text: `from the terminal: ${live}` } } as IpcEvent);
    expect(await mediaFiles.find(live, 0)).toBe(live);
  });

  it("are the only ones it saves a copy of", async () => {
    const made = file("project", "made.png"), secret = file("pictures", "private.png"), key = file("keys", "id.txt");
    await api().getState();
    expect(await api().downloadFile(made)).toBe(join(root, "saved"));
    expect(readFileSync(join(root, "saved"), "utf8")).toBe("made.png");
    rmSync(join(root, "saved"));
    expect(await api().savePicture(made)).toBe(true);
    expect(readFileSync(join(root, "saved"), "utf8")).toBe("made.png");
    rmSync(join(root, "saved"));
    mocks.save.mockClear();
    for (const path of [secret, key, "relative.png", "/etc/hosts"]) {
      expect(await api().downloadFile(path), path).toBeNull();
      await expect(api().savePicture(path), path).rejects.toThrow("Picture unavailable.");
    }
    expect(mocks.save).not.toHaveBeenCalled();
    expect(existsSync(join(root, "saved"))).toBe(false);
  });
});

describe("what a person attaches", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  afterEach(() => { Object.defineProperty(process, "platform", platform); });
  const asked = async (on: NodeJS.Platform, kind: "any" | "image" | "folder", filePaths: readonly string[] = []) => {
    Object.defineProperty(process, "platform", { ...platform, value: on });
    mocks.open.mockReset().mockResolvedValue({ canceled: filePaths.length === 0, filePaths });
    return { picked: await api().pickFile(kind), window: mocks.open.mock.lastCall![0] as { properties: string[]; title: string } };
  };

  it("is picked in one window for files and folders on the Mac, and in one for each elsewhere, several at once", async () => {
    const mac = await asked("darwin", "any", ["/a/notes.md", "/a/src"]);
    expect(mac.window).toMatchObject({ properties: ["openFile", "openDirectory", "multiSelections"], title: "Attach files and folders" });
    expect(mac.picked).toEqual(["/a/notes.md", "/a/src"]);
    // Linux and Windows show folders alone when a window is asked for both.
    expect((await asked("linux", "any")).window).toMatchObject({ properties: ["openFile", "multiSelections"], title: "Attach files" });
    expect((await asked("linux", "folder", ["/a/src"])).window).toMatchObject({ properties: ["openDirectory", "multiSelections"], title: "Attach folders" });
    for (const on of ["darwin", "linux"] as const) expect((await asked(on, "image")).window.properties).toEqual(["openFile", "multiSelections"]);
    expect((await asked("darwin", "any")).picked).toEqual([]);
  });

  it("may be a folder: it is known by its path with a slash, also through a link, and nothing in it may be read as a picture", async () => {
    const inside = file("project", "src.png", "made.png");
    const folder = join(root, "project", "src.png");
    symlinkSync(folder, join(root, "link"));
    for (const path of [folder, `${folder}/`, join(root, "link")]) expect(await api().fileInfo(path), path).toEqual({ exists: true, size: 0, approvedPath: `${folder}/` });
    expect(await mediaFiles.find(folder, 0)).toBeNull();
    expect(await mediaFiles.find(inside, 0)).toBeNull();
    expect(await api().fileInfo(join(root, "gone"))).toEqual({ exists: false, size: 0 });
  });
});
