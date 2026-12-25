import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

describe.skipIf(process.platform === "linux")("Providers settings audit regressions", () => {
  it("offers the old Venice preset's key once, binds detection to the edited URL, and recovers from failed operations", async () => {
    const directory = await mkdtemp(join(tmpdir(), "agenc-provider-audit-"));
    try {
      await build({ stdin: { contents: String.raw`
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { flushSync } from "react-dom";
        import { ProvidersPane } from "./src/renderer/src/components/ProvidersPane.tsx";
        import "./src/renderer/styles.css";
        const unhandled = [];
        let unavailableOauth = false;
        window.addEventListener("unhandledrejection", event => { unhandled.push(String(event.reason)); event.preventDefault(); });
        window.agenc = { openaiAuthMode: async () => null,
          providerAuthState: async provider => ({ provider, preference: unavailableOauth ? "oauth" : "auto", effectiveMode: null,
            available: { oauth: false, apiKey: unavailableOauth }, appliesTo: "new-sessions" }) };
        const root = createRoot(document.getElementById("root"));
        const calls = { cloud: [], local: [], saves: [], deletes: [], warnings: [], models: [], keys: [], adopt: [] };
        let api, key = 0, heldSave, heldDelete, heldProbe, heldAdopt, failCloud = false;
        const noop = () => {};
        const render = () => flushSync(() => root.render(<ProvidersPane key={key} api={api} />));
        const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
        const card = id => document.querySelector('[data-provider="' + id + '"]');
        const button = (id, label) => [...card(id).querySelectorAll('button')].find(node => node.textContent.trim() === label);
        const open = async id => {
          if (!card(id)) { document.querySelector('.prov-more').click(); await settle(); }
          card(id).querySelector('.prov-row').click(); await settle();
        };
        const input = async (node, value) => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(node, value);
          node.dispatchEvent(new Event("input", { bubbles: true })); await settle();
        };
        function reset(variant) {
          key += 1; heldSave = null; heldDelete = null; heldProbe = null; heldAdopt = null;
          for (const list of Object.values(calls)) list.length = 0;
          failCloud = variant === "cloud";
          unavailableOauth = variant === "unavailable-oauth";
          api = {
            entries: [...(variant === "venice" ? [{ provider: "venice", usable: false, keyEnvVar: "VENICE_API_KEY" }] : []),
              { provider: "openai-compatible", usable: true, keyEnvVar: "OPENAI_COMPATIBLE_API_KEY" },
              { provider: "cerebras", usable: false, keyEnvVar: "CEREBRAS_API_KEY" },
              { provider: "grok", usable: unavailableOauth, keyEnvVar: "XAI_API_KEY" }],
            error: null, storedKeys: unavailableOauth ? ["XAI_API_KEY"] : variant === "cloud" ? ["CEREBRAS_API_KEY"] : ["OPENAI_COMPATIBLE_API_KEY"],
            onSetKey: (provider, envVar) => calls.keys.push({ provider, envVar }),
            onDeleteKey: envVar => { calls.deletes.push(envVar); return new Promise((resolve, reject) => { heldDelete = { resolve, reject }; }); },
            grokAccount: null, grokBusy: false, grokError: null, grokProgress: null,
            onGrokSignIn: noop, onGrokSignOut: noop,
            openaiAccount: null, openaiBusy: false, openaiError: null, openaiAuthMode: null, openaiAuthModeKnown: true,
            credentialGeneration: 0, openaiCredentialGeneration: 0, onOpenaiSignIn: noop, onOpenaiSignOut: noop,
            onProbeCloud: async (provider, url, envVar) => {
              calls.cloud.push({ provider, url, envVar });
              if (failCloud) throw Error("Fixture IPC rejection");
              return { ok: true, models: ["fixture-model"] };
            },
            onProbeLocal: (provider, url) => {
              calls.local.push({ provider, url });
              if (url.endsWith(":19002")) return new Promise(resolve => { heldProbe = resolve; });
              if (url.endsWith(":19004")) return Promise.reject(Error("Fixture local rejection"));
              return Promise.resolve({ ok: true, models: ["fixture-local"] });
            },
            onSaveLocalUrl: (provider, url) => { calls.saves.push({ provider, url }); return new Promise((resolve, reject) => { heldSave = { resolve, reject }; }); },
            localBaseUrls: { ollama: "http://127.0.0.1:19001", lmstudio: "http://127.0.0.1:19010/v1" },
            // The old Venice preset left the Custom endpoint on Venice, with its key in the Custom endpoint's slot.
            compatBaseUrl: variant === "venice" ? "https://api.venice.ai/api/v1" : "https://custom.example.test/v1",
            onAdoptVeniceKey: () => { calls.adopt.push(true); return new Promise((resolve, reject) => { heldAdopt = { resolve, reject }; }); },
            defaultProvider: "openai-compatible", defaultModel: "custom-model",
            onUseProvider: (provider, model) => calls.models.push({ provider, model }),
            spendWarnings: variant === "venice" ? { venice: 15 } : { "openai-compatible": 15 },
            onSpendWarningChange: (provider, amount) => calls.warnings.push({ provider, amount }),
          }; render();
        }
        window.__PROVIDER_AUDIT_RESULT = (async () => {
          reset("venice"); await settle();
          const mounted = { cloud: [...calls.cloud], local: [...calls.local] };
          await open("venice");
          const offer = { line: !!card("venice").querySelector(".prov-key-offer"), picker: !!card("venice").querySelector(".prov-model-btn"),
            spend: !!card("venice").querySelector(".provider-spend-panel"), keyTitle: card("venice").querySelector(".prov-key-line .prov-line-title").title };
          button("venice", "Use that key").click(); await settle();
          const copying = button("venice", "Copying…"); copying.click();
          const adoptPending = { disabled: copying.disabled, calls: calls.adopt.length, addKeyDisabled: button("venice", "Add key").disabled };
          heldAdopt.resolve({ ok: false, error: "The Custom endpoint does not point to Venice, so its key is not copied." }); await settle();
          const refused = card("venice").querySelector('[role="alert"]').textContent;
          button("venice", "Use that key").click(); await settle();
          heldAdopt.reject(Error("Fixture IPC rejection")); await settle();
          const failed = card("venice").querySelector('[role="alert"]').textContent;
          button("venice", "Use that key").click(); await settle();
          // Settings saves the copy and reads the keys again; Venice then lists its models with its own key.
          api = { ...api, storedKeys: ["OPENAI_COMPATIBLE_API_KEY", "VENICE_API_KEY"], credentialGeneration: 1 }; render();
          heldAdopt.resolve({ ok: true }); await settle(); await wait(60); await settle();
          const adopted = { line: !!card("venice").querySelector(".prov-key-offer"), error: !!card("venice").querySelector('[role="alert"]'),
            picker: !!card("venice").querySelector(".prov-model-btn"), saved: card("venice").querySelector(".prov-key-line").textContent.includes("Saved") };
          button("venice", "Off").click(); await settle();
          card("venice").querySelector(".prov-model-btn").click(); await settle();
          const refreshPresent = !!document.querySelector(".mp-refresh");
          [...document.querySelectorAll("button")].find(node => node.querySelector(".mp-row-name")?.textContent === "fixture-model").click(); await wait(160);
          const venice = { mounted, offer, pending: adoptPending, refused, failed, adopted, refreshPresent, adoptCalls: calls.adopt.length,
            warnings: [...calls.warnings], models: [...calls.models], cloud: [...calls.cloud] };

          reset("local"); await settle(); await open("ollama");
          const localInput = card("ollama").querySelector('.prov-url');
          const initialUrl = localInput.value;
          await input(localInput, "http://127.0.0.1:19002");
          const invalidated = !button("ollama", "Save server");
          button("ollama", "Detect").click(); await settle();
          await input(localInput, "http://127.0.0.1:19003");
          heldProbe({ ok: true, models: ["stale-model"] }); await settle();
          const staleIgnored = !button("ollama", "Save server") && !card("ollama").textContent.includes("Server connected");
          await input(localInput, "http://127.0.0.1:19004");
          button("ollama", "Detect").click(); await settle();
          const localError = card("ollama").querySelector('[role="alert"]').textContent;
          await input(localInput, "file:///tmp/not-a-server");
          const beforeInvalid = calls.local.length;
          button("ollama", "Detect").click(); await settle();
          const invalidUrl = { callsUnchanged: calls.local.length === beforeInvalid, error: card("ollama").querySelector('[role="alert"]').textContent };
          await input(localInput, "http://127.0.0.1:19005/");
          button("ollama", "Detect").click(); await settle();
          const unsavedPickerHidden = !card("ollama").querySelector('.prov-model-btn');
          button("ollama", "Save server").click(); await settle();
          button("ollama", "Saving…").click();
          const localPending = { count: calls.saves.length, inputDisabled: localInput.disabled };
          heldSave.reject(Error("Fixture save rejection")); await settle();
          const localSaveError = card("ollama").querySelector('[role="alert"]').textContent;
          button("ollama", "Save server").click(); await settle(); heldSave.resolve(); await settle();
          const localSaved = { saved: card("ollama").textContent.includes("Server saved"), disabled: button("ollama", "Save server").disabled, calls: [...calls.saves] };
          const local = { initialUrl, invalidated, staleIgnored, unsavedPickerHidden, error: localError, invalidUrl, pending: localPending, saveError: localSaveError, saved: localSaved };
          await open("openai-compatible");
          const customKey = card("openai-compatible").querySelectorAll(".prov-key-line").length;
          button("openai-compatible", "Remove").click(); await settle();
          button("openai-compatible", "Remove").click();
          const removalPending = { count: calls.deletes.length, disabled: button("openai-compatible", "Update key").disabled };
          heldDelete.reject(Error("Fixture delete rejection")); await settle();
          const removalError = card("openai-compatible").querySelector('[role="alert"]').textContent;
          button("openai-compatible", "Remove").click(); await settle(); heldDelete.resolve(); await settle();
          const removal = { customKey, pending: removalPending, error: removalError, retried: calls.deletes.length === 2, errorCleared: !card("openai-compatible").querySelector('[role="alert"]') };

          reset("cloud"); await settle(); await open("cerebras");
          const cloudError = card("cerebras").querySelector('[role="alert"]').textContent;
          card("cerebras").querySelector('.prov-model-btn').click(); await settle();
          failCloud = false; document.querySelector('.mp-refresh').click(); await settle();
          const cloud = { error: cloudError, errorCleared: !card("cerebras").querySelector('[role="alert"]'), calls: [...calls.cloud] };
          reset("unavailable-oauth"); await settle(); await open("grok");
          const unverifiedAuth = { cloudCalls: [...calls.cloud], picker: !!card("grok").querySelector('.prov-model-btn') };
          return { venice, local, removal, cloud, unverifiedAuth, unhandled };
        })();
      `, resolveDir: repo, sourcefile: "provider-audit.jsx", loader: "jsx" },
        bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"),
        loader: { ".woff2": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" }, logLevel: "silent" });
      await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark"><head><link rel="stylesheet" href="renderer.css"></head><body><main id="root"></main><script src="renderer.js"></script></body></html>');
      await writeFile(join(directory, "main.cjs"), `
        const {app,BrowserWindow}=require('electron');
        app.setPath('userData',${JSON.stringify(join(directory, "profile"))});
        app.whenReady().then(async()=>{const win=new BrowserWindow({show:false,width:900,height:900,
          webPreferences:{offscreen:true,contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
          const network=[];
          win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{
            const remote=/^(https?|wss?):/.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});});
          try{await win.loadFile(${JSON.stringify(join(directory, "index.html"))});
            const result=await win.webContents.executeJavaScript('window.__PROVIDER_AUDIT_RESULT',true);
            process.stdout.write('PROVIDER_AUDIT:'+JSON.stringify({...result,network})+'\\n');app.quit();
          }catch(error){process.stderr.write(String(error.stack||error));app.exit(1);}});
      `);
      const output = await new Promise<string>((resolveOutput, reject) => {
        const child = spawn(electron, ["--headless", "--disable-gpu", join(directory, "main.cjs")], {
          cwd: directory, env: { PATH: process.env.PATH, TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" }, stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "", stderr = "";
        const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Provider audit timed out. " + stderr)); }, 20_000);
        child.stdout.on("data", chunk => { stdout += String(chunk); }); child.stderr.on("data", chunk => { stderr += String(chunk); });
        child.on("error", error => { clearTimeout(timer); reject(error); });
        child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error("Provider audit exited " + code + ": " + stderr)); });
      });
      const resultLine = output.split("\n").find(line => line.startsWith("PROVIDER_AUDIT:"));
      if (!resultLine) throw Error("Missing audit result: " + output);
      const result = JSON.parse(resultLine.slice("PROVIDER_AUDIT:".length));
      // Venice's card reads no key and sends nothing before it has its own key.
      expect(result.venice.mounted.cloud).toEqual([]);
      expect(result.venice.mounted.local).toEqual([
        { provider: "openai-compatible", url: "https://api.venice.ai/api/v1" },
        { provider: "ollama", url: "http://127.0.0.1:19001" },
        { provider: "lmstudio", url: "http://127.0.0.1:19010/v1" },
      ]);
      expect(result.venice.offer).toEqual({ line: true, picker: false, spend: true, keyTitle: "VENICE_API_KEY" });
      expect(result.venice.pending).toEqual({ disabled: true, calls: 1, addKeyDisabled: true });
      expect(result.venice.refused).toBe("The Custom endpoint does not point to Venice, so its key is not copied.");
      expect(result.venice.failed).toBe("Could not copy the key. Try again.");
      expect(result.venice.adopted).toEqual({ line: false, error: false, picker: true, saved: true });
      expect(result.venice.adoptCalls).toBe(3);
      expect(result.venice.refreshPresent).toBe(true);
      expect(result.venice.cloud).toEqual([{ provider: "venice", url: "https://api.venice.ai/api/v1", envVar: "VENICE_API_KEY" }]);
      expect(result.venice.warnings).toEqual([{ provider: "venice", amount: null }]);
      expect(result.venice.models).toEqual([{ provider: "venice", model: "fixture-model" }]);
      expect(result.local.initialUrl).toBe("http://127.0.0.1:19001");
      expect(result.local.invalidated).toBe(true);
      expect(result.local.staleIgnored).toBe(true);
      expect(result.local.unsavedPickerHidden).toBe(true);
      expect(result.local.error).toBe("Model discovery failed. Try again.");
      expect(result.local.invalidUrl).toEqual({ callsUnchanged: true, error: "Use an HTTP or HTTPS URL without credentials." });
      expect(result.local.pending).toEqual({ count: 1, inputDisabled: true });
      expect(result.local.saveError).toBe("Could not save the server. Try again.");
      expect(result.local.saved).toEqual({ saved: true, disabled: true, calls: [
        { provider: "ollama", url: "http://127.0.0.1:19005" }, { provider: "ollama", url: "http://127.0.0.1:19005" },
      ] });
      expect(result.removal).toEqual({ customKey: 1, pending: { count: 1, disabled: true },
        error: "Could not remove the key. Try again.", retried: true, errorCleared: true });
      expect(result.cloud.error).toBe("Model discovery failed. Try again.");
      expect(result.cloud.errorCleared).toBe(true);
      expect(result.cloud.calls).toEqual(Array.from({ length: 2 }, () => ({ provider: "cerebras", url: "https://api.cerebras.ai/v1", envVar: "CEREBRAS_API_KEY" })));
      expect(result.unverifiedAuth).toEqual({ cloudCalls: [], picker: false });
      expect(result.unhandled).toEqual([]);
      expect(result.network).toEqual([]);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }, 25_000);
});
