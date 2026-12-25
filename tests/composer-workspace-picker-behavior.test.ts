import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { build } from "esbuild";
import { describe, expect, it } from "vitest";

interface HarnessResult {
  readonly themes: readonly {
    readonly name: string;
    readonly states: readonly {
      readonly name: string;
      readonly background: string;
      readonly foreground: string;
      readonly inputBackground: string;
      readonly minHeight: string;
      readonly height: number;
      readonly leftInset: number;
      readonly rightInset: number;
    }[];
  }[];
  readonly initial: {
    readonly expanded: string | null;
    readonly hasPopup: string | null;
    readonly controls: string | null;
    readonly menuPresent: boolean;
  };
  readonly opened: {
    readonly expanded: string | null;
    readonly controls: string | null;
    readonly menuId: string | null;
    readonly role: string | null;
    readonly label: string | null;
    readonly focused: string | null;
  };
  readonly selectedProject: {
    readonly text: string;
    readonly current: string | null;
    readonly selectedClass: boolean;
    readonly checkPresent: boolean;
  };
  readonly filtered: {
    readonly emptyText: string;
    readonly visibleProjects: readonly string[];
    readonly fixedActions: readonly string[];
  };
  readonly escape: {
    readonly prevented: boolean;
    readonly closed: boolean;
    readonly expanded: string | null;
    readonly focusRestored: boolean;
  };
  readonly noProject: {
    readonly actions: readonly string[];
    readonly closedAfterClick: boolean;
    readonly triggerText: string;
    readonly current: string | null;
    readonly selectedClass: boolean;
    readonly checkPresent: boolean;
    readonly selectedProjectCount: number;
  };
}

const repoRoot = resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const electronPath = require("electron") as string;

