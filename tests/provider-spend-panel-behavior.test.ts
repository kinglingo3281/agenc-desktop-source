import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, it } from "vitest";

const repoRoot = resolve(import.meta.dirname, "..");
const electronPath = createRequire(import.meta.url)("electron") as string;

it("hides unsupported balance options while preserving supported checks, local spend, and monthly warnings in native Electron", async () => {
  const directory = await mkdtemp(join(tmpdir(), "agenc-provider-spend-ui-"));
  const rendererPath = join(directory, "renderer.js"), htmlPath = join(directory, "index.html"), mainPath = join(directory, "main.cjs");
  try {
    await build({ stdin: {
      contents: String.raw`
        import React,{StrictMode} from 'react';import {createRoot} from 'react-dom/client';import {flushSync} from 'react-dom';
        import {ProviderSpendPanel} from './src/renderer/src/components/ProviderSpendPanel.tsx';
        import {initialProviderBalance} from './src/shared/providerBalance.ts';
        import {recordTurnUsage} from './src/renderer/src/usageLocal.ts';
        const requests=[],changes=[],links=[];window.requests=requests;
        window.agenc={providerBalance:provider=>new Promise((resolve,reject)=>requests.push({provider,resolve,reject})),openExternal:async url=>{links.push(url)}};
        const root=createRoot(document.getElementById('root'));
        let props={providerId:'kimi',credentialRevision:'1',warningUsd:undefined};
        const render=()=>flushSync(()=>root.render(React.createElement(StrictMode,null,React.createElement(ProviderSpendPanel,{...props,onWarningChange:value=>{changes.push(value);props={...props,warningUsd:value??undefined};render()}}))));
        window.change=patch=>{props={...props,...patch};render()};render();
        window.resolveBalance=(index,patch)=>requests[index].resolve({...initialProviderBalance(requests[index].provider),...patch});
        window.rejectBalance=index=>requests[index].reject(new Error('SECRET-RAW-CREDENTIAL sk-test-private'));
        window.record=(cost,known,model,id)=>recordTurnUsage({inputTokens:10,outputTokens:2,totalTokens:12,costUsd:cost,costKnown:known},props.providerId,model,id);
        window.point=selector=>{const el=document.querySelector(selector);if(!el)throw new Error('Missing '+selector);const r=el.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}};
        window.buttonSelector=label=>{const buttons=[...document.querySelectorAll('button')];const button=buttons.find(node=>node.textContent===label);if(!button)throw new Error('Missing button '+label);button.dataset.target='yes';return '[data-target="yes"]'};
        const describedBy=element=>(element?.getAttribute('aria-describedby')??'').split(/\s+/).filter(Boolean).map(id=>document.getElementById(id)?.textContent??'').join(' ');
        const rgba=value=>{const numbers=value.match(/[\d.]+/g)?.map(Number)??[0,0,0,0];return[...numbers.slice(0,3).map(n=>value.startsWith('color(srgb')?n*255:n),numbers[3]??1]};
        const blend=(top,bottom)=>top.slice(0,3).map((n,i)=>n*top[3]+bottom[i]*(1-top[3]));
        const luminance=rgb=>rgb.map(n=>{n/=255;return n<=.04045?n/12.92:((n+.055)/1.055)**2.4}).reduce((sum,n,i)=>sum+n*[.2126,.7152,.0722][i],0);
        const typography=()=>[...document.querySelectorAll('.provider-spend-panel h4,.provider-spend-panel strong')].map(el=>{const style=getComputedStyle(el),ancestors=[];let current=el,opacity=1;while(current){ancestors.unshift(current);opacity*=Number(getComputedStyle(current).opacity);current=current.parentElement}const background=ancestors.reduce((base,node)=>blend(rgba(getComputedStyle(node).backgroundColor),base),[255,255,255]),a=luminance(blend(rgba(style.color),background)),b=luminance(background);return{tag:el.tagName,text:el.textContent,color:style.color,weight:Number(style.fontWeight),opacity,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)}});
        window.snapshot=()=>{const local=document.querySelector('.provider-local-spend'),form=local.querySelector('form'),amount=local.querySelector('header strong'),input=local.querySelector('input');
          const localStyle=getComputedStyle(local),localRect=local.getBoundingClientRect(),formRect=form.getBoundingClientRect();
          const control=local.querySelector('.provider-warning-controls'),field=control.querySelector('.provider-warning-field'),controlStyle=getComputedStyle(control),fieldStyle=getComputedStyle(field);
          const borders=style=>['borderTopWidth','borderRightWidth','borderBottomWidth','borderLeftWidth'].map(name=>parseFloat(style[name]));
          const rowItems=[local.querySelector('label'),input,...form.querySelectorAll('button')].map(el=>el.getBoundingClientRect());
          const centers=rowItems.map(rect=>rect.top+rect.height/2),walker=document.createTreeWalker(local,NodeFilter.SHOW_TEXT);let node,visibleLocalText='';
          while(node=walker.nextNode()){if(!node.parentElement.closest('.provider-spend-sr-only'))visibleLocalText+=node.textContent+' '}
          return {text:document.body.textContent,requestCount:requests.length,providers:requests.map(request=>request.provider),changes:[...changes],links:[...links],typography:typography(),dark:document.documentElement.classList.contains('theme-dark'),
          amount:document.querySelector('.provider-local-spend header strong')?.textContent??null,
          balanceVisible:!!document.querySelector('.provider-balance-block'),
          buttons:[...document.querySelectorAll('button')].map(el=>el.textContent),
          localNote:describedBy(amount),warningNote:describedBy(input),visibleLocalText,
          localHeader:local.querySelector('header')?.textContent??null,
          inputLabel:input.getAttribute('aria-label'),offLabel:[...form.querySelectorAll('button')].find(el=>el.textContent==='Off')?.getAttribute('aria-label'),
          inputOutline:getComputedStyle(input).outlineStyle,inputShadow:getComputedStyle(input).boxShadow,
          warningControl:{height:control.getBoundingClientRect().height,borders:borders(controlStyle),innerBorders:borders(fieldStyle),innerBackground:fieldStyle.backgroundColor,
            inputBorders:borders(getComputedStyle(input)),buttons:[...control.querySelectorAll('button')].map(button=>{const style=getComputedStyle(button);return {
              text:button.textContent,height:button.getBoundingClientRect().height,borders:borders(style),focusVisible:button.matches(':focus-visible'),
              outlineStyle:style.outlineStyle,outlineExtent:parseFloat(style.outlineWidth)+parseFloat(style.outlineOffset)}})},
          localHeight:localRect.height,
          localContentHeight:localRect.height-parseFloat(localStyle.paddingTop)-parseFloat(localStyle.paddingBottom)-parseFloat(localStyle.borderTopWidth)-parseFloat(localStyle.borderBottomWidth),
          warningRowHeight:formRect.height,warningControlsAligned:Math.max(...centers)-Math.min(...centers)<2,
          warningControlsInBounds:rowItems.every(rect=>rect.left>=localRect.left-.5&&rect.right<=localRect.right+.5),
          hiddenHelp:[...local.querySelectorAll('.provider-spend-sr-only')].map(el=>({id:el.id,text:el.textContent,position:getComputedStyle(el).position,width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height})),
          balances:[...document.querySelectorAll('.provider-balance-amounts strong')].map(el=>el.textContent),
          notes:[...document.querySelectorAll('.provider-spend-panel p:not(.provider-spend-sr-only)')].map(el=>({text:el.textContent,title:el.title,description:el.getAttribute('aria-label'),
            oneLine:el.getBoundingClientRect().height<=Math.ceil(parseFloat(getComputedStyle(el).lineHeight))+1,
            whiteSpace:getComputedStyle(el).whiteSpace,ellipsis:getComputedStyle(el).textOverflow})),
          nowrapControls:[...document.querySelectorAll('.provider-spend-panel button,.provider-spend-panel label')].every(el=>getComputedStyle(el).whiteSpace==='nowrap'),
          checked:document.querySelector('time')?.getAttribute('datetime'),warning:!!document.querySelector('.provider-spend-warning'),
          inputInvalid:document.querySelector('input')?.getAttribute('aria-invalid'),
          refreshDisabled:[...document.querySelectorAll('button')].find(button=>button.textContent==='Checking…')?.disabled??false,
          overflow:document.documentElement.scrollWidth>innerWidth,titleSize:document.querySelector('h4')?getComputedStyle(document.querySelector('h4')).fontSize:null,
          focused:document.activeElement?.tagName}};
      `,
      resolveDir: repoRoot, sourcefile: "provider-spend-harness.jsx", loader: "jsx",
    }, bundle: true, format: "iife", platform: "browser", outfile: rendererPath, logLevel: "silent" });
    await writeFile(htmlPath, `<!doctype html><html class="theme-dark"><head><meta charset="utf-8"><link rel="stylesheet" href="${pathToFileURL(join(directory, "renderer.css")).href}"><link rel="stylesheet" href="${pathToFileURL(join(repoRoot, "src/renderer/styles.css")).href}"><style>body{overflow:auto;background:var(--ui-surface-0)}#root{width:min(540px,100%);padding:24px;box-sizing:border-box;margin:auto}</style></head><body><div id="root"></div><script src="${pathToFileURL(rendererPath).href}"></script></body></html>`);
    await writeFile(mainPath, String.raw`
      const {app,BrowserWindow}=require('electron');app.setPath('userData',process.env.SPEND_PROFILE);app.commandLine.appendSwitch('disable-gpu');
      app.whenReady().then(async()=>{const win=new BrowserWindow({width:680,height:800,show:false,webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true}});
        const external=[];win.webContents.session.webRequest.onBeforeRequest((details,callback)=>{const remote=/^https?:/.test(details.url);if(remote)external.push(details.url);callback({cancel:remote})});
        win.webContents.on('console-message',(_event,level,message)=>{if(level>=2)process.stderr.write('Renderer: '+message+'\n')});
        const js=code=>win.webContents.executeJavaScript('(()=>{try{'+code+'}catch(error){throw new Error('+JSON.stringify(code.slice(0,100))+ '+": "+error.message)}})()',true),pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const snap=()=>js('return window.snapshot()');
        const click=async label=>{await js('document.querySelectorAll("[data-target]").forEach(el=>el.removeAttribute("data-target"))');const selector=await js('return window.buttonSelector('+JSON.stringify(label)+')');const point=await js('return window.point('+JSON.stringify(selector)+')');win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});await pause(100)};
        const change=async patch=>{await js('window.change('+JSON.stringify(patch)+')');await pause(80)};
        const resolveBalance=async(index,patch)=>{await js('window.resolveBalance('+index+','+JSON.stringify(patch)+')');await pause(100)};
        const type=async value=>{await js('document.querySelector("input").focus();document.querySelector("input").select()');win.webContents.insertText(value);await pause(60)};
        const capture=async name=>{if(!process.env.PROVIDER_SPEND_CAPTURES)return;const image=await win.webContents.capturePage();await require('node:fs/promises').writeFile(require('node:path').join(process.env.PROVIDER_SPEND_CAPTURES,name+'.png'),image.toPNG())};
        const typographyAppearances=[];
        const checkTypographyThemes=async fixture=>{for(const[name,theme]of[['dark','theme-dark'],['light',''],['dark-glass','theme-dark theme-glass'],['light-glass','theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));await pause(100);typographyAppearances.push({fixture,theme:name,width:680,...await snap()});await capture('provider-spend-'+fixture+'-'+name)}await js('document.documentElement.className="theme-dark"');await pause(100)};
        try{
          await win.loadFile(process.env.SPEND_HTML);await pause(200);const initial=await snap();
          const unsupported=[];for(const providerId of ['cerebras','grok','openai','anthropic','gemini','meta','qwen','qwen-token-plan','zai','zai-coding-plan','groq','mistral','github','minimax','nvidia-nim','ollama','lmstudio','openai-compatible','unknown-provider']){await change({providerId});unsupported.push({providerId,...await snap()})}
          await change({providerId:'cerebras'});await js('window.record(99,false,"unpriced-model","unknown-only")');await pause(100);const unknownCost=await snap();await capture('provider-spend-unknown-cost');
          const emptyAppearances=[];for(const [name,theme]of[['dark','theme-dark'],['light',''],['dark-glass','theme-dark theme-glass'],['light-glass','theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));for(const width of [680,320]){win.setSize(width,700);await pause(120);emptyAppearances.push({theme:name,width,...await snap()});await capture('provider-spend-empty-'+name+'-'+width)}};
          win.setSize(680,800);await js('document.documentElement.className="theme-dark";window.record(0,true,"free-model","recorded-zero")');await pause(100);const recordedZero=await snap();await capture('provider-spend-recorded-zero');
          await checkTypographyThemes('zero');
          await change({providerId:'kimi'});await click('Open billing');const billing=await snap();await click('Refresh balance');const pending=await snap();
          await js('document.querySelector(".provider-balance-block button").click();document.querySelector(".provider-balance-block button").click()');await pause(40);const singleFlight=await snap();
          await resolveBalance(0,{status:'available',checkedAt:1788652800000,balances:[{currency:'USD',available:12.34}],message:'SECRET-RAW-CREDENTIAL'});const available=await snap();await capture('provider-spend-balance');
          await checkTypographyThemes('balance');
          await click('Refresh balance');await change({credentialRevision:'2'});
          await resolveBalance(1,{status:'available',checkedAt:1788652800000,balances:[{currency:'USD',available:999}]});const staleKey=await snap();
          await click('Refresh balance');await change({providerId:'meta'});await js('window.rejectBalance(2)');await pause(100);const staleProvider=await snap();
          await change({providerId:'kimi'});await click('Refresh balance');await js('window.rejectBalance(3)');await pause(100);const rejected=await snap();
          await click('Refresh balance');await resolveBalance(4,{status:'error',errorCode:'authentication',message:'SECRET-RAW-CREDENTIAL sk-test-private',checkedAt:1788652800000});const safeError=await snap();await capture('provider-spend-error');
          await change({providerId:'deepseek'});await click('Refresh balance');await resolveBalance(5,{status:'available',checkedAt:1788652800000,balances:[{currency:'USD',available:4},{currency:'CNY',available:27.5}]});const currencies=await snap();
          await change({providerId:'openrouter'});await click('Refresh balance');await resolveBalance(6,{status:'unavailable',checkedAt:1788652800000,balances:[]});const uncapped=await snap();
          await change({providerId:'meta'});await js('window.record(3,true,"spark-1.3","one")');await pause(100);const local=await snap();
          await js('window.record(99,false,"spark-1.2","two");window.record(2,true,"spark-1.2","three")');await pause(100);const partial=await snap();await capture('provider-spend-compact-normal');
          await type('0');await click('Save');const invalid=await snap();
          await type('4.50');win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Return'});win.webContents.sendInputEvent({type:'char',keyCode:'\r'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Return'});await pause(150);const saved=await snap();
          const appearances=[];for(const [name,theme]of[['dark','theme-dark'],['light',''],['dark-glass','theme-dark theme-glass'],['light-glass','theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));for(const width of [680,320]){win.setSize(width,700);await pause(120);appearances.push({theme:name,width,...await snap()});await capture('provider-spend-'+name+'-'+width)}};
          const narrow=await snap();await capture('provider-spend-narrow');
          await change({warningUsd:10});const normalAppearances=[];
          for(const [name,theme]of[['dark','theme-dark'],['light',''],['dark-glass','theme-dark theme-glass'],['light-glass','theme-glass']]){await js('document.documentElement.className='+JSON.stringify(theme));for(const width of [680,320]){win.setSize(width,700);await pause(120);
            const point=await js('document.activeElement?.blur();return window.point(".provider-warning-controls button[type=submit]")');win.webContents.sendInputEvent({type:'mouseMove',...point});await pause(160);
            normalAppearances.push({theme:name,width,interaction:'hover',...await snap()});await capture('provider-spend-control-'+name+'-'+width);
            await js('document.querySelector(".provider-warning-controls input").focus()');win.webContents.focus();win.webContents.sendInputEvent({type:'keyDown',keyCode:'Tab'});win.webContents.sendInputEvent({type:'keyUp',keyCode:'Tab'});await pause(80);
            normalAppearances.push({theme:name,width,interaction:'keyboard',...await snap()});await capture('provider-spend-control-focus-'+name+'-'+width);
          }};
          await click('Off');const off=await snap();await capture('provider-spend-compact-off-narrow');
          process.stdout.write('RESULT:'+JSON.stringify({initial,unsupported,unknownCost,recordedZero,emptyAppearances,typographyAppearances,billing,pending,singleFlight,available,staleKey,staleProvider,rejected,safeError,currencies,uncapped,local,partial,invalid,saved,appearances,normalAppearances,narrow,off,external}));app.quit();
        }catch(error){process.stderr.write(String(error.stack||error));app.exit(1)}
      });
    `);
    const output = await new Promise<string>((resolveRun, reject) => {
      const child = spawn(electronPath, [mainPath], { cwd: repoRoot, env: { ...process.env, ELECTRON_RUN_AS_NODE: "",
        SPEND_PROFILE: join(directory, "profile"), SPEND_HTML: htmlPath }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`Provider spend harness timed out\n${stderr}`)); }, 30_000);
      child.stdout.on("data", chunk => { stdout += String(chunk); });child.stderr.on("data", chunk => { stderr += String(chunk); });
      child.on("error", error => { clearTimeout(timer); reject(error); });
      child.on("close", code => { clearTimeout(timer); code === 0 ? resolveRun(stdout) : reject(new Error(`Provider spend harness exited ${code}\n${stderr}`)); });
    });
    const marker = output.indexOf("RESULT:");if (marker < 0) throw new Error(`Missing result\n${output}`);
    const result = JSON.parse(output.slice(marker + 7));
    expect(result.initial).toMatchObject({ requestCount: 0, amount: null, localHeader: null, balances: [], warning: false, changes: [], balanceVisible: true });
    expect(result.initial.buttons).toEqual(expect.arrayContaining(["Refresh balance", "Open billing"]));
    expect(result.unsupported).toHaveLength(19);
    for (const state of result.unsupported) {
      expect(state, state.providerId).toMatchObject({ requestCount: 0, balanceVisible: false, balances: [], links: [], amount: null, localHeader: null });
      expect(state.buttons, state.providerId).toEqual(["Save"]);
      expect(state.text, state.providerId).not.toContain("Local spend");
      expect(state.text, state.providerId).not.toContain("Not available");
      expect(state.text, state.providerId).toContain("Monthly warning");
      expect(state.text, state.providerId).not.toMatch(/Provider balance|API-key allowance|Open billing|Refresh balance|Unavailable · check billing|No balance for local models/);
    }
    expect(result.unknownCost).toMatchObject({ requestCount: 0, amount: null, localHeader: null, localContentHeight: 28 });
    expect(result.unknownCost.visibleLocalText).not.toMatch(/Local spend|Not available|USD 0.00|USD 99.00/);
    expect(result.recordedZero).toMatchObject({ requestCount: 0, amount: "USD 0.00", warning: false });
    expect(result.recordedZero.localHeader).toContain("Local spend");expect(result.recordedZero.localHeader).toContain("Partial");
    expect(result.billing.links).toEqual(["https://platform.kimi.ai/"]);
    expect(result.pending).toMatchObject({ requestCount: 1, refreshDisabled: true });expect(result.singleFlight.requestCount).toBe(1);
    expect(result.available).toMatchObject({ balances: ["USD 12.34"], checked: "2026-09-06T00:00:00.000Z" });
    expect(result.staleKey).toMatchObject({ requestCount: 2, balances: [] });expect(result.staleKey.text).not.toContain("999");
    expect(result.staleProvider).toMatchObject({ requestCount: 3, balances: [], balanceVisible: false });
    expect(result.staleProvider.buttons).toEqual(["Save"]);
    for (const state of [result.available,result.staleProvider,result.rejected,result.safeError]) expect(JSON.stringify(state)).not.toContain("SECRET-RAW-CREDENTIAL");
    expect(result.rejected.text).toContain("Balance service unreachable");expect(result.safeError.text).toContain("not accepted");
    expect(result.currencies.balances).toEqual(["USD 4.00","CNY 27.50"]);expect(result.currencies.balanceVisible).toBe(true);
    expect(result.uncapped.balances).toEqual([]);expect(result.uncapped.text).toContain("API-key allowance");expect(result.uncapped.text).toContain("No key spending limit");
    expect(result.uncapped.notes[0].description).toContain("account credit balance is not exposed");
    expect(result.local).toMatchObject({ requestCount: 7, amount: "USD 3.00", balanceVisible: false });
    expect(result.local.localHeader).toContain("Estimate");
    expect(result.partial).toMatchObject({ requestCount: 7, amount: "USD 5.00" });expect(result.partial.localHeader).toContain("Partial");
    expect(result.partial.localNote).toContain("Includes API key and OAuth");expect(result.partial.localNote).toContain("Not an invoice or account balance");
    expect(result.partial.localNote).toContain("Partial subtotal");
    expect(result.invalid).toMatchObject({ inputInvalid: "true", changes: [], warning: false });
    expect(result.saved).toMatchObject({ changes: [4.5], warning: true, requestCount: 7, offLabel: "Turn off monthly warning" });
    expect(result.saved.visibleLocalText).toContain("Warning reached");
    expect(result.saved.warningNote).toMatch(/reached/i);expect(result.saved.warningNote).toMatch(/continue|never block/i);
    expect(result.typographyAppearances).toHaveLength(8);
    for(const state of [...result.typographyAppearances,...result.appearances,...result.normalAppearances]){
      expect(state.typography.map((sample:{tag:string})=>sample.tag)).toEqual(expect.arrayContaining(["H4","STRONG"]));
      for(const sample of state.typography){
        const context=`${state.fixture??"partial"}, ${state.theme}, ${sample.text}`;
        expect(sample.weight,context).toBe(state.dark?550:500);expect(sample.opacity,context).toBe(1);
        expect(sample.contrast,context).toBeGreaterThanOrEqual(4.5);
        if(!state.dark)expect(sample.color,context).toBe("rgb(63, 63, 70)");
      }
    }
    for (const state of [result.initial,...result.unsupported,result.unknownCost,result.recordedZero,...result.emptyAppearances,...result.typographyAppearances,result.available,result.safeError,result.uncapped,result.local,result.partial,result.invalid,result.saved,...result.appearances,...result.normalAppearances,result.narrow,result.off]) {
      const hasLocalAmount = state.amount !== null;
      expect(state).toMatchObject({ overflow: false,titleSize:state.balanceVisible || hasLocalAmount ? "12px" : null,nowrapControls:true });
      expect(state.notes).toHaveLength(Number(state.balanceVisible) + Number(state.inputInvalid === "true"));
      expect(state.visibleLocalText).not.toMatch(/This device|Advisory only|Includes API key|Not an invoice|Optional/);
      expect(state.text).not.toContain("Not available");
      if (hasLocalAmount) expect(state.localNote).toContain("Not an invoice or account balance");
      else {
        expect(state.localNote).toBe("");expect(state.localHeader).toBeNull();expect(state.visibleLocalText).not.toContain("Local spend");
      }
      expect(state.warningNote).toContain(state.inputInvalid === "true" ? "Enter a positive USD amount" : "Warnings never block tasks");
      expect(state.inputLabel).toBe("Monthly warning in USD");
      expect(state.inputOutline).toBe("none");expect(state.inputShadow).toBe("none");
      expect(state.warningControl).toMatchObject({height:28,borders:[1,1,1,1],innerBorders:[0,0,0,0],innerBackground:"rgba(0, 0, 0, 0)",inputBorders:[0,0,0,0]});
      for (const button of state.warningControl.buttons) {
        expect(button.height).toBe(24);expect(button.borders).toEqual([0,0,0,0]);
        if(button.focusVisible&&button.outlineStyle!=="none")expect(button.outlineExtent).toBeLessThanOrEqual(0);
      }
      expect(state.hiddenHelp).toHaveLength(hasLocalAmount ? 2 : 1);
      for (const help of state.hiddenHelp) {
        expect(help.position).toBe("absolute");expect(help.width).toBeLessThanOrEqual(1);expect(help.height).toBeLessThanOrEqual(1);
      }
      if (state.inputInvalid !== "true") {
        expect(state.localContentHeight, `${state.theme ?? "default"} ${state.width ?? "wide"}`).toBeLessThanOrEqual(hasLocalAmount ? 64 : 28);
        if (!state.balanceVisible) expect(state.localHeight).toBeLessThanOrEqual(hasLocalAmount ? 64 : 28);
        expect(state.warningRowHeight).toBeLessThanOrEqual(30);
        expect(state.warningControlsAligned).toBe(true);expect(state.warningControlsInBounds).toBe(true);
      }
      for (const note of state.notes) {
        expect(note).toMatchObject({ oneLine:true,whiteSpace:"nowrap",ellipsis:"ellipsis" });
        expect(note.text.length).toBeLessThanOrEqual(42);
        expect(note.title.length).toBeGreaterThan(0);
      }
    }
    expect(result.normalAppearances).toHaveLength(16);
    for (const state of result.normalAppearances) {
      expect(state).toMatchObject({amount:"USD 5.00",warning:false,offLabel:"Turn off monthly warning"});
      expect(state.warningNote).toContain("Warn at USD 10");
      if(state.interaction==="keyboard")expect(state.warningControl.buttons.find((button: {text:string})=>button.text==="Save").focusVisible).toBe(true);
      else expect(state.warningControl.buttons.every((button: {focusVisible:boolean})=>!button.focusVisible)).toBe(true);
    }
    expect(result.off).toMatchObject({ changes: [4.5,null],warning: false,requestCount: 7 });
    expect(result.external).toEqual([]);
    if (process.env.PROVIDER_SPEND_CAPTURES) console.log(JSON.stringify({ captures: process.env.PROVIDER_SPEND_CAPTURES,
      layouts: [...result.emptyAppearances,...result.appearances,...result.normalAppearances].map((state: {theme: string; width: number; localHeight: number; warningRowHeight: number}) =>
        ({ theme:state.theme, width:state.width, localHeight:state.localHeight, warningRowHeight:state.warningRowHeight })) }));
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 35_000);
