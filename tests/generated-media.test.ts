import { mkdtemp, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GeneratedMediaStore, imagineMentions, isImagineTool, isOpenableMedia, isScannableImagineMedia, messageFileAction, safeWorkspaceFile } from "../src/main/generatedMedia.js";
import { createSessionProjection, materializeTranscript, reduceSessionProjection } from "../src/renderer/src/sessionProjection.js";
import { activateMessagePath, candidatePathsFromText } from "../src/renderer/src/filePathLinks.js";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { Markdown } from "../src/renderer/src/components/Markdown.js";
import { createRendererState, rendererReducer, transcriptForSession } from "../src/renderer/src/store.js";
import type { TranscriptSnapshot } from "../src/shared/types.js";

describe("generated media persistence", () => {
  it.each(["ImagineImage", "ImagineVideo"])("recognizes Core's %s write target", name => {
    expect(isImagineTool(name)).toBe(true);
  });
  it("does not treat ordinary tools as Imagine writes", () => expect(isImagineTool("FileRead")).toBe(false));

  it("recovers an older relative Imagine path from durable assistant text", () => {
    expect(imagineMentions("Saved at `.agenc/imagine/imagine-66a1c0a2.jpg`. 16:9.")).toEqual([".agenc/imagine/imagine-66a1c0a2.jpg"]);
    expect(imagineMentions("Saved at `.agenc/imagine/imagine-video-6bff387e.mp4` (720p)."))
      .toEqual([".agenc/imagine/imagine-video-6bff387e.mp4"]);
  });

  it("scans only media that the generated-media store and Open action can use", () => {
    for (const path of ["image.jpg", "image.avif", "video.mp4", "video.m4v"]) {
      expect(isScannableImagineMedia(path)).toBe(true);
      expect(isOpenableMedia(path)).toBe(true);
    }
    for (const path of ["voice.mp3", "voice.wav", "script.sh"]) expect(isScannableImagineMedia(path)).toBe(false);
  });

  it("keeps images by session and turn across store instances, and rejects outside files", async () => {
    // On macOS the temp folder is a symlink, and the workspace check resolves it.
    const root = await realpath(await mkdtemp(join(tmpdir(), "agenc-media-test-")));
    const cwd = join(root, "workspace");
    const imagine = join(cwd, ".agenc", "imagine");
    await mkdir(imagine, { recursive: true });
    const image = join(imagine, "image.jpg");
    const outside = join(root, "outside.jpg");
    await writeFile(image, "image");
    await writeFile(outside, "outside");
    await symlink(outside, join(imagine, "escape.jpg"));
    const store = new GeneratedMediaStore(join(root, "desktop"));
    await store.add("session", "turn", cwd, [image, outside, join(imagine, "escape.jpg")]);
    expect(await new GeneratedMediaStore(join(root, "desktop")).list("session", cwd)).toEqual([{ turnId: "turn", paths: [image] }]);
    expect(await safeWorkspaceFile(cwd, "../outside.jpg")).toBeNull();
    expect(await safeWorkspaceFile(cwd, ".agenc/imagine/missing.jpg")).toBeNull();
    expect(JSON.parse(await readFile(join(root, "desktop", "generated-media.json"), "utf8"))).toHaveProperty("session");
  });

  it("replays the media below its assistant turn on reload and reopening", () => {
    const snapshot = {
      schemaVersion: 2 as const, sessionId: "session", runId: "run", historyEpoch: "epoch", asOfSequence: 4,
      entries: [
        { id: "user", role: "user", text: "Generate an image", sequence: 1, turnId: "turn" },
        { id: "answer", role: "assistant", text: "Here is the result", sequence: 3, turnId: "turn" },
      ],
      generatedMedia: [{ turnId: "turn", paths: ["/workspace/.agenc/imagine/image.jpg"] }],
    };
    const hydrate = () => reduceSessionProjection(
      reduceSessionProjection(createSessionProjection(), { type: "hydrate_started", requestId: "reload" }),
      { type: "hydrate_succeeded", requestId: "reload", snapshot, marks: [] },
    );
    const first = materializeTranscript(hydrate());
    const reopened = materializeTranscript(hydrate());
    for (const items of [first, reopened]) {
      const answer = items.findIndex(item => item.kind === "assistant");
      const image = items.findIndex(item => item.kind === "media");
      expect(image).toBeGreaterThan(answer);
      expect(items[image]).toMatchObject({ paths: ["/workspace/.agenc/imagine/image.jpg"] });
    }
    let live = reduceSessionProjection(createSessionProjection(), { type: "live_event", envelope: {
      sessionId: "session", operationId: "op", clientMessageId: "client", turnId: "turn",
      event: { type: "media", paths: ["/workspace/.agenc/imagine/image.jpg"] },
    }, receivedAt: 1 });
    live = reduceSessionProjection(live, { type: "hydrate_started", requestId: "reload" });
    live = reduceSessionProjection(live, { type: "hydrate_succeeded", requestId: "reload", snapshot, marks: [] });
    expect(materializeTranscript(live).filter(item => item.kind === "media")).toHaveLength(1);
  });

  it.each(["image.jpg", "video.mp4"])("keeps %s under A's turn across a switch to B and back", name => {
    const path = `/workspace/.agenc/imagine/${name}`;
    const snapshot: TranscriptSnapshot = {
      schemaVersion: 2, sessionId: "A", runId: "run-A", historyEpoch: "epoch-A", asOfSequence: 3,
      entries: [
        { id: "user-A", role: "user", text: "Make media", sequence: 1, turnId: "turn-A" },
        { id: "answer-A", role: "assistant", text: "Done", sequence: 2, turnId: "turn-A" },
      ],
      generatedMedia: [{ turnId: "turn-A", paths: [path] }],
    };
    let state = createRendererState();
    state = rendererReducer(state, { type: "activate", sessionId: "A" });
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "A", requestId: "open-A" });
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "A", requestId: "open-A", snapshot });
    state = rendererReducer(state, { type: "activate", sessionId: "B" });
    state = rendererReducer(state, { type: "activate", sessionId: "A" });
    const items = transcriptForSession(state, "A");
    expect(items.filter(item => item.kind === "media")).toEqual([{ kind: "media", id: "generated-media-turn-A", paths: [path] }]);
    expect(items.findIndex(item => item.kind === "media")).toBe(items.findIndex(item => item.kind === "assistant") + 1);
    expect(transcriptForSession(state, "B")).toEqual([]);
  });

  it.each(["image.jpg", "video.mp4"])("reconciles %s arriving in A while B is shown exactly once", name => {
    const path = `/workspace/.agenc/imagine/${name}`;
    const snapshot: TranscriptSnapshot = {
      schemaVersion: 2, sessionId: "A", runId: "run-A", historyEpoch: "epoch-A", asOfSequence: 3,
      entries: [
        { id: "user-A", role: "user", text: "Make media", sequence: 1, turnId: "turn-A" },
        { id: "answer-A", role: "assistant", text: "Done", sequence: 2, turnId: "turn-A" },
      ],
      generatedMedia: [{ turnId: "turn-A", paths: [path] }],
    };
    let state = createRendererState();
    state = rendererReducer(state, { type: "activate", sessionId: "A" });
    state = rendererReducer(state, { type: "activate", sessionId: "B" });
    state = rendererReducer(state, { type: "hydrateStarted", sessionId: "A", requestId: "return-A" });
    state = rendererReducer(state, { type: "ipc", receivedAt: 1, event: { kind: "turn-event", sessionId: "A", operationId: "op-A", clientMessageId: "client-A", turnId: "turn-A",
      event: { type: "media", paths: [path] } } });
    expect(transcriptForSession(state, "B")).toEqual([]);
    state = rendererReducer(state, { type: "hydrateSucceeded", sessionId: "A", requestId: "return-A", snapshot });
    state = rendererReducer(state, { type: "activate", sessionId: "A" });
    const items = transcriptForSession(state, "A");
    expect(items.filter(item => item.kind === "media")).toHaveLength(1);
    expect(items.findIndex(item => item.kind === "media")).toBe(items.findIndex(item => item.kind === "assistant") + 1);
  });
});