async function runRenderedHarness(): Promise<HarnessResult> {
  const harnessDir = await mkdtemp(join(tmpdir(), "agenc-workspace-picker-"));
  const rendererPath = join(harnessDir, "renderer.js");
  const htmlPath = join(harnessDir, "index.html");
  const mainPath = join(harnessDir, "main.cjs");
  const profilePath = join(harnessDir, "profile");

  try {
    await build({
      stdin: {
        contents: String.raw`
          import React, { useState } from "react";
          import { createRoot } from "react-dom/client";
          import { flushSync } from "react-dom";
          import { Composer } from "./src/renderer/src/components/Composer.tsx";
          import "./src/renderer/styles.css";

          window.agenc = { platform: "linux" };
          const actions = [];
          let currentWorkspace = "/workspaces/desktop";

          function Harness() {
            const [workspace, setWorkspace] = useState("/workspaces/desktop");
            currentWorkspace = workspace;
            const label = workspace === null
              ? "No project"
              : workspace.split("/").filter(Boolean).at(-1) ?? "Choose workspace";
            return React.createElement(Composer, {
              running: false,
              disabled: false,
              onSend: () => true,
              onStop: () => {},
              workspace: {
                label,
                value: workspace,
                options: [
                  { cwd: "/workspaces/desktop", name: "Desktop" },
                  { cwd: "/workspaces/someone", name: "someone" },
                  { cwd: "/workspaces/core", name: "core" },
                ],
                onPick: (cwd) => {
                  actions.push("pick:" + cwd);
                  setWorkspace(cwd);
                },
                onBrowse: () => actions.push("browse"),
                onClear: () => {
                  actions.push("clear");
                  setWorkspace(null);
                },
              },
            });
          }

          const root = createRoot(document.getElementById("root"));
          flushSync(() => root.render(React.createElement(Harness)));

          const settle = () => new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const text = (element) =>
            (element?.textContent ?? "").replace(/\s+/g, " ").trim();
          const trigger = () => document.querySelector(".composer-ws");
          const menu = () => document.querySelector('.ws-menu[role="dialog"]');
          const search = () => document.querySelector('input[aria-label="Search projects"]');
          const projectRows = () => Array.from(document.querySelectorAll(".ws-list .ws-row.project"));
          const actionRows = () => Array.from(document.querySelectorAll(".ws-actions .ws-row"));
          const noneRow = () => document.querySelector(".ws-actions .ws-row.none");
          const open = async () => {
            trigger().focus();
            trigger().click();
            await settle();
          };
          const setInput = async (input, value) => {
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
            setter.call(input, value);
            input.dispatchEvent(new Event("input", { bubbles: true }));
            await settle();
          };

          window.__WORKSPACE_PICKER_RESULT = (async () => {
            const initial = {
              expanded: trigger().getAttribute("aria-expanded"),
              hasPopup: trigger().getAttribute("aria-haspopup"),
              controls: trigger().getAttribute("aria-controls"),
              menuPresent: menu() !== null,
            };

            await open();
            const openedMenu = menu();
            const opened = {
              expanded: trigger().getAttribute("aria-expanded"),
              controls: trigger().getAttribute("aria-controls"),
              menuId: openedMenu?.id ?? null,
              role: openedMenu?.getAttribute("role") ?? null,
              label: openedMenu?.getAttribute("aria-label") ?? null,
              focused: document.activeElement?.getAttribute("aria-label") ?? null,
            };
            const selectedRow = projectRows().find((row) => text(row) === "Desktop");
            const selectedProject = {
              text: text(selectedRow),
              current: selectedRow?.getAttribute("aria-current") ?? null,
              selectedClass: selectedRow?.classList.contains("selected") ?? false,
              checkPresent: selectedRow?.querySelector(".ws-check svg") !== null,
            };

            await setInput(search(), "missing project");
            const filtered = {
              emptyText: text(document.querySelector(".ws-empty")),
              visibleProjects: projectRows().map(text),
              fixedActions: actionRows().map(text),
            };

            const escapeEvent = new KeyboardEvent("keydown", {
              key: "Escape",
              bubbles: true,
              cancelable: true,
            });
            search().dispatchEvent(escapeEvent);
            await settle();
            const escape = {
              prevented: escapeEvent.defaultPrevented,
              closed: menu() === null,
              expanded: trigger().getAttribute("aria-expanded"),
              focusRestored: document.activeElement === trigger(),
            };

            await open();
            noneRow().click();
            await settle();
            const closedAfterClick = menu() === null;
            await open();
            const selectedNoneRow = noneRow();
            const noProject = {
              actions,
              closedAfterClick,
              triggerText: text(trigger()),
              current: selectedNoneRow?.getAttribute("aria-current") ?? null,
              selectedClass: selectedNoneRow?.classList.contains("selected") ?? false,
              checkPresent: selectedNoneRow?.querySelector(".ws-check svg") !== null,
              selectedProjectCount: projectRows().filter((row) =>
                row.classList.contains("selected") || row.getAttribute("aria-current") === "true",
              ).length,
            };

            if (currentWorkspace !== null) {
              throw new Error("No-project selection did not update controlled workspace state");
            }
            trigger().click();
            await settle();
            return { initial, opened, selectedProject, filtered, escape, noProject };
          })();
        `,
        resolveDir: repoRoot,
        sourcefile: "composer-workspace-picker-harness.jsx",
        loader: "jsx",
      },
      bundle: true,
      format: "iife",
      platform: "browser",
      outfile: rendererPath,
      loader: { ".png": "dataurl", ".svg": "dataurl", ".woff2": "dataurl", ".ttf": "dataurl" },
      logLevel: "silent",
      plugins: [{ name: "unreachable-audio-worklet", setup(bundler) {
        bundler.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "fixture-worklet", namespace: "fixture" }));
        bundler.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
      } }],
    });

    await writeFile(
      htmlPath,
      `<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="./renderer.css"></head><body><div class="app"><main class="main" style="justify-content:flex-end;padding:60px 24px 24px"><div class="main-column"><div id="root"></div></div></main></div><script src="${rendererPath}"></script></body></html>`,
      "utf8",
    );
    await writeFile(
      mainPath,
      String.raw`
        const { app, BrowserWindow } = require("electron");
        const htmlPath = process.env.WORKSPACE_PICKER_HARNESS_HTML;
        app.setPath("userData", process.env.WORKSPACE_PICKER_HARNESS_PROFILE);

        app.commandLine.appendSwitch("disable-gpu");
        app.whenReady().then(async () => {
          const window = new BrowserWindow({
            show: false,
            width: 960,
            height: 640,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, offscreen: true, backgroundThrottling: false },
          });
          window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
          window.webContents.session.setPermissionCheckHandler(() => false);
          window.webContents.session.webRequest.onBeforeRequest((request, callback) => callback({ cancel: /^(https?|wss?):/i.test(request.url) }));
          try {
            await window.loadFile(htmlPath);
            const result = await window.webContents.executeJavaScript(
              "window.__WORKSPACE_PICKER_RESULT",
              true,
            );
            window.webContents.debugger.attach("1.3");
            const cdp = (method, params = {}) => window.webContents.debugger.sendCommand(method, params);
            await cdp("DOM.enable");
            await cdp("CSS.enable");
            const document = await cdp("DOM.getDocument");
            const { nodeId } = await cdp("DOM.querySelector", {
              nodeId: document.root.nodeId,
              selector: ".composer-ws",
            });
            const themes = [];
            for (const [name, classes] of [
              ["dark", "theme-dark"],
              ["glass-dark", "theme-glass theme-dark"],
              ["light", ""],
              ["glass-light", "theme-glass"],
            ]) {
              await window.webContents.executeJavaScript(
                "document.documentElement.className = " + JSON.stringify(classes),
              );
              const states = [];
              for (const [state, pseudoClasses] of [
                ["idle", []], ["hover", ["hover"]], ["active", ["hover", "active"]],
              ]) {
                await cdp("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: pseudoClasses });
                // Let actual theme and interaction transitions settle before measuring.
                await new Promise((resolve) => setTimeout(resolve, 300));
                const rendered = await window.webContents.executeJavaScript(
                  "(() => {" +
                    "const tab = document.querySelector('.composer-ws');" +
                    "const styles = getComputedStyle(tab);" +
                    "const bounds = tab.getBoundingClientRect();" +
                    "const composer = document.querySelector('.composer').getBoundingClientRect();" +
                    "return {background: styles.backgroundColor, foreground: styles.color," +
                      "inputBackground: getComputedStyle(document.querySelector('.composer-inner')).backgroundColor," +
                      "minHeight: styles.minHeight, height: bounds.height," +
                      "leftInset: bounds.left - composer.left, rightInset: composer.right - bounds.right};" +
                  "})()",
                );
                states.push({ name: state, ...rendered });
              }
              themes.push({ name, states });
            }
            result.themes = themes;
            window.webContents.debugger.detach();
            process.stdout.write("WORKSPACE_PICKER_RESULT:" + JSON.stringify(result) + "\n");
            app.quit();
          } catch (error) {
            process.stderr.write(String(error && error.stack ? error.stack : error) + "\n");
            app.exit(1);
          }
        });
      `,
      "utf8",
    );

    const output = await new Promise<{ stdout: string; stderr: string }>((resolveOutput, reject) => {
      const child = spawn(
        electronPath,
        [
          "--headless",
          "--no-sandbox",
          "--disable-gpu",
          `--user-data-dir=${profilePath}`,
          mainPath,
        ],
        {
          cwd: repoRoot,
          env: {
            ...process.env,
            ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
            WORKSPACE_PICKER_HARNESS_HTML: htmlPath,
            WORKSPACE_PICKER_HARNESS_PROFILE: profilePath,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      const timeout = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`Electron harness timed out.\n${stderr}`));
      }, 15_000);
      child.stdout.on("data", (chunk: Buffer) => {
        stdout += chunk.toString();
      });
      child.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        if (code !== 0) {
          reject(new Error(`Electron harness exited with ${String(code)}.\n${stderr}`));
          return;
        }
        resolveOutput({ stdout, stderr });
      });
    });

    const marker = "WORKSPACE_PICKER_RESULT:";
    const resultLine = output.stdout
      .split("\n")
      .find((line) => line.startsWith(marker));
    if (resultLine === undefined) {
      throw new Error(`Electron harness returned no result.\n${output.stdout}\n${output.stderr}`);
    }
    return JSON.parse(resultLine.slice(marker.length)) as HarnessResult;
  } finally {
    await rm(harnessDir, { recursive: true, force: true });
  }
}

