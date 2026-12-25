import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

/** Native renderer only; credential, endpoint and discovery APIs are all fakes. */
describe.skipIf(process.platform === "linux")("provider grouping in Electron", () => {
  it("keeps every cloud in one list, each native card on its own credential route", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-provider-groups-"));
    const rendererPath = join(directory, "renderer.js");
    const htmlPath = join(directory, "index.html");
    const mainPath = join(directory, "main.cjs");
    const profilePath = join(directory, "profile");
    try {
      await build({
        stdin: {
          contents: String.raw`
            import React from "react";
            import { createRoot } from "react-dom/client";
            import { flushSync } from "react-dom";
            import { ProvidersPane } from "./src/renderer/src/components/ProvidersPane.tsx";
            const calls = { keys: [], deletes: [], saves: [], auth: [], models: [], cloudProbes: [], localProbes: [] };
            let api = {
              entries: null, error: null, storedKeys: [],
              onSetKey: (provider, envVar) => calls.keys.push({ provider, envVar }),
              onDeleteKey: envVar => calls.deletes.push(envVar),
              grokAccount: null, grokBusy: false, grokError: null, grokProgress: null,
              onGrokSignIn: () => calls.auth.push("grok-in"), onGrokSignOut: () => calls.auth.push("grok-out"),
              openaiAccount: null, openaiBusy: false, openaiError: null,
              openaiAuthMode: null, openaiAuthModeKnown: true,
              credentialGeneration: 0, openaiCredentialGeneration: 0,
              onOpenaiSignIn: () => calls.auth.push("openai-in"), onOpenaiSignOut: () => calls.auth.push("openai-out"),
              onProbeCloud: async (provider, url, envVar) => { calls.cloudProbes.push({ provider, url, envVar }); return { ok: true, models: [] }; },
              onProbeLocal: async (provider, url) => { calls.localProbes.push({ provider, url }); return { ok: true, models: [] }; },
              onSaveLocalUrl: async (provider, url) => { calls.saves.push({ provider, url }); },
              compatBaseUrl: null, compatEntry: undefined, defaultProvider: "meta", defaultModel: "muse-spark-1.3",
              onUseProvider: (provider, model) => calls.models.push({ provider, model }),
            };
            window.agenc = { openaiAuthMode: async () => null };
            const root = createRoot(document.getElementById("root"));
            const render = () => flushSync(() => root.render(<ProvidersPane api={api} />));
            render();
            const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            const mutations = () => JSON.parse(JSON.stringify({ keys: calls.keys, deletes: calls.deletes,
              saves: calls.saves, auth: calls.auth, models: calls.models }));
            window.providerHarness = {
              settle,
              point(selector, label) {
                const candidates = [...document.querySelectorAll(selector)];
                const element = label ? candidates.find(node => node.textContent.trim() === label) : candidates[0];
                if (!element) throw Error("Missing target " + selector + " / " + label);
                element.scrollIntoView({ block: "center" });
                const rect = element.getBoundingClientRect();
                return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
              },
              async state() {
                await settle();
                const groups = [...document.querySelectorAll(".prov-group-head")].map(head => ({
                  label: head.firstChild.textContent.trim(),
                  names: [...head.nextElementSibling.querySelectorAll(".prov-name")].map(node => node.textContent.trim()),
                }));
                return { groups, query: document.querySelector(".prov-search").value, mutations: mutations(), oldGroup: document.body.textContent.includes("More clouds"),
                  details: [...document.querySelectorAll(".prov-detail .prov-line-desc")].map(node => node.textContent.trim()),
                  credentialHints: [...document.querySelectorAll('.prov-detail [title]')].map(node => node.title).filter(title => title.endsWith('_API_KEY')),
                  keyTitles: [...document.querySelectorAll('.prov-detail .prov-key-line .prov-line-title')].map(node => node.title),
                  controls: [...document.querySelectorAll(".prov-detail button")].map(node => node.textContent.trim()),
                  cloudProbes: [...calls.cloudProbes], localProbes: [...calls.localProbes] };
              },
              async storeKeys() {
                const before = mutations();
                api = { ...api, storedKeys: ["MOONSHOT_API_KEY", "VENICE_API_KEY"], credentialGeneration: 1 };
                render(); await settle();
                return { before, after: mutations() };
              },
            };
          `,
          resolveDir: repoRoot, sourcefile: "provider-groups.jsx", loader: "jsx",
        },
        bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent",
        loader: { ".svg": "dataurl", ".png": "dataurl" },
      });
      await writeFile(htmlPath, `<!doctype html><html class="theme-dark"><head>
        <link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}">
        <style>body { overflow: auto; } main { max-width: 820px; margin: auto; padding: 24px; }</style>
        </head><body><main><h1>Providers</h1><div id="root"></div></main>
        <script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
      await writeFile(mainPath, String.raw`
        const { app, BrowserWindow } = require("electron");
        app.setPath("userData", process.env.PROVIDER_GROUP_PROFILE);
        app.commandLine.appendSwitch("disable-gpu");
        app.whenReady().then(async () => {
          const win = new BrowserWindow({ width: 1000, height: 760, show: false,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
          const network = [];
          win.webContents.session.webRequest.onBeforeRequest((request, callback) => {
            const remote = /^(https?|wss?):/i.test(request.url);
            if (remote) network.push(request.url);
            callback({ cancel: remote });
          });
          const js = expression => win.webContents.executeJavaScript("(async () => " + expression + ")()", true);
          const settle = () => js("window.providerHarness.settle()");
          const state = () => js("window.providerHarness.state()");
          const click = async (selector, label) => {
            const point = await js("window.providerHarness.point(" + JSON.stringify(selector) + "," + JSON.stringify(label) + ")");
            win.webContents.sendInputEvent({ type: "mouseMove", ...point });
            win.webContents.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...point });
            win.webContents.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...point });
            await settle();
          };
          const search = async text => {
            await click(".prov-search");
            // Select the actual focused input synchronously, then type through
            // Chromium's native text-input path (no synthetic React changes).
            await js("(() => { const input = document.querySelector('.prov-search'); input.focus(); input.select(); })()");
            await win.webContents.insertText(text);
            await settle();
          };
          try {
            await win.loadFile(process.env.PROVIDER_GROUP_HTML);
            const initial = await state();
            await click(".prov-more"); const expanded = await state();
            await click(".prov-more"); const collapsed = await state();
            await search("kimi"); const kimiSearch = await state();
            await search("venice"); const veniceSearch = await state();
            await search("ollama"); const localSearch = await state();
            await search(""); const afterGrouping = await state();
            await search("venice"); await click(".prov-name", "Venice AI");
            const veniceDetail = await state();
            await click(".prov-detail button", "Add key");
            await search("abliteration"); const abliterationSearch = await state();
            await click(".prov-name", "abliteration.ai");
            const abliterationDetail = await state();
            await click(".prov-detail button", "Add key");
            await search("kimi"); await click(".prov-name", "Kimi (Moonshot)");
            const kimiDetail = await state();
            await click(".prov-detail button", "Add key");
            const storedRender = await js("window.providerHarness.storeKeys()");
            const storedKimi = await state();
            await click(".prov-detail button", "Update key");
            await click(".prov-detail button", "Remove");
            await search("venice"); await click(".prov-name", "Venice AI");
            const storedVenice = await state();
            await click(".prov-detail button", "Update key");
            await click(".prov-detail button", "Remove");
            const final = await state();
            process.stdout.write("PROVIDER_GROUP_RESULT:" + JSON.stringify({ initial, expanded, collapsed, kimiSearch,
              veniceSearch, localSearch, afterGrouping, veniceDetail, abliterationSearch, abliterationDetail, kimiDetail, storedRender, storedKimi,
              storedVenice, final, network }) + "\n");
            app.quit();
          } catch (error) { process.stderr.write(String(error.stack || error)); app.exit(1); }
        });
      `);
      const output = await new Promise<string>((resolveOutput, reject) => {
        const child = spawn(electronPath, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profilePath}`, mainPath], {
          cwd: repoRoot, stdio: ["ignore", "pipe", "pipe"],
          env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", PROVIDER_GROUP_PROFILE: profilePath, PROVIDER_GROUP_HTML: htmlPath },
        });
        let stdout = "", stderr = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error(`Provider grouping timed out. ${stderr}`)); }, 20_000);
        child.stdout.on("data", chunk => { stdout += String(chunk); });
        child.stderr.on("data", chunk => { stderr += String(chunk); });
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Provider grouping exited ${code}. ${stderr}`)); });
      });
      const line = output.split("\n").find(entry => entry.startsWith("PROVIDER_GROUP_RESULT:"));
      if (!line) throw Error(`No provider grouping result: ${output}`);
      const result = JSON.parse(line.slice("PROVIDER_GROUP_RESULT:".length));
      const noMutations = { keys: [], deletes: [], saves: [], auth: [], models: [] };
      expect(result.initial.groups.map((group: { label: string }) => group.label)).toEqual(["Cloud", "Local"]);
      expect(result.initial.groups[0].names).toHaveLength(6);
      expect(result.expanded.groups.map((group: { label: string }) => group.label)).toEqual(["Cloud", "Local"]);
      expect(result.expanded.groups[0].names.filter((name: string) => name === "Venice AI")).toHaveLength(1);
      expect(result.expanded.groups[0].names.filter((name: string) => name === "abliteration.ai")).toHaveLength(1);
      expect(result.expanded.groups[0].names.filter((name: string) => name === "Kimi (Moonshot)")).toHaveLength(1);
      expect(result.expanded.groups[1]).toEqual({ label: "Local", names: ["Ollama", "LM Studio", "Custom endpoint"] });
      expect(result.collapsed.groups[0].names).toHaveLength(6);
      expect(result.kimiSearch.query).toBe("kimi");
      expect(result.veniceSearch.query).toBe("venice");
      expect(result.localSearch.query).toBe("ollama");
      expect(result.kimiSearch.groups).toEqual([{ label: "Cloud", names: ["Kimi (Moonshot)"] }]);
      expect(result.veniceSearch.groups).toEqual([{ label: "Cloud", names: ["Venice AI"] }]);
      expect(result.abliterationSearch.groups).toEqual([{ label: "Cloud", names: ["abliteration.ai"] }]);
      expect(result.abliterationSearch.oldGroup).toBe(false);
      // "ollama" also matches the Ollama Cloud card, which sits with the clouds.
      expect(result.localSearch.groups).toEqual([{ label: "Cloud", names: ["Ollama Cloud"] }, { label: "Local", names: ["Ollama"] }]);
      for (const snapshot of [result.initial, result.expanded, result.collapsed, result.kimiSearch, result.veniceSearch, result.localSearch, result.afterGrouping]) {
        expect(snapshot.oldGroup).toBe(false);
        expect(snapshot.mutations).toEqual(noMutations);
      }
      // Venice has its own key now: the old preset's shared slot and its endpoint button are gone.
      expect(result.veniceDetail.keyTitles).toEqual(["VENICE_API_KEY"]);
      expect(result.veniceDetail.credentialHints).not.toContain("OPENAI_COMPATIBLE_API_KEY");
      expect(result.veniceDetail.controls).toContain("Add key");
      expect(result.veniceDetail.controls).not.toContain("Use this endpoint");
      expect(result.abliterationDetail.keyTitles).toEqual(["ABLIT_KEY"]);
      expect(result.abliterationDetail.controls).toContain("Add key");
      expect(result.kimiDetail.credentialHints.filter((line: string) => line === "MOONSHOT_API_KEY")).toHaveLength(1);
      expect(result.kimiDetail.controls).not.toContain("Use this endpoint");
      expect(result.storedRender.after).toEqual(result.storedRender.before);
      expect(result.storedKimi.controls).toContain("Update key");
      expect(result.storedVenice.controls).toContain("Update key");
      expect(result.final.mutations).toEqual({
        keys: [{ provider: "venice", envVar: "VENICE_API_KEY" }, { provider: "abliteration", envVar: "ABLIT_KEY" },
          { provider: "kimi", envVar: "MOONSHOT_API_KEY" }, { provider: "kimi", envVar: "MOONSHOT_API_KEY" },
          { provider: "venice", envVar: "VENICE_API_KEY" }],
        deletes: ["MOONSHOT_API_KEY", "VENICE_API_KEY"],
        saves: [], auth: [], models: [],
      });
      expect(result.final.cloudProbes).toEqual(expect.arrayContaining([
        { provider: "kimi", url: "https://api.moonshot.ai/v1", envVar: "MOONSHOT_API_KEY" },
        { provider: "venice", url: "https://api.venice.ai/api/v1", envVar: "VENICE_API_KEY" },
      ]));
      expect(result.final.cloudProbes.some((probe: { provider: string }) => probe.provider === "openai-compatible")).toBe(false);
      expect(result.network).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 25_000);
});
