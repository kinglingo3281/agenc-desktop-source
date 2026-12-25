import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
const repo = resolve(import.meta.dirname, '..');
const electron = createRequire(import.meta.url)('electron') as string;
// One composer serves every chat, and it held one text: a draft typed in one chat showed in the next one,
// the next Goal was sent with it in front, and a Goal that started after the person had moved to another
// chat emptied the box of the chat on screen. Each chat keeps its own draft, and a Goal's clear reaches
// only the chat that started it.
it.each([['chat', true], ['classic', false]] as const)('empties the Goal chat box once the run starts and never carries a draft to another chat, in the %s look', async (_look, timeline) => {
  const temporary = await mkdtemp(join(tmpdir(), 'goal-draft-'));
  const dir = `${temporary}.noindex`;
  await rename(temporary, dir);
  await mkdir(join(dir, 'home.noindex'));
  await mkdir(join(dir, 'agenc.noindex'));
  try {
    await build({stdin:{contents:String.raw`
      import React from 'react';import{createRoot}from'react-dom/client';
      import{App}from'./src/renderer/src/App.tsx';import{installDevMock}from'./src/renderer/src/devMock.ts';
      import'./src/renderer/styles.css';import'./src/renderer/modal-layout.css';import'@xterm/xterm/css/xterm.css';
      localStorage.setItem('agenc-desktop:last-cwd','/mock/repo');
      localStorage.setItem('agenc-desktop:last-provider','deepseek');localStorage.setItem('agenc-desktop:default-model','deepseek-v4-pro');
      installDevMock();window.agenc.platform='linux';window.agenc.timeline=${timeline};
      window.agenc.providerStatus=async()=>[{provider:'deepseek',usable:true,status:'usable'}];
      const starts=[];const prompts=[];const saved=[];window.fixture={starts,prompts,saved,terminal:false,hold:false,release:null,openChat:null};
      // A run that has already ended is forgotten again at once, so every one that was kept is written down.
      const keep=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==='agenc-desktop:goal-run')saved.push(value);return keep.call(this,key,value);};
      const create=window.agenc.createSession;window.agenc.createSession=async(...args)=>{
        if(window.fixture.openChat===null)await new Promise(release=>{window.fixture.openChat=release;});
        return create(...args);
      };
      const prompt=window.agenc.prompt;window.agenc.prompt=async(...args)=>{prompts.push(args);return prompt(...args);};
      const goalStatus=window.agenc.goalStatus;window.agenc.goalStatus=async(...args)=>{
        const status=await goalStatus(...args);return window.fixture.terminal?{...status,status:'failed',terminal:true,stopReason:'verification_failed'}:status;
      };
      window.agenc.goalStart=async request=>{
        starts.push(request.goal);const runId='mock-run-'+starts.length;
        if(window.fixture.hold)await new Promise(release=>{window.fixture.release=release;});
        return {runId};
      };
      createRoot(document.getElementById('root')).render(<App/>);
    `,resolveDir:repo,loader:'tsx'},bundle:true,format:'iife',platform:'browser',outfile:join(dir,'renderer.js'),logLevel:'silent',loader:{'.woff2':'dataurl','.ttf':'dataurl','.svg':'dataurl','.png':'dataurl'}});
    await writeFile(join(dir,'index.html'),'<!doctype html><link rel="stylesheet" href="renderer.css"><div id="root"></div><script src="renderer.js"></script>');
    await writeFile(join(dir,'main.cjs'),String.raw`
      const{app,BrowserWindow}=require('electron'),path=require('node:path');
      app.setPath('userData',path.join(__dirname,'profile.noindex'));app.commandLine.appendSwitch('user-data-dir',path.join(__dirname,'profile.noindex'));app.commandLine.appendSwitch('use-mock-keychain');app.commandLine.appendSwitch('disable-gpu');
      const result={};
      app.whenReady().then(async()=>{let win;try{
        win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{offscreen:true,backgroundThrottling:false,sandbox:true}});
        const js=s=>win.webContents.executeJavaScript('(async()=>{'+s+'})()',true);
        const sleep=ms=>new Promise(r=>setTimeout(r,ms));
        const until=async s=>{for(let i=0;i<200;i++){if(await js('return !!('+s+')'))return;await sleep(30);}throw Error('Missing '+s+' '+await js('return document.body.innerText.slice(-600)'));};
        const settle=async(s,ms)=>{const end=Date.now()+ms;while(Date.now()<end){if(await js('return !!('+s+')'))return;await sleep(30);}};
        const box='document.querySelector("textarea[aria-label=Message]").value';
        const chip='[...document.querySelectorAll(".composer button")].some(b=>b.getAttribute("aria-label")==="Goal, remove")';
        const active='document.querySelector(".session-item.active")?.getAttribute("data-session-id")';
        const type=async text=>{await js('document.querySelector("textarea[aria-label=Message]").focus()');win.webContents.focus();await win.webContents.insertText(text);};
        const enter=()=>{win.webContents.sendInputEvent({type:'keyDown',keyCode:'Enter'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Enter'});};
        const armGoal=async()=>{
          await js('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Add").click()');
          await until('[...document.querySelectorAll("button,[role=menuitem],[role=menuitemcheckbox]")].some(b=>(b.textContent||"").trim().startsWith("Goal"))');
          await js('[...document.querySelectorAll("button,[role=menuitem],[role=menuitemcheckbox]")].find(b=>(b.textContent||"").trim().startsWith("Goal")).click()');
          await until(chip);
        };
        const open=async id=>{
          const row=JSON.stringify('.session-item[data-session-id="'+id+'"] .session-item-main');
          await js('document.querySelector('+row+').click()');
          await until(active+'==='+JSON.stringify(id));
          await sleep(150);
        };
        await win.loadFile(path.join(__dirname,'index.html'),{search:'outsideAgents=1'});
        await until('document.querySelector("textarea[aria-label=Message]")');
        // An ordinary chat first, so there is another chat to look at.
        await type('Plain chat about the parser');enter();
        // What is typed while Core still makes the chat is there once it is open.
        await until('window.fixture.openChat!==null&&'+box+'===""');
        await type('And the lexer');
        await js('window.fixture.openChat()');
        await until('window.fixture.prompts.length===1');
        await until(active);
        result.typedWhileOpening=await js('return '+box);
        enter();await until(box+'===""');
        const plain=await js('return '+active);
        await js('[...document.querySelectorAll("button")].find(b=>(b.getAttribute("aria-label")||b.textContent.trim())==="New session").click()');
        await until('!document.querySelector(".session-item.active")');
        // A Goal from home opens its own chat; once the run starts its box is empty.
        await armGoal();
        await type('Add mul(a, b) to src/math.js');enter();
        await until('window.fixture.starts.length===1');
        await until('!('+chip+')');
        await until(active+'&&'+active+'!=='+JSON.stringify(plain));
        const goal=await js('return '+active);
        await settle(box+'===""',1500);
        result.goalChat=await js('return '+box);
        await open(plain);
        result.plainChat=await js('return '+box);
        // A draft stays with its own chat.
        await type('Notes for the parser chat');
        await open(goal);
        result.goalChatWhilePlainHasDraft=await js('return '+box);
        await open(plain);
        result.plainChatDraft=await js('return '+box);
        // A second Goal, sent from inside the Goal chat. The user moves to the
        // other chat before run.start answers: the clear must not land there.
        await open(goal);
        await until('document.querySelector(".goal-stage-line")');
        await js('window.fixture.terminal=true');
        await until('!document.querySelector(".goal-stage-line")');
        await armGoal();
        await js('window.fixture.hold=true');
        await type('Add div(a, b) to src/math.js');enter();
        await until('window.fixture.starts.length===2&&window.fixture.release!==null');
        result.goalChatWhileStarting=await js('return '+box);
        await open(plain);
        await js('window.fixture.release()');
        await until('window.fixture.saved.some(run=>run.includes("mock-run-2"))');
        await sleep(400);
        result.plainChatAfterSecondStart=await js('return '+box);
        await open(goal);
        await settle(box+'===""',1500);
        result.goalChatAfterSecondStart=await js('return '+box);
        result.starts=await js('return window.fixture.starts');
        // Settings takes the composer's place; the draft is there when it comes back.
        const press=async(where,label)=>{const found='[...document.querySelectorAll('+JSON.stringify(where)+')].find(b=>b.textContent.trim().startsWith('+JSON.stringify(label)+'))';await until(found);await js(found+'.click()');};
        await open(plain);
        await js('document.querySelector(".profile-trigger").click()');
        await press('.profile-menu-item','Settings');
        await press('.settings-nav button','Back to app');
        await until('document.querySelector("textarea[aria-label=Message]")');
        result.plainChatAfterSettings=await js('return '+box);
        // Another agent takes the chat over under a new id, and what was typed goes along (the chat look moves the chat).
        if(${timeline}){
          await js('document.querySelector('+JSON.stringify('.mep-pill[aria-label*="Model"]')+').click()');
          await press('.mep-menu .mep-row-main','Agent');
          await press('.agent-sub-item','Claude Code');
          await until(active+'&&'+active+'!=='+JSON.stringify(plain));
          await settle(box+'!==""',1500);
          result.chatMovedToAnotherAgent=await js('return '+box);
        }
      }catch(e){result.error=String(e.message||e).slice(0,400);}finally{console.log('RESULT:'+JSON.stringify(result));win?.destroy();app.exit(0)}});
    `);
    const output=await new Promise<string>((done,fail)=>{
      const child=spawn(electron,['--no-sandbox',join(dir,'main.cjs')],{env:{PATH:process.env.PATH,DISPLAY:process.env.DISPLAY,XAUTHORITY:process.env.XAUTHORITY,XDG_RUNTIME_DIR:process.env.XDG_RUNTIME_DIR,DBUS_SESSION_BUS_ADDRESS:process.env.DBUS_SESSION_BUS_ADDRESS,HOME:join(dir,'home.noindex'),AGENC_HOME:join(dir,'agenc.noindex'),ELECTRON_RUN_AS_NODE:''},stdio:['ignore','pipe','pipe']});
      let text='';const timer=setTimeout(()=>child.kill('SIGKILL'),45000);
      child.stdout.on('data',x=>text+=x);child.stderr.on('data',x=>text+=x);
      child.on('error',fail);child.on('close',code=>{clearTimeout(timer);code===0?done(text):fail(Error(text));});
    });
    const result=JSON.parse(output.split('\n').find(s=>s.startsWith('RESULT:'))!.slice(7));
    expect(result).toEqual({
      typedWhileOpening: 'And the lexer',
      goalChat: '',
      plainChat: '',
      goalChatWhilePlainHasDraft: '',
      plainChatDraft: 'Notes for the parser chat',
      goalChatWhileStarting: 'Add div(a, b) to src/math.js',
      plainChatAfterSecondStart: 'Notes for the parser chat',
      goalChatAfterSecondStart: '',
      starts: ['Add mul(a, b) to src/math.js', 'Add div(a, b) to src/math.js'],
      plainChatAfterSettings: 'Notes for the parser chat',
      ...(timeline ? { chatMovedToAnotherAgent: 'Notes for the parser chat' } : {}),
    });
  } finally { await rm(dir,{recursive:true,force:true}); }
},60000);