describe("Composer workspace picker rendered behavior", () => {
  it("keeps project actions available and supports selection, filtering, and dismissal", async () => {
    const result = await runRenderedHarness();

    expect(result.initial).toEqual({
      expanded: "false",
      hasPopup: "dialog",
      controls: null,
      menuPresent: false,
    });
    expect(result.opened).toEqual({
      expanded: "true",
      controls: result.opened.menuId,
      menuId: result.opened.menuId,
      role: "dialog",
      label: "Choose workspace",
      focused: "Search projects",
    });
    expect(result.opened.menuId).toMatch(/^_r_[0-9]+_$/);
    expect(result.selectedProject).toEqual({
      text: "Desktop",
      current: "true",
      selectedClass: true,
      checkPresent: true,
    });
    expect(result.filtered).toEqual({
      emptyText: "No projects match",
      visibleProjects: [],
      fixedActions: ["New project", "Don't work in a project"],
    });
    expect(result.escape).toEqual({
      prevented: true,
      closed: true,
      expanded: "false",
      focusRestored: true,
    });
    expect(result.noProject).toEqual({
      actions: ["clear"],
      closedAfterClick: true,
      triggerText: "No project",
      current: "true",
      selectedClass: true,
      checkPresent: true,
      selectedProjectCount: 0,
    });

    const luminance = (color: string) => {
      const channels = color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
      if (channels?.length !== 3) throw new Error(`Unsupported rendered color: ${color}`);
      const [red, green, blue] = channels.map((channel) => {
        const normalized = channel / 255;
        return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    expect(result.themes.map((theme) => theme.name)).toEqual(["dark", "glass-dark", "light", "glass-light"]);
    for (const theme of result.themes) {
      expect(theme.states.map((state) => state.name)).toEqual(["idle", "hover", "active"]);
      for (const state of theme.states) {
        const context = `${theme.name} / ${state.name}`;
        expect(state.background, context).toBe({
          idle: "rgb(36, 76, 89)",
          hover: "rgb(43, 91, 107)",
          active: "rgb(31, 67, 80)",
        }[state.name]);
        expect(state.foreground, context).toBe(state.name === "idle" ? "rgb(220, 233, 237)" : "rgb(255, 255, 255)");
        expect(state.background, context).not.toBe(state.inputBackground);
        const contrast = (luminance(state.foreground) + 0.05) / (luminance(state.background) + 0.05);
        expect(contrast, context).toBeGreaterThanOrEqual(4.5);
        expect(state.minHeight, context).toBe("36px");
        expect(state.height, context).toBeCloseTo(36, 2);
        expect(state.leftInset, context).toBeCloseTo(20, 2);
        expect(state.rightInset, context).toBeCloseTo(20, 2);
      }
    }
  }, 20_000);
});