describe("assistant file paths", () => {
  it("finds code and bare workspace paths for one batched lookup", () => {
    expect(candidatePathsFromText("Saved at `.agenc/imagine/image.jpg` and see ./notes/report.txt")).toContain(".agenc/imagine/image.jpg");
    expect(candidatePathsFromText("See /workspace/notes/report.txt")).toContain("/workspace/notes/report.txt");
    expect(candidatePathsFromText("See C:\\Users\\Owner\\Pictures\\image.jpg")).toContain("C:\\Users\\Owner\\Pictures\\image.jpg");
  });

  it("renders only resolved files as filename links and leaves missing paths plain", () => {
    const resolved = { ".agenc/imagine/image.jpg": { path: "/workspace/.agenc/imagine/image.jpg", media: true } };
    const html = renderToStaticMarkup(createElement(Markdown, { text: "`.agenc/imagine/image.jpg` and `missing.jpg`", filePaths: resolved }));
    expect(html).toContain("message-file-link");
    expect(html).toContain("image.jpg");
    expect(html).toContain("/workspace/.agenc/imagine/image.jpg");
    expect(html).toContain("missing.jpg</code>");
    const script = renderToStaticMarkup(createElement(Markdown, { text: "[run](./run.command)", filePaths: { "./run.command": { path: "/workspace/run.command", media: false } }, onFileClick: () => {} }));
    expect(script).toContain("message-file-link");
    expect(script).not.toContain("href=");
    const missing = renderToStaticMarkup(createElement(Markdown, { text: "[run](./missing.command)", filePaths: {}, onFileClick: () => {} }));
    expect(missing).not.toContain("href=");
  });

  it("asks for the path a file:// link names", () => {
    const found = candidatePathsFromText("[antigravity-live.txt](file:///workspace/antigravity-live.txt)\n[My notes](<file:///workspace/My%20Notes.md>)");
    expect(found).toContain("/workspace/antigravity-live.txt");
    expect(found).toContain("/workspace/My Notes.md");
    expect(found.some(path => path.startsWith("file:"))).toBe(false);
  });

  it("shows a file:// link as the app's file link or as its label, never as the raw markdown", () => {
    // Antigravity listed files this way (lead's live check, 2026-11-20); every line read as the raw markdown.
    const text = "- [antigravity-live.txt](file:///workspace/antigravity-live.txt)\n- [gone.txt](file:///workspace/gone.txt)";
    const resolved = { "/workspace/antigravity-live.txt": { path: "/workspace/antigravity-live.txt", media: false } };
    const answer = renderToStaticMarkup(createElement(Markdown, { text, filePaths: resolved, onFileClick: () => {} }));
    expect(answer).toContain('<li><button class="message-file-link" title="/workspace/antigravity-live.txt">antigravity-live.txt</button></li>');
    expect(answer).toContain("<li>gone.txt</li>");
    for (const html of [answer, renderToStaticMarkup(createElement(Markdown, { text }))]) {
      expect(html).not.toContain("file:");
      expect(html).not.toContain("](");
      expect(html).not.toContain("href=");
    }
    expect(renderToStaticMarkup(createElement(Markdown, { text }))).toContain("<li>antigravity-live.txt</li>");
    // An approval preview still says where the link points, as text.
    const preview = renderToStaticMarkup(createElement(Markdown, { text, inertLinks: true }));
    expect(preview).toContain('gone.txt <span class="md-link-target">(file:///workspace/gone.txt)</span>');
    expect(preview).not.toContain("](");
    expect(preview).not.toContain("href=");
  });

  it("keeps scripts reveal-only while image and video files can open", () => {
    expect(isOpenableMedia("image.jpg")).toBe(true);
    expect(isOpenableMedia("video.mp4")).toBe(true);
    for (const path of ["app.app", "run.command", "script.sh", "script.py"]) expect(isOpenableMedia(path)).toBe(false);
  });

  it("revalidates actions and never opens scripts or files outside the workspace", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "agenc-file-action-")));
    const cwd = join(root, "workspace");
    await mkdir(cwd);
    for (const name of ["image.jpg", "video.mp4", "run.command", "script.sh", "script.py", "app.app"]) await writeFile(join(cwd, name), "test");
    const outside = join(root, "outside.jpg");
    await writeFile(outside, "outside");
    const revealed: string[] = [], opened: string[] = [];
    const shell = { showItemInFolder: (path: string) => { revealed.push(path); }, openPath: async (path: string) => { opened.push(path); return ""; } };
    expect(await messageFileAction(cwd, "image.jpg", "open", shell)).toBe(true);
    expect(await messageFileAction(cwd, "video.mp4", "open", shell)).toBe(true);
    for (const name of ["run.command", "script.sh", "script.py", "app.app", "../outside.jpg"]) {
      expect(await messageFileAction(cwd, name, "open", shell)).toBe(false);
    }
    expect(opened).toEqual([join(cwd, "image.jpg"), join(cwd, "video.mp4")]);
    expect(await messageFileAction(cwd, "run.command", "reveal", shell)).toBe(true);
    expect(await messageFileAction(cwd, "../outside.jpg", "reveal", shell)).toBe(false);
    expect(revealed).toEqual([join(cwd, "run.command")]);
  });

  it("reveals document links and sends image links to the viewer", () => {
    const actions: string[] = [];
    activateMessagePath({ path: "/workspace/note.txt", media: false }, "/workspace", path => actions.push(`viewer:${path}`), async (_cwd, path) => { actions.push(`reveal:${path}`); });
    activateMessagePath({ path: "/workspace/image.jpg", media: true }, "/workspace", path => actions.push(`viewer:${path}`), async (_cwd, path) => { actions.push(`reveal:${path}`); });
    expect(actions).toEqual(["reveal:/workspace/note.txt", "viewer:/workspace/image.jpg"]);
  });

  it("instructs the agent to describe generated media without printing its path", async () => {
    // Core says it with what the chat renders, on every platform (tests/renderer-contract.test.ts).
    const { everyRequest } = JSON.parse(await readFile(new URL("./fixtures/core-rendering-text.json", import.meta.url), "utf8")) as { everyRequest: string };
    expect(everyRequest).toContain("Generated images and videos show by themselves: do not print their file path.");
  });
});
