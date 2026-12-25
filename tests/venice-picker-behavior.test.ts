import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

it("lists Venice models only once Venice has its own key and selects the native Venice provider", async () => {
  const directory = await mkdtemp(join(tmpdir(), "venice-picker-test-"));
  const repo = resolve(import.meta.dirname, "..");
  try {
    await build({
      stdin: { resolveDir: repo, loader: "jsx", contents: `
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {ProvidersPane} from './src/renderer/src/components/ProvidersPane.tsx';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import './src/renderer/styles.css';
        const root=createRoot(document.getElementById('root')), probes=[], picks=[];
        window.agenc={providerAuthState:async provider=>({provider,preference:'auto',effectiveMode:null,
          available:{oauth:false,apiKey:false},appliesTo:'new-sessions'}),
          openaiAuthMode:async()=>null,providerBalance:async provider=>initialProviderBalance(provider)};
        const custom={provider:'openai-compatible',usable:true,keyEnvVar:'OPENAI_COMPATIBLE_API_KEY',keyStatus:'present'};
        const venice={provider:'venice',usable:false,keyEnvVar:'VENICE_API_KEY',keyStatus:'missing'};
        const api={entries:[custom,venice],error:null,storedKeys:['OPENAI_COMPATIBLE_API_KEY'],
          grokAccount:null,grokBusy:false,grokError:null,grokProgress:null,openaiAccount:null,openaiBusy:false,
          openaiError:null,openaiAuthMode:null,openaiAuthModeKnown:true,credentialGeneration:0,openaiCredentialGeneration:0,
          defaultProvider:'venice',defaultModel:'',onOpenaiSignIn:null,
          onProbeCloud:async(...args)=>{probes.push(args);return {ok:true,models:['llama-3.2-3b','gemini-3-6-flash']}},
          onProbeLocal:async()=>({ok:true,models:[]}),onUseProvider:(...args)=>picks.push(args)};
        // The Custom endpoint's key, even with the Custom endpoint on Venice, is never Venice's key.
        window.fixture={probes,picks,render:keyed=>root.render(<ProvidersPane api={{...api,compatBaseUrl:'https://api.venice.ai/api/v1',
          ...(keyed?{entries:[custom,{...venice,usable:true,keyStatus:'present'}],storedKeys:['OPENAI_COMPATIBLE_API_KEY','VENICE_API_KEY'],credentialGeneration:1}:{})}}/>)};
        window.fixture.render(false);
      ` }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"),
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" }, logLevel: "silent",
    });
    await writeFile(join(directory, "index.html"), '<html class="theme-dark"><head><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron'),assert=require('node:assert/strict');
      app.setPath('userData',${JSON.stringify(join(directory, "profile"))});
      app.whenReady().then(async()=>{
        const win=new BrowserWindow({show:false,width:1100,height:1000,webPreferences:{offscreen:true,sandbox:true}});
        win.webContents.session.webRequest.onBeforeRequest((request,cb)=>cb({cancel:/^https?:/.test(request.url)}));
        const js=code=>win.webContents.executeJavaScript('(()=>{'+code+'})()');
        const pause=()=>new Promise(r=>setTimeout(r,150));
        try {
          await win.loadFile(${JSON.stringify(join(directory, "index.html"))});await pause();
          await js('document.querySelector(".prov-more").click()');await pause();
          assert.equal(await js('return fixture.probes.length'),0);
          await js('fixture.render(true)');await pause();
          assert.deepEqual(await js('return fixture.probes'),[['venice','https://api.venice.ai/api/v1','VENICE_API_KEY']]);
          await js('document.querySelector(\'[data-provider="venice"] .prov-row\').click()');await pause();
          await js('document.querySelector(\'[data-provider="venice"] .prov-model-btn\').click()');await pause();
          assert.equal(await js('return !!document.querySelector(\'input[placeholder="Search 2 models…"]\')'),true);
          assert.equal(await js('return document.body.textContent.includes("No models match")'),false);
          await js('document.documentElement.className="theme-glass"');await pause();
          await js('const b=[...document.querySelectorAll("button")].find(x=>x.querySelector(".mp-row-name")?.textContent==="llama-3.2-3b"); if(!b) throw Error("Missing model button: "+[...document.querySelectorAll("button")].map(x=>x.textContent).join("|")); b.click()');await pause();
          assert.deepEqual(await js('return fixture.picks'),[['venice','llama-3.2-3b']]);
          console.log('VENICE_PICKER_OK');app.exit(0);
        } catch(error){console.error(error);app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const electron = createRequire(import.meta.url)("electron") as string;
      const child = spawn(electron, [join(directory, "main.cjs")], { env: { ...process.env, ELECTRON_RUN_AS_NODE: "" }, stdio: ["ignore", "pipe", "pipe"] });
      let output = "";
      const timer = setTimeout(() => child.kill("SIGKILL"), 25_000);
      child.stdout.on("data", chunk => { output += String(chunk); });
      child.stderr.on("data", chunk => { output += String(chunk); });
      child.on("error", reject);
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(output) : reject(Error(output)); });
    });
    expect(output).toContain("VENICE_PICKER_OK");
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 30_000);
