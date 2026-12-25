import { execFileSync, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;
type Paint = readonly [number, number, number, number];
interface Surface {
  outline: string;
  outlineStyle: string;
  outlineColor: Paint;
  borders: { width: string; style: string; color: Paint }[];
  shadow: string;
  shadowColors: Paint[];
  background: Paint;
  width: number;
  height: number;
}
interface FieldState {
  focused: boolean;
  visible: boolean;
  value: string;
  field: Surface;
  wrapper: Surface;
}
interface HarnessResult {
  network: string[];
  permissions: string[];
  errors: string[];
  workspace: {
    theme: string;
    focused: FieldState;
    typed: FieldState;
    filtered: string[];
    escaped: { closed: boolean; restored: boolean };
  }[];
  fields: {
    theme: string;
    name: string;
    resting: FieldState;
    focused: FieldState;
    row?: { focused: boolean; field: Surface };
  }[];
  buttons: { theme: string; focused: boolean; visible: boolean; field: Surface; accent: Paint }[];
}

function painted(color: Paint): boolean {
  return color[3] > 0;
}

function neutral(color: Paint): boolean {
  return !painted(color) || Math.max(...color.slice(0, 3)) - Math.min(...color.slice(0, 3)) <= 24;
}

function assertNeutral(surface: Surface, context: string): void {
  if (parseFloat(surface.outline) > 0 && surface.outlineStyle !== "none") {
    expect(neutral(surface.outlineColor), `${context}: outline ${surface.outlineColor}`).toBe(true);
  }
  for (const border of surface.borders) {
    if (parseFloat(border.width) > 0 && border.style !== "none") {
      expect(neutral(border.color), `${context}: border ${border.color}`).toBe(true);
    }
  }
  for (const color of surface.shadowColors) {
    expect(neutral(color), `${context}: shadow ${color}`).toBe(true);
  }
}

function hasFocusCue(focused: Surface, resting: Surface): boolean {
  return (parseFloat(focused.outline) > 0 && focused.outlineStyle !== "none" && painted(focused.outlineColor))
    || (focused.shadow !== resting.shadow && focused.shadowColors.some(painted))
    || focused.borders.some((border, index) => parseFloat(border.width) > 0 && painted(border.color)
      && JSON.stringify(border.color) !== JSON.stringify(resting.borders[index]?.color))
    || JSON.stringify(focused.background) !== JSON.stringify(resting.background);
}

it("keeps text field focus neutral across themes and gives workspace search one usable focus ring", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-input-focus-"));
  const captures = process.env.AGENC_INPUT_FOCUS_CAPTURES === "1"
    ? await mkdtemp(join(tmpdir(), "agenc-input-focus-captures-")) : "";
  try {
    await build({
      stdin: { contents: String.raw`
        import React from 'react';
        import {createRoot} from 'react-dom/client';
        import {flushSync} from 'react-dom';
        import {Composer} from './src/renderer/src/components/Composer.tsx';
        import './src/renderer/src/components/plugins/plugin-polish.css';
        import './src/renderer/src/components/plugins/mcp-editor.css';
        import './src/renderer/src/components/connections/telegram-agents.css';
        import './src/renderer/src/components/connections/connections.css';
        import './src/renderer/src/components/connections/ssh-connections.css';
        import './src/renderer/src/components/provider-connections.css';
        import './src/renderer/src/components/provider-spend.css';
        import './src/renderer/src/components/context-polish.css';
        import './src/renderer/styles.css';
        window.agenc={platform:'darwin'};
        const root=createRoot(document.getElementById('root'));
        const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
        const context=canvas.getContext('2d',{willReadFrequently:true});
        const paint=color=>{
          context.clearRect(0,0,1,1);context.fillStyle=color;context.fillRect(0,0,1,1);
          return [...context.getImageData(0,0,1,1).data];
        };
        const surface=node=>{
          const s=getComputedStyle(node),r=node.getBoundingClientRect();
          return {outline:s.outlineStyle==='none'?'0px':s.outlineWidth,outlineStyle:s.outlineStyle,outlineColor:paint(s.outlineColor),
            borders:['Top','Right','Bottom','Left'].map(side=>({width:s['border'+side+'Width'],style:s['border'+side+'Style'],color:paint(s['border'+side+'Color'])})),
            shadow:s.boxShadow,shadowColors:(s.boxShadow.match(/rgba?\([^)]*\)|color\(srgb[^)]*\)/g)??[]).map(paint),
            background:paint(s.backgroundColor),width:r.width,height:r.height};
        };
        // Representative DOM uses the actual field classes and component styles.
        // Workspace search below renders Composer's real controlled WorkspaceChip.
        const input=(props={})=><input id="tested-field" aria-label="Fixture field" type="text" {...props}/>;
        const area=(props={})=><textarea id="tested-field" aria-label="Fixture field" {...props}/>;
        const samples={
          'plain text':()=>input(),
          'plain search':()=>input({type:'search'}),
          'email':()=>input({type:'email'}),
          'url':()=>input({type:'url'}),
          'telephone':()=>input({type:'tel'}),
          'number':()=>input({type:'number'}),
          'textarea':()=>area(),
          'editable textbox':()=> <div id="tested-field" role="textbox" contentEditable suppressContentEditableWarning aria-label="Fixture field"/>,
          'dialog text':()=> <div className="dialog"><div className="field">{input()}</div></div>,
          'dialog textarea':()=> <div className="dialog">{area()}</div>,
          'settings':()=> <div className="settings-view"><div className="setting-control">{input()}</div></div>,
          'credential':()=> <div className="dialog secret-dialog">{input({type:'password',className:'secret-input'})}</div>,
          'browser address':()=> <div className="browser-toolbar">{input({className:'browser-url'})}</div>,
          'free reply':()=> <div className="ask-free">{input()}</div>,
          'session search':()=> <div className="search-box">{input({type:'search'})}<button className="search-row">Fixture session</button></div>,
          'plugin search':()=> <div className="plugins-pane plugin-polished"><div className="plugin-search">{input({type:'search'})}</div></div>,
          'plugin field':()=> <div className="plugins-pane plugin-polished"><div className="plugin-field">{input()}</div></div>,
          'plugin textarea':()=> <div className="plugins-pane plugin-polished"><div className="plugin-field">{area()}</div></div>,
          'mcp field':()=> <div className="plugins-pane plugin-polished"><div className="plugin-mcp-editor mcp-editor-redesign"><div className="plugin-field">{input()}</div></div></div>,
          'context search':()=> <div className="tka-menu context-polished-menu"><div className="tka-search">{input({type:'search'})}</div></div>,
          'telegram text':()=> <div className="dialog telegram-agents-dialog">{input()}</div>,
          'telegram textarea':()=> <div className="dialog telegram-agents-dialog">{area()}</div>,
          'connections':()=> <div className="settings-view connections-settings">{input()}</div>,
          'ssh connection':()=> <div className="settings-view ssh-connections">{input()}</div>,
          'provider key':()=> <div className="settings-view"><div className="prov-card"><div className="key-editor">{input({type:'password'})}</div></div></div>,
          'provider budget':()=> <div className="provider-spend-panel"><div className="provider-warning-controls"><label className="provider-warning-field">{input({type:'number'})}</label></div></div>,
          'permission reply':()=> <div className="perm-sheet">{input({className:'perm-sheet-input'})}</div>,
          'queued prompt':()=> <div>{area({className:'queue-input'})}</div>,
        };
        let revision=0;
        window.fixture={
          names:Object.keys(samples),
          mount:name=>{
            flushSync(()=>root.render(<main key={++revision} style={{padding:40,width:760}}>
              <button id="before-field">Before field</button>{samples[name]()}</main>));
            document.querySelector('#before-field').focus();
          },
          workspace:()=>flushSync(()=>root.render(<div className="app" key={++revision}>
            <div className="panel" style={{position:'absolute',inset:24,display:'flex',justifyContent:'flex-end'}}>
              <Composer running={false} disabled={false} onSend={()=>true} onStop={()=>{}}
                workspace={{label:'Desktop',value:'/fixtures/desktop',options:[
                  {cwd:'/fixtures/desktop',name:'Desktop'},{cwd:'/fixtures/core',name:'Core'}
                ],onPick:()=>{},onBrowse:()=>{},onClear:()=>{}}}/>
            </div></div>)),
          focusTrigger:()=>document.querySelector('.composer-ws').focus(),
          // With reduced motion a change still passes through one frame of a transition: what is measured is where it ends.
          snap:async(selector='#tested-field')=>{
            await Promise.all(document.getAnimations().filter(change=>change instanceof CSSTransition).map(change=>change.finished.catch(()=>{})));
            const field=document.querySelector(selector);
            return {focused:document.activeElement===field,visible:field.matches(':focus-visible'),value:field.value??field.textContent,
              field:surface(field),wrapper:surface(field.closest('.provider-warning-controls')??field.parentElement)};
          },
          button:()=>{
            const node=document.querySelector('#before-field');
            const probe=document.createElement('span');probe.style.color='var(--ui-accent)';document.body.append(probe);
            const accent=paint(getComputedStyle(probe).color);probe.remove();
            return {focused:document.activeElement===node,visible:node.matches(':focus-visible'),field:surface(node),accent};
          },
          row:()=>{const node=document.querySelector('.search-row');return {focused:document.activeElement===node,field:surface(node)}},
          filtered:()=>[...document.querySelectorAll('.ws-row.project')].map(node=>node.textContent.trim()),
          escaped:()=>({closed:!document.querySelector('.ws-menu'),restored:document.activeElement===document.querySelector('.composer-ws')})
        };
      `, resolveDir: repo, loader: "jsx", sourcefile: "input-focus-fixture.jsx" },
      bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent",
      loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" },
      // A CSS-only baseline can prove this regression fails on an earlier revision
      // without replacing files in the working tree or launching the application.
      plugins: process.env.AGENC_INPUT_FOCUS_CSS_REF ? [{ name: "input-focus-css-baseline", setup(builder) {
        builder.onLoad({ filter: /\.css$/ }, ({ path }) => ({
          contents: execFileSync("git", ["show", `${process.env.AGENC_INPUT_FOCUS_CSS_REF}:${relative(repo, path)}`], { cwd: repo, encoding: "utf8" }),
          loader: "css", resolveDir: resolve(path, ".."),
        }));
      } }] : [],
    });
    await writeFile(join(directory, "index.html"), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const {app,BrowserWindow,Menu}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');
      app.setPath('userData',process.env.INPUT_FOCUS_PROFILE);
      app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{
        Menu.setApplicationMenu(null);
        const win=new BrowserWindow({width:900,height:700,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}});
        const network=[],permissions=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((request,callback)=>{
          const remote=/^(https?|wss?):/i.test(request.url);if(remote)network.push(request.url);callback({cancel:remote});
        });
        win.webContents.session.setPermissionRequestHandler((_contents,permission,callback)=>{permissions.push(permission);callback(false)});
        win.webContents.session.setPermissionCheckHandler(()=>false);
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message)});
        const js=source=>win.webContents.executeJavaScript('(()=>{'+source+'})()',true);
        const settle=()=>new Promise(resolve=>setTimeout(resolve,35));
        const key=async(keyCode,modifiers=[])=>{
          win.webContents.sendInputEvent({type:'keyDown',keyCode,modifiers});
          if(keyCode==='Enter')win.webContents.sendInputEvent({type:'char',keyCode:'\r'});
          win.webContents.sendInputEvent({type:'keyUp',keyCode,modifiers});await settle();
        };
        try{
          await win.loadURL('about:blank');win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
          await win.loadFile(process.env.INPUT_FOCUS_HTML);
          const workspace=[],fields=[],buttons=[],names=await js('return window.fixture.names;');
          for(const theme of ['','theme-dark','theme-glass','theme-dark theme-glass']){
            await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';window.fixture.workspace();');
            await settle();await js('window.fixture.focusTrigger();');await key('Enter');
            const focused=await js('return window.fixture.snap(".ws-search input");');
            await win.webContents.insertText('core');await settle();
            const typed=await js('return window.fixture.snap(".ws-search input");');
            const filtered=await js('return window.fixture.filtered();');
            if(process.env.INPUT_FOCUS_CAPTURES)await fs.writeFile(path.join(process.env.INPUT_FOCUS_CAPTURES,(theme||'light').replaceAll(' ','-')+'-workspace.png'),(await win.webContents.capturePage()).toPNG());
            await key('Escape');const escaped=await js('return window.fixture.escaped();');
            workspace.push({theme,focused,typed,filtered,escaped});
            for(const name of names){
              await js('window.fixture.mount('+JSON.stringify(name)+');');await settle();
              const resting=await js('return window.fixture.snap();');
              await key('Tab');await win.webContents.insertText(name==='number'||name==='provider budget'?'123':'fixture');await settle();
              const focused=await js('return window.fixture.snap();');
              if(name==='free reply'&&process.env.INPUT_FOCUS_CAPTURES)await fs.writeFile(path.join(process.env.INPUT_FOCUS_CAPTURES,(theme||'light').replaceAll(' ','-')+'-free-reply.png'),(await win.webContents.capturePage()).toPNG());
              let row;
              if(name==='session search'){await key('Tab');row=await js('return window.fixture.row();');}
              fields.push({theme,name,resting,focused,row});
              if(name==='plain text'){
                await key('Tab',['shift']);buttons.push({theme,...await js('return window.fixture.button();')});
              }
            }
          }
          await new Promise(resolve=>process.stdout.write('INPUT_FOCUS_RESULT:'+JSON.stringify({workspace,fields,buttons,network,permissions,errors})+'\n',resolve));
          app.quit();
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electron, [join(directory, "main.cjs")], { cwd: directory, env: {
        PATH: process.env.PATH, DISPLAY: process.env.DISPLAY, XAUTHORITY: process.env.XAUTHORITY,
        TMPDIR: directory, ELECTRON_DISABLE_SECURITY_WARNINGS: "true",
        INPUT_FOCUS_PROFILE: join(directory, "profile"), INPUT_FOCUS_HTML: join(directory, "index.html"), INPUT_FOCUS_CAPTURES: captures,
      }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Input focus fixture timed out: " + stderr)); }, 45_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });
      child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(Error(`Input focus fixture exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(line => line.startsWith("INPUT_FOCUS_RESULT:"));
    if (!line) throw Error("Missing input focus fixture result");
    const result = JSON.parse(line.slice("INPUT_FOCUS_RESULT:".length)) as HarnessResult;
    if (captures) console.log("Input focus screenshots: " + captures);
    expect(result.network).toEqual([]);
    expect(result.permissions).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.workspace).toHaveLength(4);
    expect(result.fields).toHaveLength(112);
    expect(result.buttons).toHaveLength(4);
    for (const { theme, focused, typed, filtered, escaped } of result.workspace) {
      const context = `${theme || "light"}: workspace`;
      expect(focused, context).toMatchObject({ focused: true, visible: true, value: "" });
      expect(typed, context).toMatchObject({ focused: true, visible: true, value: "core" });
      expect(filtered, context).toEqual(["Core"]);
      expect(escaped, context).toEqual({ closed: true, restored: true });
      for (const state of [focused, typed]) {
        assertNeutral(state.field, context);
        assertNeutral(state.wrapper, context);
        expect(state.field.outline, context).toBe("0px");
        expect(state.field.shadow, context).toBe("none");
        expect(state.field.borders.every(border => parseFloat(border.width) === 0), context).toBe(true);
        expect(state.wrapper.outline, context).toBe("1px");
        expect(state.wrapper.outlineStyle, context).toBe("solid");
        expect(painted(state.wrapper.outlineColor), context).toBe(true);
        expect(state.wrapper.shadow, context).toBe("none");
      }
      expect(typed.wrapper.width, context).toBe(focused.wrapper.width);
      expect(typed.wrapper.height, context).toBe(focused.wrapper.height);
    }
    for (const { theme, name, resting, focused, row } of result.fields) {
      const context = `${theme || "light"}: ${name}`;
      expect(focused, context).toMatchObject({ focused: true, visible: true, value: name === "number" || name === "provider budget" ? "123" : "fixture" });
      assertNeutral(focused.field, context);
      if (name === "free reply") {
        expect(focused.field.outline, context).toBe("0px");
        expect(focused.field.shadow, context).toContain("inset");
        expect(focused.field.borders.every(border => parseFloat(border.width) === 0), context).toBe(true);
      }
      if (name === "plugin search" || name === "provider budget") assertNeutral(focused.wrapper, context);
      if (name === "session search") {
        // Its input shares the search dialog's surface: an inner outline is
        // intentionally suppressed, while native Tab reveals the result focus.
        expect(focused.field.outline, context).toBe("0px");
        expect(focused.field.shadow, context).toBe("none");
        expect(row?.focused, context).toBe(true);
        expect(row?.field.outline, context).toBe("2px");
        assertNeutral(row!.field, context);
      } else {
        expect(hasFocusCue(focused.field, resting.field) || hasFocusCue(focused.wrapper, resting.wrapper), `${context}: visible focus cue`).toBe(true);
      }
      expect(focused.field.width, context).toBeGreaterThan(0);
      expect(focused.field.height, context).toBeGreaterThan(0);
    }
    for (const button of result.buttons) {
      expect(button, button.theme).toMatchObject({ focused: true, visible: true });
      expect(button.field.outline, button.theme).toBe("2px");
      expect(button.field.outlineColor, button.theme).toEqual(button.accent);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 55_000);
