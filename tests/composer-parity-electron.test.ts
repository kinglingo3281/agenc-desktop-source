import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
const baseline = "a0c13b6";
// The old composer is read from Git history. The public source has a fresh history without that commit.
const hasBaseline = (() => { try { execFileSync("git", ["cat-file", "-e", `${baseline}^{commit}`], { cwd: repo, stdio: "ignore" }); return true; } catch { return false; } })();

it.skipIf(!hasBaseline)("preserves the disabled composer and exercises files, skills and commands in three themes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-composer-parity-"));
  const captures = process.env.AGENC_COMPOSER_CAPTURES;
  if (captures) await mkdir(captures, { recursive: true });
  try {
    for (const legacy of [true, false]) {
      const name = legacy ? "legacy" : "current";
      await build({ stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import {settingsCache} from './src/renderer/src/settingsData.ts';
        import './src/renderer/styles.css';
        const calls={send:[],files:[],skills:[],stop:0,attach:0};
        const params=new URLSearchParams(location.search);
        const enabled=params.get('enabled')==='1';
        let project='/fixture/project', running=false;
        settingsCache.plugins={plugins:[{id:'review-tools',name:'review-tools',displayName:'Review tools',
          installed:true,enabled:true,verificationState:'unsigned-local',
          commands:[{name:'review-tools:check',description:'Check the current change',argumentHint:'<scope>'}]}],
          skills:[{id:'fixture:skill:review',name:'Review',description:'Review a change',source:'fixture'}]};
        window.agenc=new Proxy({timeline:enabled,platform:'linux',
          composerFiles:async(p,q)=>{calls.files.push([p,q]);
            await new Promise(r=>setTimeout(r,q==='slow'?300:10));
            if(q==='error')throw Error('fixture');
            return {paths:q==='many'?Array.from({length:30},(_,i)=>'src/file-'+i+'.ts'):q==='none'?[]:q==='slow'?['stale.ts']:q==='new'?['new.ts']:
              ['src/renderer/src/components/Composer.tsx','src/a "quoted" file.ts',
               'src/'+ 'long-directory-name/'.repeat(8)+'reference.ts'],limited:false};},
          composerSkills:async(p)=>{calls.skills.push(p);return [{name:'review',description:'Review a change and check its behavior'},
            {name:'project:check',description:'Check this project'}];},
          pickFile:async()=>{calls.attach++;return [];},
          pluginStatus:async()=>settingsCache.plugins,
        },{get:(target,key)=>key in target?target[key]:()=>Promise.resolve(undefined)});
        const root=createRoot(document.getElementById('root'));
        const render=()=>flushSync(()=>root.render(<div className="app"><main className="main"><Composer
          projectCwd={project} projectSessionId="fixture-session" running={running} allowQueue disabled={false}
          onSend={(...args)=>{calls.send.push(args);return true;}} onStop={()=>{calls.stop++;}} /></main></div>));
        render();
        const input=()=>document.querySelector('.composer textarea');
        window.fixture={calls, setProject(p){project=p;render();},setRunning(v){running=v;render();},
          setText(text){const field=input();field.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(field,text);
            field.setSelectionRange(text.length,text.length);field.dispatchEvent(new InputEvent('input',{bubbles:true,data:text,inputType:'insertText'}));},
          snapshot(){const menu=document.querySelector('.composer-mention-menu');const box=menu?.getBoundingClientRect();
            return {value:input().value,menu:!!menu,options:[...(menu?.querySelectorAll('[role="option"]')||[])].map(n=>n.textContent),
              selected:menu?.querySelector('[aria-selected="true"]')?.textContent,
              note:menu?.querySelector('[role="status"]')?.textContent,
              scrollTop:menu?.scrollTop,
              expanded:input().getAttribute('aria-expanded'),active:input().getAttribute('aria-activedescendant'),
              box:box&&{left:Math.round(box.left),right:Math.round(box.right),top:Math.round(box.top),bottom:Math.round(box.bottom)},
              labelHeights:[...(menu?.querySelectorAll(".composer-mention-menu-slug")||[])].map(n=>Math.round(n.getBoundingClientRect().height)),
              surface:menu&&getComputedStyle(menu).backgroundColor,blur:menu&&getComputedStyle(menu).backdropFilter,
              markup:document.querySelector('.composer').outerHTML.replace(/:r[0-9a-z]+:/g,':id:')};}};
      `, resolveDir: repo, sourcefile: "composer-parity-fixture.jsx", loader: "jsx" },
        bundle: true, format: "iife", platform: "browser", outfile: join(directory, `${name}.js`), logLevel: "silent",
        plugins: [{ name: "fixture", setup(builder) {
          builder.onResolve({ filter: /whisper-capture\.worklet\.js\?worker&url$/ }, () => ({ path: "worklet", namespace: "fixture" }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: 'export default "about:blank";', loader: "js" }));
          if (legacy) builder.onLoad({ filter: /(?:components\/Composer\.tsx|renderer\/styles\.css)$/ }, args => ({
            contents: execFileSync("git", ["show", `${baseline}:${args.path.slice(repo.length + 1)}`], { cwd: repo, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }),
            loader: args.path.endsWith("css") ? "css" : "tsx", resolveDir: resolve(args.path, ".."),
          }));
          // Modules the baseline Composer imports that this tree no longer has (the AgenC
          // account's model access, the phone's remote renderer): taken from the baseline too.
          if (legacy) builder.onResolve({ filter: /\/(?:rendererRuntime|agencModelAccess)\.js$/ }, args => ({
            path: resolve(args.resolveDir, args.path.replace(/\.js$/, args.path.includes("rendererRuntime") ? ".tsx" : ".ts")), namespace: "baseline",
          }));
          builder.onLoad({ filter: /.*/, namespace: "baseline" }, args => ({
            contents: execFileSync("git", ["show", `${baseline}:${args.path.slice(repo.length + 1)}`], { cwd: repo, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 }),
            loader: args.path.endsWith("tsx") ? "tsx" : "ts", resolveDir: resolve(args.path, ".."),
          }));
        } }], loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
      await writeFile(join(directory, `${name}.html`), `<!doctype html><html class="platform-linux"><head><meta charset="utf-8"><link rel="stylesheet" href="${name}.css"><style>html,body,#root{height:100%;margin:0}*:not(.composer-catalog-label){animation:none!important;transition:none!important}.app,.main{height:100%;min-width:0}.main{display:flex;flex-direction:column;justify-content:flex-end;padding:20px;box-sizing:border-box}</style></head><body><div id="root"></div><script src="${name}.js"></script></body></html>`);
    }
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow}=require('electron');
      app.setPath('userData',process.env.COMPOSER_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        let win;
        try {
          const fs=require('node:fs'),path=require('node:path');
          win=new BrowserWindow({width:760,height:580,show:false,webPreferences:{offscreen:true,backgroundThrottling:false}});
          const wait=ms=>new Promise(r=>setTimeout(r,ms));
          const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
          const key=keyCode=>{win.webContents.sendInputEvent({type:'keyDown',keyCode});win.webContents.sendInputEvent({type:'keyUp',keyCode});};
          const set=async text=>{await js('window.fixture.setText('+JSON.stringify(text)+');');await wait(200);};
          const snap=()=>js('return window.fixture.snapshot();');
          const results={off:[],themes:[]};
          for(const build of ['legacy','current']){
            await win.loadFile(path.join(process.env.COMPOSER_DIR,build+'.html'));await wait(200);
            win.webContents.focus();await set('ordinary text, unchanged');
            const ordinary=await snap();key('Enter');await wait(60);
            await set('@review');const mention=await snap();key('Enter');await wait(60);
            const inserted=await snap();key('Enter');await wait(60);
            await set('$review');const dollar=await snap();
            results.off.push({ordinary,mention,inserted,dollar,calls:await js('return window.fixture.calls;')});
          }
          await win.loadFile(path.join(process.env.COMPOSER_DIR,'current.html'),{query:{enabled:'1'}});await wait(200);
          win.webContents.focus();
          await set('ordinary text, unchanged');key('Enter');await wait(60);
          results.normal=await js('return window.fixture.calls.send;');
          for(const theme of ['light','dark','glass']){
            await js('document.documentElement.className="platform-linux theme-'+theme+'";');
            await set('@comp');const files=await snap();
            key('Down');await wait(30);const arrow=await snap();key('Enter');await wait(60);
            const inserted=await snap();key('Enter');await wait(50);
            await set('$rev');const skills=await snap();key('Enter');await wait(50);const skillInsert=await snap();key('Enter');await wait(50);
            await set('/');const commands=await snap();key('Escape');await wait(50);const escaped=await snap();
            await set('/review');key('Enter');await wait(50);const plugin=await snap();
            for(const [kind,text] of [['files','@comp'],['skills','$'],['commands','/']]){
              await set(text);
              if(process.env.AGENC_COMPOSER_CAPTURES){const image=await win.webContents.capturePage();fs.writeFileSync(path.join(process.env.AGENC_COMPOSER_CAPTURES,theme+'-'+kind+'.png'),image.toPNG());}
            }
            results.themes.push({theme,files,arrow,inserted,skills,skillInsert,commands,escaped,plugin});
          }
          await set('@many');for(let i=0;i<29;i++)key('Down');await wait(60);results.scrolled=await snap();
          await set('/attach ');key('Enter');await wait(60);results.attach=await js('return window.fixture.calls.attach;');
          await set('@none');key('Escape');await wait(30);results.emptyEscape=await snap();
          await set('@error');results.error=await snap();
          await set('@slow');await set('@new');await wait(200);results.race=await snap();
          await set('@comp');await js('window.fixture.setProject("/fixture/other");');await wait(50);results.changed=await snap();
          await set('$');results.projectCalls=await js('return window.fixture.calls.skills;');
          await js('window.fixture.setRunning(true);');await set('/stop');key('Enter');await wait(50);
          results.stop=await js('return window.fixture.calls.stop;');
          await set('@comp');await js('document.querySelectorAll(".composer-mention-menu [role=option]")[0].dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));');await wait(50);results.mouse=await snap();
          win.setSize(360,580);await set('@comp');results.narrow=await snap();
          if(process.env.AGENC_COMPOSER_CAPTURES){const image=await win.webContents.capturePage();fs.writeFileSync(path.join(process.env.AGENC_COMPOSER_CAPTURES,'narrow-files.png'),image.toPNG());}
          const hover=await js('const row=document.querySelectorAll(".composer-mention-menu [role=option]")[2];const rect=row.getBoundingClientRect();return {x:Math.round(rect.left+20),y:Math.round(rect.top+10)};');
          win.webContents.sendInputEvent({type:'mouseMove',...hover});await wait(1800);
          results.hover=await js('const label=document.querySelectorAll(".composer-catalog-label")[2];return {x:label.getBoundingClientRect().x,parentX:label.parentElement.getBoundingClientRect().x,overflow:label.style.getPropertyValue("--catalog-overflow")};');
          process.stdout.write(JSON.stringify(results));
        }catch(error){process.stderr.write(String(error.stack||error));process.exitCode=1;}
        finally{win?.destroy();app.quit();}
      });
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const child = spawn(electron, ["--no-sandbox", join(directory, "main.cjs")], { env: {
        ...process.env, ELECTRON_DISABLE_SANDBOX: "1",
        COMPOSER_PROFILE: join(directory, "profile"), COMPOSER_DIR: directory,
      } });
      let stdout = "", stderr = "";
      const timeout = setTimeout(() => { child.kill(); reject(new Error("Composer Electron check timed out")); }, 45_000);
      child.stdout.on("data", (data: Buffer) => { stdout += data.toString(); });
      child.stderr.on("data", (data: Buffer) => { stderr += data.toString(); });
      child.on("error", reject);
      child.on("exit", code => { clearTimeout(timeout); code === 0 ? resolveOutput(stdout) : reject(new Error(stderr)); });
    });
    const result = JSON.parse(output);
    // Same real component, markup and requests as the pinned starting commit.
    expect(result.off[1]).toEqual(result.off[0]);
    expect(result.normal).toEqual([result.off[0].calls.send[0]]);
    for (const row of result.themes) {
      expect(row.files.options).toHaveLength(3);
      expect(row.files.expanded).toBe("true");
      expect(row.files.blur).toBe("none");
      for (const height of [...row.files.labelHeights, ...row.skills.labelHeights, ...row.commands.labelHeights]) expect(height).toBeGreaterThan(10);
      expect(row.files.surface).not.toBe("rgba(0, 0, 0, 0)");
      expect(row.files.box.top).toBeGreaterThanOrEqual(0);
      expect(row.arrow.selected).toContain('a "quoted" file.ts');
      expect(row.inserted.value).toBe('[file: "src/a \\"quoted\\" file.ts"] ');
      expect(row.skillInsert.value).toBe("$review ");
      expect(row.commands.options.some((text: string) => text.includes("/attach"))).toBe(true);
      expect(row.escaped.menu).toBe(false);
      expect(row.plugin.value).toBe("/review-tools:check ");
    }
    expect(result.scrolled.scrollTop).toBeGreaterThan(0);
    expect(result.scrolled.selected).toBe("@src/file-29.ts");
    expect(result.attach).toBe(1);
    expect(result.emptyEscape.menu).toBe(false);
    expect(result.error.note).toContain("could not be loaded");
    expect(result.race.options).toEqual(["@new.ts"]);
    expect(result.changed.menu).toBe(false);
    expect(result.projectCalls.at(-1).cwd).toBe("/fixture/other");
    expect(result.stop).toBe(1);
    expect(result.mouse.value).toBe('[file: "src/renderer/src/components/Composer.tsx"] ');
    expect(parseFloat(result.hover.overflow)).toBeGreaterThan(0);
    expect(result.hover.x).toBeLessThan(result.hover.parentX);
    expect(result.narrow.box.left).toBeGreaterThanOrEqual(0);
    expect(result.narrow.box.right).toBeLessThanOrEqual(360);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 60_000);
