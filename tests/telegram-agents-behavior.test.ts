import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repo = resolve(import.meta.dirname, "..");
const electron = createRequire(import.meta.url)("electron") as string;

it("manages isolated Telegram personas with local account confirmation, safe tokens and themed keyboard behavior", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-telegram-agents-ui-"));
  const captures = process.env.AGENC_TELEGRAM_CAPTURES === "1" ? await mkdtemp(join(tmpdir(), "agenc-telegram-agents-captures-")) : "";
  try {
    await build({ stdin: { contents: String.raw`
      import React,{useState} from 'react';import{createRoot}from'react-dom/client';import{flushSync}from'react-dom';
      import{TelegramAgentsDialog}from'./src/renderer/src/components/connections/TelegramAgentsDialog.tsx';import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';
      const root=createRoot(document.getElementById('root'));const nativeTimeout=window.setTimeout.bind(window);window.setTimeout=(fn,delay,...args)=>nativeTimeout(fn,delay===2500?75:delay,...args);
      const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
      const agent=(agentId,name,state='stopped')=>({agentId,name,instructions:name+' instructions',workspacePath:'/Projects/'+agentId,provider:"deepseek",model:"deepseek-flash",username:'fixture_'+agentId,ownerUserId:state==='unlinked'?null:'12345',ownerUsername:state==='unlinked'?null:'fixture_owner',enabled:state==='running',state,sessionId:null,error:null,lastUpdateAt:null,pairing:null});
      let agents=[],calls=[],config={},generation=0,release=null,releaseList=null,listInflight=0,maxListInflight=0,closeCount=0,holdList=false;
      const update=value=>{agents=agents.map(a=>a.agentId===value.agentId?value:a);return structuredClone(value)};
      const call=async(name,input)=>{calls.push([name,input]);if(config.hold===name)await new Promise(resolve=>release=resolve);if(config.fail===name)throw Error(config.failMessage??'TELEGRAM_CREDENTIAL_STORAGE_UNAVAILABLE PRIVATE_TOKEN_SHOULD_NOT_RENDER');};
      window.agenc={openaiAuthMode:async()=>config.oauth?"chatgpt":"apiKey",providerStatus:async()=>[{provider:"deepseek",model:"deepseek-flash",usable:true}],browserSuspend:async()=>{},telegramCapabilities:async()=>{if(config.oldCore)throw Error('This Core version does not support Telegram agents');return{available:true,contractVersion:2,multiAgent:true,providerSelection:true,accountLinking:'local-confirmation'}},
        telegramAgentsList:async()=>{listInflight++;maxListInflight=Math.max(maxListInflight,listInflight);const snapshot=structuredClone(agents);try{if(config.failList)throw Error("Error invoking remote method 'telegram:agents:list': TELEGRAM_POLL_FAILED: PRIVATE_REFRESH_DETAIL");if(holdList){holdList=false;await new Promise(resolve=>releaseList=resolve)}return{agents:snapshot}}finally{listInflight--}},
        telegramAgentsCreate:async input=>{await call('create',input);const a={...agent('docs','Docs assistant','unlinked'),...input};delete a.token;agents.push(a);return structuredClone(a)},
        telegramAgentsUpdate:async input=>{await call('update',input);const a=agents.find(a=>a.agentId===input.agentId),next={...a,...input};delete next.token;if(input.token)Object.assign(next,{enabled:false,state:'unlinked',ownerUserId:null,ownerUsername:null,pairing:null});return update(next)},
        telegramAgentsStart:async input=>{await call('start',input);return update({...agents.find(a=>a.agentId===input.agentId),enabled:true,state:'running'})},
        telegramAgentsStop:async input=>{await call('stop',input);return update({...agents.find(a=>a.agentId===input.agentId),enabled:false,state:'stopped'})},
        telegramAgentsRemove:async input=>{await call('remove',input);agents=agents.filter(a=>a.agentId!==input.agentId);return{removed:true,agentId:input.agentId}},
        telegramAgentsPairBegin:async input=>{await call('begin',input);const pair={challengeId:'challenge_'+input.agentId,url:'https://t.me/fixture_'+input.agentId+'?start=harmless_fixture_link',qrDataUrl:png,expiresAt:new Date(Date.now()+180000).toISOString()};update({...agents.find(a=>a.agentId===input.agentId),enabled:false,state:'linking',ownerUserId:null,ownerUsername:null,pairing:{...pair,candidate:null}});return{agentId:input.agentId,...pair}},
        telegramAgentsPairConfirm:async input=>{await call('confirm',input);const a=agents.find(a=>a.agentId===input.agentId);return update({...a,enabled:false,state:'stopped',ownerUserId:a.pairing.candidate.userId,ownerUsername:a.pairing.candidate.username,pairing:null})},
        telegramAgentsPairCancel:async input=>{await call('cancel',input);return update({...agents.find(a=>a.agentId===input.agentId),enabled:false,state:'unlinked',ownerUserId:null,ownerUsername:null,pairing:null})},
        openExternal:async url=>call('external',url),clipboardWrite:async url=>call('copy',url),pickDirectory:async()=>{await call('folder');return '/Projects/Chosen'}};
      function Fixture(){const[open,setOpen]=useState(false);return <><button id="launch" onClick={()=>setOpen(true)}>Manage agents</button><button id="outside">Background</button>{open&&<TelegramAgentsDialog projectCwd="/Projects/Default" onClose={()=>{closeCount++;setOpen(false)}} onOpenSettings={()=>calls.push(['settings'])}/>}</>}
      const reset=(next={})=>{config=next;agents=[agent('code','Code assistant','running'),agent('research','Research assistant'),agent('release','Release assistant','unlinked')];if(next.empty)agents=[];if(next.error)agents[0].error='TELEGRAM_POLL_FAILED';if(next.expired)agents[0]={...agents[0],enabled:false,state:'awaiting_confirmation',pairing:{challengeId:'expired',url:'https://t.me/fixture_code?start=old',qrDataUrl:png,expiresAt:new Date(Date.now()-1000).toISOString(),candidate:{userId:'98765',username:'unexpected',displayName:'Unexpected account'}}};if(next.invalidUrl)agents[0]={...agents[0],enabled:false,state:'linking',pairing:{challengeId:'invalid',url:'https://untrusted.invalid/',qrDataUrl:png,expiresAt:new Date(Date.now()+180000).toISOString(),candidate:null}};calls=[];release=null;releaseList=null;closeCount=0;holdList=false;listInflight=0;maxListInflight=0;flushSync(()=>root.render(<Fixture key={++generation}/>))};
      const choose=(selector,text)=>{const n=[...document.querySelectorAll(selector)].find(n=>!text||n.textContent.trim()===text||n.getAttribute('aria-label')===text);if(!n)throw Error('Missing '+selector+' '+text);n.click()};
      const input=(selector,value)=>{const n=document.querySelector(selector);if(!n)throw Error('Missing input '+selector);Object.getOwnPropertyDescriptor(n.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(n,value);n.dispatchEvent(new Event('input',{bubbles:true}))};
      const snap=()=>{const d=document.querySelector('dialog'),r=d?.getBoundingClientRect();return{open:!!d?.open,modal:!!d?.matches(':modal'),text:d?.textContent,selected:document.querySelector('.telegram-agent-list [aria-pressed=true]')?.textContent,menu:!!document.querySelector('[role=menu]'),tokenType:document.querySelector('input[type=password]')?.type,tokenLength:document.querySelector('input[type=password]')?.value.length,fields:[...document.querySelectorAll('.telegram-fields input,.telegram-fields textarea')].map(n=>({value:n.value,disabled:n.disabled})),buttons:[...d?.querySelectorAll('button')??[]].map(n=>({text:n.textContent.trim(),label:n.getAttribute('aria-label'),disabled:n.disabled})),qr:document.querySelector('.telegram-pairing img')?.getAttribute('src'),error:document.querySelector('[role=alert]')?.textContent,calls:structuredClone(calls),agents:structuredClone(agents),maxListInflight,closeCount,focus:document.activeElement?.id,focusInside:!!d?.contains(document.activeElement),bounds:r?{width:r.width,height:r.height,left:r.left,right:r.right,top:r.top,bottom:r.bottom}:null,viewport:{width:innerWidth,height:innerHeight},backdropBlur:d?getComputedStyle(d,'::backdrop').backdropFilter:null,overflow:[...document.querySelectorAll('.telegram-agents-dialog,.telegram-manager-body,.telegram-agent-detail,.telegram-fields,.telegram-pairing')].filter(n=>{const b=n.getBoundingClientRect();return b.width&&(b.left<0||b.right>innerWidth+1||n.scrollWidth>n.clientWidth+1)}).map(n=>n.className),nativeSelects:document.querySelectorAll('select').length,storage:Object.keys(localStorage)}};
      const layout=()=>{const subtitle=document.querySelector('#telegram-agents-description');return{headerText:document.querySelector('.telegram-agents-header')?.textContent,headerSubtitleVisible:!!subtitle&&getComputedStyle(subtitle).display!=='none'&&subtitle.getBoundingClientRect().height>0,scrollRegions:[...document.querySelectorAll('.telegram-agents-dialog,.telegram-manager-body,.telegram-agent-detail')].map(n=>({className:n.className,scrollHeight:n.scrollHeight,clientHeight:n.clientHeight,overflowY:getComputedStyle(n).overflowY}))}};
      window.fixture={reset,choose,input,snap:()=>({...snap(),...layout()}),clearListFailure:()=>{config.failList=false},release:()=>{config.hold=null;release?.()},holdPoll:()=>{holdList=true},releasePoll:()=>releaseList?.(),candidate:()=>{const a=agents.find(a=>a.pairing);if(!a)throw Error('Missing pairing');a.state='awaiting_confirmation';a.pairing.candidate={userId:'87654',username:'confirmed_owner',displayName:'Confirmed owner'}}};reset();
    `, resolveDir: repo, loader: "jsx", sourcefile: "telegram-agents-fixture.jsx" }, bundle: true, platform: "browser", format: "iife", outfile: join(directory, "renderer.js"), logLevel: "silent", loader: { ".woff2": "dataurl", ".woff": "dataurl", ".ttf": "dataurl", ".svg": "dataurl", ".png": "dataurl" } });
    await writeFile(join(directory, "index.html"), '<!doctype html><html class="theme-dark platform-mac"><head><meta charset="utf-8"><link rel="stylesheet" href="renderer.css"></head><body><div id="root"></div><script src="renderer.js"></script></body></html>');
    await writeFile(join(directory, "main.cjs"), String.raw`
      const{app,BrowserWindow}=require('electron'),fs=require('node:fs/promises'),path=require('node:path');app.setPath('userData',process.env.TELEGRAM_UI_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:1000,height:900,show:false,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,offscreen:true,backgroundThrottling:false}}),network=[],errors=[];
        win.webContents.session.webRequest.onBeforeRequest((r,cb)=>{const remote=/^(https?|wss?):/i.test(r.url);if(remote)network.push(r.url);cb({cancel:remote})});win.webContents.on('console-message',(_e,level,message)=>{if(level>=3)errors.push(message)});
        const js=s=>win.webContents.executeJavaScript('(()=>{'+s+'})()',true),wait=(ms=120)=>new Promise(r=>setTimeout(r,ms)),snap=()=>js('return window.fixture.snap()');
        const click=async(selector,text)=>{await js('window.fixture.choose('+JSON.stringify(selector)+','+JSON.stringify(text)+');');await wait()},input=async(selector,value)=>{await js('window.fixture.input('+JSON.stringify(selector)+','+JSON.stringify(value)+');');await wait()},reset=async config=>{await js('window.fixture.reset('+JSON.stringify(config??{})+');document.querySelector("#launch").focus();');await click('#launch')};
        const key=async(code)=>{win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:code});win.webContents.sendInputEvent({type:'keyUp',keyCode:code});await wait()};
        try{
          // Hidden fixtures still need native focus/compositing and a known motion preference.
          await win.loadURL('about:blank');
          win.webContents.debugger.attach('1.3');
          await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled',{enabled:true});
          await win.webContents.debugger.sendCommand('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'no-preference'}]});
          await win.loadFile(process.env.TELEGRAM_UI_HTML);await wait();await reset();const initial=await snap();if(await js('return document.querySelector("dialog").textContent.includes("/* Once loaded")'))throw Error('Leaked code comment');if(!await js('return document.querySelectorAll(".telegram-provider .select").length === 2'))throw Error('Missing provider or model control');await click('.telegram-agent-list button','Research assistantTelegram');const research=await snap();
          await input('.telegram-instructions textarea','Private research role');await click('.telegram-agent-list button','Code assistantTelegram');const dirty=await snap();await click('button','Discard changes');await click('.telegram-agent-list button','Code assistantTelegram');await click('button','Stop agent');const stopped=await snap();
          await click('button','Manage');const menu=await snap();await key('Escape');const menuEscaped=await snap();await click('button','Manage');await js('document.querySelector(".telegram-agent-detail h3").dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));');await wait();const menuOutside=await snap();
          await reset({empty:true,hold:'create'});await click('button','+ New agent');await input('.telegram-fields input','Docs assistant');await click('[aria-label="Agent provider"]');await click('[role=option]','DeepSeek');await input('[aria-label="Model ID"]','deepseek-flash');await input('.telegram-instructions textarea','Explain the project documentation');await input('input[type=password]','123456789:fixture_token_for_isolated_tests_only');const filled=await snap();await click('button','Continue');await js('document.querySelector(".telegram-setup").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}));');const held=await snap();await js('window.fixture.release();');await wait(220);const linking=await snap();await click('button','Copy link');await click('button','Open Telegram');const linkActions=await snap();await js('window.fixture.candidate();');await wait(220);const candidate=await snap();await click('button','Confirm account');const confirmed=await snap();await click('button','Start agent');const started=await snap();
          await click('button','Manage');await click('[role=menuitem]','Replace token');await input('input[type=password]','987654321:replacement_fixture_only');const replacementDraft=await snap();await click('button','Cancel');const replacementCancelled=await snap();await click('button','Manage');await click('[role=menuitem]','Replace token');await input('input[type=password]','987654321:replacement_fixture_only');await click('button','Replace token');const replaced=await snap();
          await click('button','Manage');await click('[role=menuitem]','Relink account');const relinkConfirm=await snap();await click('button','Create account link');const relinked=await snap();await click('button','Cancel link');const cancelledLink=await snap();
          await click('button','Manage');await click('[role=menuitem]','Remove agent');const removeConfirm=await snap();await click('button','Cancel');const removeCancelled=await snap();await click('button','Manage');await click('[role=menuitem]','Remove agent');await click('.telegram-confirm button','Remove agent');const removed=await snap();
          await reset({expired:true});const expired=await snap();await click('button','Create new link');const refreshed=await snap();await reset({invalidUrl:true});const invalidUrl=await snap();
          await reset({empty:true,fail:'create'});await click('button','+ New agent');await input('.telegram-fields input','Error fixture');await click('[aria-label="Agent provider"]');await click('[role=option]','DeepSeek');await input('[aria-label="Model ID"]','deepseek-flash');await input('input[type=password]','123456789:fixture_token_for_isolated_tests_only');await click('button','Continue');const failed=await snap();await reset({oldCore:true});const oldCore=await snap();
          // With no agents the form stands in for the empty screen, so Cancel
          // has nothing to go back to and leaves the dialog instead.
          await reset({empty:true});const emptyOpen=await snap();await click('button','Cancel');const emptyCancelled=await snap();
          await reset({empty:true,fail:'create',failMessage:"Error invoking remote method 'telegram:agents:create': Error: TELEGRAM_TOKEN_INVALID: PRIVATE_TOKEN_SHOULD_NOT_RENDER"});await click('button','+ New agent');await input('.telegram-fields input','IPC error fixture');await click('[aria-label="Agent provider"]');await click('[role=option]','DeepSeek');await input('[aria-label="Model ID"]','deepseek-flash');await input('input[type=password]','123456789:fixture_token_for_isolated_tests_only');await click('button','Continue');await wait(180);const ipcTokenError=await snap();
          await reset({failList:true});const refreshFailure=await snap();await js('window.fixture.clearListFailure();');await click('button','Retry');const retryRecovered=await snap();await reset({failList:true});await js('window.fixture.clearListFailure();');await wait(180);const pollRecovered=await snap();
          await reset();await click('.telegram-agent-list button','Research assistantTelegram');await js('window.fixture.holdPoll();');await wait(180);await click('button','Start agent');await js('window.fixture.releasePoll();');await wait();const stale=await snap();
          await win.webContents.debugger.sendCommand('DOM.enable');await win.webContents.debugger.sendCommand('CSS.enable');const appearances=[];
          for(const [width,height] of[[1000,900],[360,900],[360,600]])for(const theme of['theme-light','theme-dark','theme-glass','theme-glass theme-dark']){win.setContentSize(width,height);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset({error:true});const doc=await win.webContents.debugger.sendCommand('DOM.getDocument'),n=await win.webContents.debugger.sendCommand('DOM.querySelector',{nodeId:doc.root.nodeId,selector:'.telegram-close'});await win.webContents.debugger.sendCommand('CSS.forcePseudoState',{nodeId:n.nodeId,forcedPseudoClasses:['focus-visible']});const style=await js('const e=document.querySelector(".telegram-close"),s=getComputedStyle(e),r=document.querySelector("[role=alert]");return{focus:s.outlineColor,width:s.outlineWidth,shadow:s.boxShadow,error:r?getComputedStyle(r).color:null}');appearances.push({theme,width,height,style,...await snap()});if(process.env.TELEGRAM_UI_CAPTURES)await fs.writeFile(path.join(process.env.TELEGRAM_UI_CAPTURES,theme.replaceAll(' ','-')+'-'+width+(height===900?'':'x'+height)+'.png'),(await win.webContents.capturePage()).toPNG());}
          const desktopLayouts=[];
          for(const [width,height] of[[1000,900],[1440,900],[1920,1080]])for(const theme of['theme-light','theme-dark','theme-glass','theme-glass theme-dark']){
            win.setContentSize(width,height);await js('document.documentElement.className='+JSON.stringify(theme+' platform-mac')+';');await reset();
            for(const stage of['running','stopped','setup']){
              if(stage==='stopped')await click('.telegram-agent-list button','Research assistantTelegram');
              if(stage==='setup')await click('button','+ New agent');
              desktopLayouts.push({theme,width,height,stage,...await snap()});
              if(process.env.TELEGRAM_UI_CAPTURES)await fs.writeFile(path.join(process.env.TELEGRAM_UI_CAPTURES,theme.replaceAll(' ','-')+'-'+width+'x'+height+'-'+stage+'.png'),(await win.webContents.capturePage()).toPNG());
            }
          }
          win.setContentSize(1000,900);await reset();const tabFocus=[];for(let n=0;n<14;n++){await key('Tab');tabFocus.push((await snap()).focusInside)}await js('document.querySelector("#outside").focus();');const background=await snap();await key('Escape');const escaped=await snap();await click('#launch');win.webContents.focus();for(const type of['mouseMove','mouseDown','mouseUp'])win.webContents.sendInputEvent({type,button:'left',clickCount:1,x:3,y:3});await wait();const outside=await snap();
          await reset();await click('button','+ New agent');await input('input[type=password]','123456789:unsubmitted_fixture_token');await click('[aria-label="Close Telegram agents"]');await click('#launch');await click('button','+ New agent');const reopened=await snap();
          await reset({empty:true,oauth:true});await click('[aria-label="Agent provider"]');
          const nativeListed=await js('const text=document.querySelector("[role=listbox]").textContent;return text.includes("Venice AI")&&text.includes("abliteration.ai")');
          await click('[role=option]','OpenAI');await click('[aria-label="Agent model"]');
          const oauthModels=await js('return document.querySelector("[role=listbox]").textContent');await key('Escape');
          await input('[aria-label="Model ID"]','gpt-5.2');const oauthInvalid=await snap();
          const result='TELEGRAM_AGENTS_RESULT:'+JSON.stringify({nativeListed,oauthModels,oauthInvalid,initial,emptyOpen,emptyCancelled,research,dirty,stopped,menu,menuEscaped,menuOutside,filled,held,linking,linkActions,candidate,confirmed,started,replacementDraft,replacementCancelled,replaced,relinkConfirm,relinked,cancelledLink,removeConfirm,removeCancelled,removed,expired,refreshed,invalidUrl,failed,oldCore,ipcTokenError,refreshFailure,retryRecovered,pollRecovered,stale,appearances,desktopLayouts,tabFocus,background,escaped,outside,reopened,network,errors})+'\n';
          // Large layout matrices can backpressure stdout; quit only after the complete result drains.
          await new Promise((resolve,reject)=>process.stdout.write(result,error=>error?reject(error):resolve()));
        }catch(error){process.stderr.write(String(error.stack||error)+'\n'+JSON.stringify(errors));app.exit(1);return}finally{if(!win.isDestroyed())win.destroy()}app.quit();});
    `);
    const output = await new Promise<string>((resolveOutput, reject) => {
      const profile = join(directory, "profile");
      const child = spawn(electron, ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, join(directory, "main.cjs")], { cwd: repo, env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true", TELEGRAM_UI_PROFILE: profile, TELEGRAM_UI_HTML: join(directory, "index.html"), TELEGRAM_UI_CAPTURES: captures }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = ""; const timer = setTimeout(() => { child.kill("SIGKILL"); reject(Error("Telegram UI timed out: " + stderr)); }, 45000);
      child.stdout.on("data", data => { stdout += String(data); }); child.stderr.on("data", data => { stderr += String(data); });
      child.on("error", error => { clearTimeout(timer); reject(error); }); child.on("close", code => { clearTimeout(timer); code === 0 ? resolveOutput(stdout) : reject(Error(`Telegram UI exited ${code}: ${stderr}`)); });
    });
    const line = output.split("\n").find(row => row.startsWith("TELEGRAM_AGENTS_RESULT:"));
    if (!line) throw Error("Missing Telegram UI output: " + output);
    const r = JSON.parse(line.slice("TELEGRAM_AGENTS_RESULT:".length));
    // Venice and abliteration.ai are native providers, offered like every other one.
    expect(r.nativeListed).toBe(true);
    expect(r.oauthModels).toContain("GPT-5.5");
    expect(r.oauthModels).not.toContain("GPT-5.2");
    expect(r.oauthInvalid.error).toContain("requires an OpenAI API key");
    expect(r.oauthInvalid.buttons.find((button: { text: string }) => button.text === "Continue").disabled).toBe(true);
    const calls = (state: typeof r, name: string): unknown[][] => state.calls.filter((call: unknown[]) => call[0] === name);
    const button = (state: typeof r, name: string) => state.buttons.find((value: { text: string; label: string | null }) => value.text === name || value.label === name);
    expect(r.initial).toMatchObject({ open: true, modal: true, selected: "Code assistantTelegram", calls: [] }); expect(r.initial.fields.every((field: { disabled: boolean }) => field.disabled)).toBe(true);
    expect(r.research.fields.at(-1).value).toBe("Research assistant instructions"); expect(r.dirty.selected).toBe("Research assistantTelegram"); expect(r.dirty.error).toContain("Save or discard");
    expect(calls(r.stopped, "stop")).toEqual([["stop", { agentId: "code" }]]); expect(r.stopped.agents.find((a: { agentId: string }) => a.agentId === "research").enabled).toBe(false);
    expect(r.menu.menu).toBe(true); expect(r.menuEscaped).toMatchObject({ open: true, menu: false }); expect(r.menuOutside.menu).toBe(false);
    expect(calls(r.held, "create")[0]?.[1]).toMatchObject({ provider: "deepseek", model: "deepseek-flash" });
    expect(r.initial.text).not.toContain("/* Once loaded");
    expect(r.filled.tokenType).toBe("password"); expect(r.filled.text).not.toContain("fixture_token_for_isolated_tests_only"); expect(r.held.tokenLength).toBe(0); expect(calls(r.held, "create")).toHaveLength(1);
    expect(r.linking.qr).toMatch(/^data:image\/png;base64,/); expect(calls(r.linking, "start")).toHaveLength(0); expect(r.linking.text).toContain("Step 2 of 2");
    expect(calls(r.linkActions, "copy")[0]?.[1]).toBe("https://t.me/fixture_docs?start=harmless_fixture_link"); expect(calls(r.linkActions, "external")[0]?.[1]).not.toContain("token");
    expect(r.candidate.text).toContain("Confirmed owner"); expect(calls(r.confirmed, "confirm")).toEqual([["confirm", { agentId: "docs", challengeId: "challenge_docs" }]]); expect(button(r.confirmed, "Start agent").disabled).toBe(false); expect(calls(r.confirmed, "start")).toHaveLength(0);
    // The screen the operator saw after cancelling had nothing on it, and no
    // path may reach it: with nothing to browse the form is the only view.
    expect(r.emptyOpen.text).not.toContain("No agents yet");
    expect(r.emptyOpen.buttons.some((b: { text: string }) => b.text === "Cancel")).toBe(true);
    expect(r.emptyCancelled).toMatchObject({ open: false, closeCount: 1 });
    expect(r.emptyCancelled.text ?? "").not.toContain("No agents yet");
    expect(calls(r.started, "start")).toEqual([["start", { agentId: "docs" }]]); expect(calls(r.replacementCancelled, "update")).toHaveLength(0); expect(r.replacementDraft.tokenLength).toBeGreaterThan(0); expect(r.replacementCancelled.tokenLength).toBeUndefined();
    expect(r.replaced.text).toContain("Not linked"); expect(r.replaced.agents.find((agent: { agentId: string }) => agent.agentId === "docs").ownerUserId).toBeNull(); expect(r.replaced.tokenLength).toBeUndefined(); expect(calls(r.relinkConfirm, "begin")).toHaveLength(1); expect(calls(r.relinked, "begin")).toHaveLength(2); expect(r.cancelledLink.text).toContain("Not linked"); expect(r.cancelledLink.agents.find((agent: { agentId: string }) => agent.agentId === "docs").ownerUserId).toBeNull();
    expect(calls(r.removeConfirm, "remove")).toHaveLength(0); expect(calls(r.removeCancelled, "remove")).toHaveLength(0); expect(calls(r.removed, "remove")).toEqual([["remove", { agentId: "docs" }]]);
    expect(r.expired.qr).toBeUndefined(); expect(button(r.expired, "Confirm account")).toBeUndefined(); expect(r.refreshed.qr).toBeDefined(); expect(r.invalidUrl.qr).toBeUndefined(); expect(button(r.invalidUrl, "Open Telegram").disabled).toBe(true);
    expect(r.failed.tokenLength).toBe(0); expect(r.failed.error).toContain("Secure credential storage"); expect(r.failed.text).not.toContain("PRIVATE_TOKEN_SHOULD_NOT_RENDER"); expect(button(r.oldCore, "+ New agent").disabled).toBe(true);
    expect(r.ipcTokenError.error).toContain("Telegram did not accept this token"); expect(r.ipcTokenError.error).toContain("BotFather"); expect(r.ipcTokenError.tokenLength).toBe(0); expect(r.ipcTokenError.text).not.toContain("PRIVATE_TOKEN_SHOULD_NOT_RENDER"); expect(r.ipcTokenError.text).not.toContain("Error invoking remote method");
    expect(r.refreshFailure.error).toContain("temporarily unreachable"); expect(r.refreshFailure.text).not.toContain("PRIVATE_REFRESH_DETAIL"); expect(button(r.refreshFailure, "+ New agent").disabled).toBe(true);
    for (const recovered of [r.retryRecovered, r.pollRecovered]) { expect(recovered.error).toBeUndefined(); expect(button(recovered, "+ New agent").disabled).toBe(false); expect(button(recovered, "Retry")).toBeUndefined(); }
    expect(r.stale.selected).toBe("Research assistantTelegram"); expect(r.stale.maxListInflight).toBe(1);
    for (const state of r.appearances) { expect(state.overflow, JSON.stringify(state.overflow)).toEqual([]); expect(state.nativeSelects).toBe(0); expect(state.text).not.toMatch(/\bbots?\b/iu); expect(state.bounds.width).toBeLessThanOrEqual(1000); for (const color of [state.style.focus, state.style.error]) { const rgb = color.match(/[\d.]+/g).slice(0, 3).map(Number); expect(Math.max(...rgb) - Math.min(...rgb), JSON.stringify(state.style)).toBeLessThan(35); } expect(state.style.width).not.toBe("0px"); expect(state.style.shadow).toBe("none"); }
    for (const state of r.appearances) {
      const context = `${state.theme} ${state.width}x${state.height}`;
      expect(Math.abs(state.bounds.left + state.bounds.width / 2 - state.viewport.width / 2), context).toBeLessThanOrEqual(2);
      expect(Math.abs(state.bounds.top + state.bounds.height / 2 - state.viewport.height / 2), context).toBeLessThanOrEqual(2);
      expect(state.bounds.left, context).toBeGreaterThanOrEqual(0); expect(state.bounds.top, context).toBeGreaterThanOrEqual(0);
      expect(state.bounds.right, context).toBeLessThanOrEqual(state.viewport.width); expect(state.bounds.bottom, context).toBeLessThanOrEqual(state.viewport.height);
      expect(state.bounds.height, context).toBeLessThanOrEqual(state.viewport.height - 24);
      expect(state.backdropBlur, context).toMatch(/blur\(([\d.]+)px\)/u);
      expect(Number(state.backdropBlur.match(/blur\(([\d.]+)px\)/u)?.[1]), context).toBeGreaterThan(0);
    }
    expect(r.desktopLayouts).toHaveLength(36);
    for (const state of r.desktopLayouts) {
      const context = `${state.theme} ${state.width}x${state.height} ${state.stage}`;
      expect(state.calls, context).toEqual([]);
      expect(state.headerText, context).not.toContain("Your agents, ready in Telegram."); expect(state.headerSubtitleVisible, context).toBe(false);
      expect(state.scrollRegions, context).toHaveLength(3);
      for (const region of state.scrollRegions) {
        expect(region.clientHeight, `${context} ${region.className}`).toBeGreaterThan(0);
        expect(region.scrollHeight, `${context} ${region.className}`).toBeLessThanOrEqual(region.clientHeight + 1);
      }
      expect(state.bounds.width, context).toBeLessThanOrEqual(Math.min(1000, state.width - 48));
      if (state.width >= 1048) expect(state.bounds.width, context).toBeCloseTo(1000, 0);
      expect(state.bounds.height, context).toBeLessThanOrEqual(Math.min(800, state.height - 48));
      expect(Math.abs(state.bounds.left + state.bounds.width / 2 - state.width / 2), context).toBeLessThanOrEqual(2);
      expect(Math.abs(state.bounds.top + state.bounds.height / 2 - state.height / 2), context).toBeLessThanOrEqual(2);
      expect(state.overflow, context).toEqual([]);
      if (state.stage === "setup") expect(state.tokenType, context).toBe("password");
      else { expect(button(state, "Open Telegram"), context).toBeDefined(); expect(button(state, state.stage === "running" ? "Stop agent" : "Start agent"), context).toBeDefined(); }
    }
    expect(r.tabFocus.every(Boolean)).toBe(true); expect(r.background.focusInside).toBe(true); expect(r.escaped).toMatchObject({ open: false, focus: "launch" }); expect(r.outside.open).toBe(false); expect(r.reopened.tokenLength).toBe(0); expect(r.reopened.storage).toEqual([]); expect(r.network).toEqual([]); expect(r.errors).toEqual([]);
    if (captures) console.log("Telegram agent captures: " + captures);
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 55000);
