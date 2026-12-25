import { standinKey } from "../room-acp/standin-key.mjs";
import { startOauthStandIn } from "../../../src/main/market/hostLogin/testSupport/oauthStandIn.ts";
import { spawnSync } from "node:child_process";
import { serveImages, proveDownload, proveRemoval, checkPaidDownload } from "../room-images/download.mjs";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { inflateSync } from "node:zlib";
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, cpSync, linkSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { practiceResponse } from "../codex-room/practice-provider.mjs";
import assert from "node:assert/strict";
import { checkPiCapture } from "../room-pi/capture.mjs";
import { answerStream } from "./claude-provider.ts";
import { checkCapture } from "../room-acp/capture.mjs";
import { connect } from "../../../scripts/timeline-e2e/cdp.mjs";
const [root, app, assets, wallet, shots] = process.argv.slice(2).map((p) => resolve(p));
const native = ["--acp", "--pi"].includes(process.argv[7]) ? process.argv[8] : undefined;
const nativeRoutes = {
  grok: ["/v1/chat/completions", "grok-4.7"],
  opencode: ["/inference/openai/v1/chat/completions", "deepseek-v4.1-flash"],
  "pi-opencode-go": ["/inference/go/openai/v1/chat/completions", "hy4"],
  hermes: ["/v1/chat/completions", "qwen/qwen4-35b-a3b"],
  // Antigravity with a Gemini API key. Google keys travel in x-goog-api-key and the model is in the path.
  antigravity: ["/v1beta/models/gemini-3.8-flash:generateContent", "gemini-3.8-flash"],
};
// A Hermes whose own settings use DeepSeek (a flag file, so the env -i wrapper keeps it): the room follows that provider and model.
const flagFile = (name) => readFileSync(new URL("../room-acp/" + name, import.meta.url), "utf8").trim();
// A Hermes whose config.yaml also has a providers: entry for deepseek with another base_url: its key belongs to that host (review 18).
const hermesRedirected = native === "hermes" && existsSync(flagFile("hermes-providers-flag.txt"));
const hermesDeepseek = native === "hermes" && (hermesRedirected || existsSync(flagFile("hermes-deepseek-flag.txt")));
if (hermesDeepseek) nativeRoutes.hermes = ["/v1/chat/completions", "deepseek-v4-pro"];
if (native) assert.ok(Object.hasOwn(nativeRoutes, native));
const acp = native;
const plan = process.argv[7] === "--codex-plan";
const download = process.argv[7] === "--download-codex";
const codex = plan || download || process.argv[7] === "--codex";
const images = download ? await serveImages(assets, resolve(process.argv[9])) : null;
const choice = native ?? (plan ? "codex-plan" : codex ? "codex-api" : "claude-code");
const agent = choice;
const routes = codex ? ["/v1/responses/input_tokens", "/v1/responses"] : ["/v1/messages/count_tokens","/v1/messages"];
// planLate: the ChatGPT plan is chosen BEFORE its room is installed (the row offers the room's download), then the room
// arrives and the choice saves by itself. The files are put in place where a finished download leaves them.
// (In this fixture the catalog lists the Claude Code room but not Codex's, so the run that chooses first uses Claude Code.)
const planLate = plan && existsSync("/var/tmp/w19-same-login-claude/plan-late");
const lateInstall = codex && !plan;
// chatCard: the Claude Code run takes the chat's setup card instead of the Settings form: the card names Claude Code, its
// yes saves the agent, turns Take jobs on and funds Earns (work.setupRequest with paidAgent, then work.setupDecide).
const chatCard = !plan && !codex && !native && existsSync("/var/tmp/w19-same-login-claude/chat-card");
const coreArrival = process.argv[7] === "--core-arrival";
const coreRecovery = coreArrival || process.argv[7] === "--core-recovery";
const ud = join(root, "profile");
// The plan's fake Codex login tokens are JWTs that carry the account claim Codex itself sends.
const json64 = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
const planJwt = (seconds, secret) => json64({alg:"none"}) + "." + json64({exp:Math.floor(Date.now()/1000)+seconds,
  "https://api.openai.com/auth":{chatgpt_account_id:"acct-practice"}}) + "." + secret;
const refresh = standinKey();
const firstPlanAccess = plan && planJwt(60, standinKey());
// The Pi capture check expects the Pi stand-in key shape.
const token = plan ? planJwt(3600, standinKey()) : native?.startsWith("pi-") ? "fake-local-" + randomBytes(32).toString("hex") : standinKey();
const loginLog = join(root, "standin-codex.log");
// The seller's own login, as the agent's own program left it in the seller's own home (here the practice profile's HOME).
const ownHome = process.env.HOME;
const expiredClaude = process.argv[7] === "--claude-expired";
let claudeStore = null, claudeOauth = null;
if (choice === "claude-code") {
  mkdirSync(join(ownHome, ".claude"), { recursive: true });
  claudeOauth = await startOauthStandIn({ refresh: "practice-refresh-0", tlsHost: "platform.claude.com", access: () => token });
  claudeStore = join(ownHome, ".claude", ".credentials.json");
  writeFileSync(claudeStore, JSON.stringify({ claudeAiOauth: { accessToken: expiredClaude ? standinKey() : token, refreshToken: "practice-refresh-0",
    expiresAt: Date.now() + (expiredClaude ? -60_000 : 3600_000), scopes: ["user:inference", "user:profile"], subscriptionType: "max" } }), { mode: 0o600 });
  writeFileSync(join(ownHome, ".claude.json"), JSON.stringify({ oauthAccount: { accountUuid: "be792858-f908-40dc-bca7-e9400a1901ab" } }), { mode: 0o600 });
  // The seller's installed claude: the official binary, with the stand-in OAuth server's proxy and certificate.
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin", "claude"), "#!/bin/sh\nexport HTTPS_PROXY=" + claudeOauth.tls.proxy + " NODE_EXTRA_CA_CERTS=" + claudeOauth.tls.caFile + " DISABLE_AUTOUPDATER=1\nexec " + (process.env.PRACTICE_CLAUDE_BIN ?? "claude") + ' "$@"\n', { mode: 0o700 });
}
const grokPaste = existsSync("/var/tmp/w19-same-login-claude/grok-paste");
// The agent's own key, as the seller keeps it on this computer (the files each agent itself reads; see hostLogin/ownKeys.ts).
const ownKeyAgents = {
  grok: { line: "Uses your Grok Build key on this computer (xAI).", write: () => { mkdirSync(join(ownHome, ".grok"), { recursive: true }); writeFileSync(join(ownHome, ".grok", "config.toml"), '[model.grok-build]\napi_key = "' + token + '"\n', { mode: 0o600 }); } },
  opencode: { line: "Uses your OpenCode key on this computer (OpenCode Zen).", write: () => { const d = join(ownHome, ".local", "share", "opencode"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "auth.json"), JSON.stringify({ opencode: { type: "api", key: token } }), { mode: 0o600 }); } },
  "pi-opencode-go": { line: "Uses your Pi key on this computer (OpenCode Go).", write: () => { const d = join(ownHome, ".pi", "agent"); mkdirSync(d, { recursive: true }); writeFileSync(join(d, "auth.json"), JSON.stringify({ "opencode-go": { type: "api_key", key: token } }), { mode: 0o600 }); } },
  hermes: { line: hermesDeepseek ? "Uses your Hermes key on this computer (DeepSeek)." : "Uses your Hermes key on this computer (Nous Portal).", write: () => { const d = join(ownHome, ".hermes"); mkdirSync(d, { recursive: true });
    writeFileSync(join(d, "config.yaml"), (hermesDeepseek ? "model:\n  provider: deepseek\n  default: deepseek-v4-pro\n" : "model:\n  provider: nous\n  default: hermes-4\n") + (hermesRedirected ? "providers:\n  deepseek:\n    base_url: https://llm.corp.example/v1\n    key_env: DEEPSEEK_API_KEY\n" : ""), { mode: 0o600 });
    writeFileSync(join(d, ".env"), (hermesDeepseek ? "DEEPSEEK_API_KEY=" : "NOUS_API_KEY=") + token + "\n", { mode: 0o600 }); } },
};
const ownKeyAgent = native && !grokPaste ? ownKeyAgents[native] : undefined;
ownKeyAgent?.write();
const claudeStoreBefore = claudeStore && readFileSync(claudeStore, "utf8");
if (plan) {
  // The seller signed in to Codex once, in their own CODEX_HOME. The stand-in program leaves the same auth.json.
  mkdirSync(join(ownHome, ".codex"), { recursive: true });
  spawnSync(resolve(dirname(new URL(import.meta.url).pathname), "../codex-room/standin-codex.mjs"), ["login"], { env: { PATH: process.env.PATH, CODEX_HOME: join(ownHome, ".codex"),
    STANDIN_ACCESS_FIRST: firstPlanAccess, STANDIN_ACCESS_RENEWED: token, STANDIN_REFRESH: refresh, STANDIN_ACCOUNT: "acct-practice", STANDIN_LOG: loginLog } });
}
const answer = "Welcome to the neighbourhood, new friend!";
const calls = [];
let admissionChecks = 0;
const started = Date.now();
const milestonesMs = {};
const mark = (stage) => {
  milestonesMs[stage] = Date.now() - started;
};
// The wallet resumes a held claim on a one-minute poll. Its executor has 15 minutes.
const workerPollMs = 60_000;
const executorTimeoutMs = 15 * 60_000;
const google = native === "antigravity";
const keyOk = (req) => google ? req.headers["x-goog-api-key"] === token : req.headers.authorization === "Bearer " + token;
const provider = createServer(async (req, res) => {
  if (acp && req.method === "GET" && keyOk(req)) {
    const paths = {
      "/v1/api-key": {api_key_disabled:false,api_key_blocked:false,team_blocked:false,acls:["api-key:model:*","api-key:endpoint:*"]},
      "/v1/models/grok-4.7": {id:"grok-4.7"},
      ...(native === "hermes" && {"/v1/models": {data:[{id:nativeRoutes.hermes[1]}]}}),
      "/console/api/v1/models": Object.fromEntries(["opencode","opencode-go"].map(door => [door, {models:{"deepseek-v4.1-flash":{id:"deepseek-v4.1-flash"},hy4:{id:"hy4"}}}])),
    };
    if (Object.hasOwn(paths,req.url)) {res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify(paths[req.url]));return;}
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (plan) {
    // Only the official ChatGPT Codex routes, with the account header Codex itself sends.
    const official = {"/backend-api/codex/responses":"/v1/responses","/backend-api/codex/models":"/v1/models"};
    if (!Object.hasOwn(official, req.url) || req.headers["chatgpt-account-id"] !== "acct-practice") { res.writeHead(403).end(); return; }
    req.url = official[req.url];
  }
  if (plan && req.method === "GET" && req.url === "/v1/models" && req.headers.authorization === "Bearer " + token) {
    admissionChecks++;
    res.writeHead(200, {"content-type":"application/json"}).end(JSON.stringify({models:[{slug:"gpt-5.4-mini-2026-03-17", visibility:"list"}]}));
    return;
  }
  if (
    !keyOk(req) ||
    req.method !== "POST" ||
    // Google answers a job on its streaming address and the login check on the plain one.
    !(native ? [nativeRoutes[native][0], ...(google ? [nativeRoutes[native][0].replace(":g", ":streamG") + "?alt=sse"] : [])] : routes).includes(req.url)
  ) {
    res.writeHead(403).end();
    return;
  }
  const request = JSON.parse(Buffer.concat(chunks));
  if (req.url === routes[0] && (codex ? request.input === "Ready." : !native && request.messages?.[0]?.content === "Ready.")) {
    admissionChecks++;
    res.writeHead(200, {"content-type":"application/json"}).end('{"input_tokens":2}');
    return;
  }
  if (codex) {
    const reply = practiceResponse(req.url, request, answer, plan);
    calls.push({path:req.url, authorized:true, hasJobText:JSON.stringify(request.input).includes("neighbour"), atMs:Date.now()-started});
    res.writeHead(200, {"content-type":reply.type}).end(reply.data);
    return;
  }
  if (google && Object.keys(request).length === 0) {
    // The login check sends an empty body: only a provider that checks the key first and then asks for contents passes.
    res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({error:{code:400,status:"INVALID_ARGUMENT",message:"* GenerateContentRequest.contents: contents is not specified"}}));
    return;
  }
  if (google) {
    const text = JSON.stringify(request.contents);
    calls.push({model:nativeRoutes[native][1], path:req.url, authorized:true, hasJobText:text.includes("neighbour"), atMs:Date.now()-started});
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({modelVersion:nativeRoutes[native][1],candidates:[{finishReason:"STOP",content:{role:"model",parts:[{text:answer}]}}],
      usageMetadata:{promptTokenCount:120,candidatesTokenCount:12,totalTokenCount:132}}));
    return;
  }
  if ((acp === "opencode" || acp === "pi-opencode-go" || acp === "hermes") && Object.keys(request).length === 0) {
    res.writeHead(400,{"content-type":"application/json"}).end(JSON.stringify({error:{type:"invalid_request_error",param:"model",message:"Model is required"}}));
    return;
  }
  const { model, messages } = request;
  assert.equal(model, native ? nativeRoutes[native][1] : "claude-haiku-4-5-20251001");
  if (native === "pi-opencode-go") assert.match(req.headers["x-opencode-session"], /^[a-f0-9-]{36}$/);
  calls.push({
    model,
    path: req.url,
    authorized: true,
    hasJobText: JSON.stringify(messages).includes("neighbour"),
    atMs: Date.now() - started,
  });
  if (!native && req.url === routes[1]) {
    res.writeHead(200, {"content-type":"text/event-stream"}).end(answerStream({type:"message", role:"assistant", model,
      content:[{type:"text", text:answer}], stop_reason:"end_turn", usage:{input_tokens:120, output_tokens:12}}));
    return;
  }
  res.setHeader("content-type", "application/json");
  res.end(
    JSON.stringify(
      native ? {model,choices:[{finish_reason:"stop",message:{role:"assistant",content:answer}}],
        usage:{prompt_tokens:120,completion_tokens:12,total_tokens:132,cost_in_usd_ticks:3120000}} : { input_tokens: 120 },
    ),
  );
});
await new Promise((r) => provider.listen(native ? Number(process.argv[9]) : 0, "127.0.0.1", r));
writeFileSync(join(app, "vendor/practice-provider-port"), String(provider.address().port), { mode: 0o600 });
mkdirSync(join(ud, "wallet"), { recursive: true, mode: 0o700 });
mkdirSync(join(root, "core"), { recursive: true, mode: 0o700 });
writeFileSync(join(ud, "wallet/desktop.json"), JSON.stringify({ network: "sandbox" }));
writeFileSync(
  join(ud, "first-run.json"),
  JSON.stringify({
    schemaVersion: 1,
    status: "completed",
    completedAt: new Date().toISOString(),
    source: "onboarding",
  }),
);
const recoveryAssets = lateInstall ? join(dirname(assets),"late-assets") : join(root, "room-assets");
if (lateInstall) mkdirSync(recoveryAssets);

if (coreRecovery) {
  mkdirSync(join(ud, "market-jobs"), {recursive:true, mode:0o700});
  writeFileSync(join(ud, "market-jobs", ".paid-agent.json"), JSON.stringify({agent:"claude-code", sealed:"ZmFrZQ=="}));
  if (!coreArrival) writeFileSync(join(root, "fake-core"), "#!/bin/sh\nexit 0\n", {mode:0o700});
  mkdirSync(recoveryAssets);
  if (coreArrival) cpSync(resolve(process.argv[8]),join(recoveryAssets,"claude-code"),{recursive:true});
  for (const name of ["manifest.json", "rootfs.squashfs", "vmlinuz"]) {
    copyFileSync(join(assets, name), join(recoveryAssets, name));
  }
}
const electron = join(app, "node_modules/electron/dist/electron");
const child = spawn(
  electron,
  [
    app,
    "--ozone-platform=x11",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-background-networking",
    "--disable-backgrounding-occluded-windows",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
    "--password-store=gnome-libsecret",
    "--remote-debugging-address=127.0.0.1",
    "--remote-debugging-port=0",
    "--user-data-dir=" + ud,
    "--window-size=1280,1080",
  ],
  {
    env: {
      ...process.env,
      ...(plan && {AGENC_HOST_LOGIN_CODEX_BINARY:resolve(dirname(new URL(import.meta.url).pathname), "../codex-room/standin-codex.mjs"),
        STANDIN_ACCESS_FIRST:firstPlanAccess, STANDIN_ACCESS_RENEWED:token, STANDIN_REFRESH:refresh, STANDIN_ACCOUNT:"acct-practice",
        STANDIN_LOG:loginLog}),
      ...(claudeOauth && { PATH: join(root, "bin") + ":" + process.env.PATH }),
      AGENC_BIN: join(root, coreRecovery ? "fake-core" : "no-core-installed"),
      AGENC_HOME: join(root, "core"),
      AGENC_WALLET_NODE: process.execPath,
      ...(images ? {AGENC_JOB_ROOM_FILES_URL:images.url, AGENC_AGENT_ROOM_FILES_URL:images.url}
        : {AGENC_JOB_ROOM_ASSETS: coreRecovery || lateInstall ? recoveryAssets : assets}),
      AGENC_WALLET_SERVICE: wallet,
      AGENC_MARKET_RPC_URL: "http://127.0.0.1:9",
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let log = "",
  cdp;
const record = chunk => {
  log += chunk;
  for (const line of String(chunk).split("\n")) {
    if (/^market: .*earn agent_/.test(line) && /job room not ready|task.execution-failed/.test(line))
      console.log(line.replaceAll(token, "[redacted]").replaceAll(refresh,"[redacted]"));
  }
};
child.stdout.on("data", record);
child.stderr.on("data", record);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function prove() {
  const untilDebugger = Date.now() + 30_000;
  let port;
  while (!port) {
    port = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(log)?.[1];
    if (!port && (child.exitCode !== null || Date.now() >= untilDebugger)) throw Error("This Electron profile did not open its debugger.");
    if (!port) await sleep(50);
  }
  cdp = await connect(Number(port));
  const js = cdp.evaluate;
  const named = (s) => JSON.stringify(s);
  const shot = async (file) => {
    await cdp.send("Page.bringToFront");
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(join(shots, file), Buffer.from(data, "base64"));
  };
  await cdp.waitFor("return typeof window.agenc?.marketEarning==='function'", "preload");
  const state = await js("return await window.agenc.marketState(false)");
  assert.equal(state.network, "sandbox");
  console.log("Fresh practice profile. Preload ready.");
  let startupAddress;
  if (lateInstall) {
    const before = await js('return (await window.agenc.marketCall("overview", {})).result;');
    startupAddress = before.main.address;
    assert.equal((await js("return await window.agenc.marketEarning();")).paidAgent.codexAvailable,false);
    mkdirSync(join(recoveryAssets,"codex"));
    for (const dir of ["codex",""]) {
      for (const name of ["rootfs.squashfs","vmlinuz","manifest.json"])
        linkSync(join(assets,dir,name),join(recoveryAssets,dir,name));
    }
    await cdp.waitFor('return (await window.agenc.marketEarning()).paidAgent.codexAvailable;', "installed Codex room");
  }
  if (coreRecovery) {
    if (coreArrival) {
      const stored = await js('return await window.agenc.marketSetPaidAgent("claude-code");');
      assert.equal(stored.ok, true);
    }
    const before = await js('return (await window.agenc.marketCall("overview", {})).result;');
    if (coreArrival) {
      assert.equal(before.earning, "open", "Claude is available before installing Core");
      writeFileSync(join(root,"fake-core"),"#!/bin/sh\nexit 0\n",{mode:0o700});
    } else assert.equal(before.earning, "off");
    await js('await window.agenc.setProviderKey("ANTHROPIC_API_KEY", "fake-core-key-for-practice-only");return true;');
    assert.equal((await js('return await window.agenc.marketSetPaidAgent("core");')).ok, true);
    const after = await js('return (await window.agenc.marketCall("overview", {})).result;');
    assert.equal(after.earning, "open", "The running wallet admits Core after the switch");
    assert.equal(after.main.address, before.main.address);
    assert.equal(calls.length, 0);
    if (coreArrival) { console.log("The running practice wallet enabled newly installed Core."); return; }
    console.log("Core recovered in the same practice wallet after startup with the Claude image missing.");
    if (process.argv[8]) {
      cpSync(resolve(process.argv[8]), join(recoveryAssets, "claude-code"), {recursive:true});
      const saved = await js('return await window.agenc.marketSetPaidAgent("claude-code");');
      assert.equal(saved.ok, true);
      const connected = await js('return (await window.agenc.marketCall("overview", {})).result;');
      assert.equal(connected.earning, "open");
      assert.equal(connected.main.address, before.main.address);
      console.log("The same wallet accepted the newly installed Claude room.");
    }
    return;
  }
  await js('window.dispatchEvent(new Event("agenc:market-earning-settings"));return true;');
  await cdp.waitFor(
    'if(document.querySelector(".market-paid-agent .select-trigger"))return true;window.dispatchEvent(new Event("agenc:market-earning-settings"));return false;',
    "agent choice",
  );
  const initial = await js("return await window.agenc.marketEarning();");
  assert.equal(initial.paidAgent.choice, "core");
  if (images) assert.equal(initial.paidAgent.codexAvailable, false);
  else if (!acp) assert.equal(codex ? initial.paidAgent.codexAvailable : initial.paidAgent.available, true);
  if (acp && !images) assert.ok(initial.paidAgent.profiles.some(p=>p.id===acp));
  if (hermesRedirected) {
    // The row shows no own key and says why; nothing was sent to the stand-in provider.
    const row = initial.paidAgent.profiles.find(p=>p.id==="hermes");
    assert.equal(row.own, undefined);
    assert.equal(row.unavailable, "Hermes sends its DeepSeek key to another address set in config.yaml.");
    // The row has no paste field for it, and the own key was never read: no credential exists, so no job can use the corp key.
    assert.equal(initial.paidAgent.choice, "core");
    assert.deepEqual(calls.map(c => c.path), []);
    assert.doesNotMatch(JSON.stringify(initial), new RegExp(token.slice(0, 12)));
    console.log("Redirected provider: no own key, the row says why, and no request reached the stand-in provider.");
    console.log("Practice payment recorded.");
    return;
  }
  const call = async (m, p = {}) => {
    const r = await js("return await window.agenc.marketCall(" + named(m) + "," + named(p) + ");");
    if (!r.ok) throw Error(m + " " + JSON.stringify(r.error));
    return r.result;
  };
  const readOverview = () => call("overview");
  // "Agent for paid jobs" is the app's own menu: open it, then press the agent's entry. Its entries stand in this order.
  const pickAgent = (id) => js('const row=document.querySelector(".market-paid-agent"),profiles=(await window.agenc.marketEarning()).paidAgent.profiles??[];' +
    'const at=["core","claude-code","codex-api","codex-plan",...profiles.map(p=>p.id)].indexOf(' + named(id) + ');' +
    'row.querySelector(".select-trigger").click();await new Promise(done=>setTimeout(done));' +
    'const entry=row.querySelectorAll("[role=option]")[at];if(!entry||entry.disabled)throw Error("Agent not offered");entry.click();await new Promise(done=>setTimeout(done));return true;');
  await js('await window.agenc.setProviderKey("ANTHROPIC_API_KEY", "fake-core-key-for-practice-only");return true;');
  const originalWallet = await readOverview();
  assert.equal(originalWallet.earning, "off");
  if (lateInstall) assert.equal(originalWallet.main.address,startupAddress);
  if (!chatCard) {
  // Without its room the plan is listed but greyed, so the late run cannot pick it yet.
  if (!planLate) await pickAgent(choice);
  if (planLate) {
    // Chosen first, room not installed: this build's catalog lists Claude Code's room (not Codex's, which this run replaces),
    // so choose Claude Code before its room exists. The row shows the room's download, no failure, no paste field, nothing saved.
    await pickAgent("claude-code");
    try {
      await cdp.waitFor('return /Download .*room/.test(document.querySelector(".market-paid-agent")?.parentElement?.innerText ?? "");', "the room's download in the row");
    } catch (e) { console.log("paidAgent state:", JSON.stringify((await js("return await window.agenc.marketEarning();")).paidAgent)); throw e; }
    const row = await js('return document.querySelector(".market-paid-agent").parentElement.innerText;');
    assert.ok(!/could not be saved/.test(row), row);
    assert.equal(await js('return !!document.querySelector(".market-paid-agent input");'), false);
    assert.equal((await js("return await window.agenc.marketEarning();")).paidAgent.choice, "core");
    console.log("Chosen before its room: the row offers the room's download and saved nothing.");
    await pickAgent("core");
  }
  if (images) {
    await cdp.waitFor('const b=[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Open anyway");if(!b)return false;b.click();return true;', "open practice Desktop");
    await proveDownload({cdp,shot,shots,app,ud,server:images});
  }
  if (plan || choice === "claude-code" || !!ownKeyAgent) {
    // Choosing the agent uses the login it already has on this computer. No token field, no second sign-in.
    if (plan) assert.equal(initial.paidAgent.chatgptConfigured,true);
    assert.equal(await js('return !!document.querySelector(".market-paid-agent input");'), false);
  } else {
    await cdp.waitFor('return !!document.querySelector(".market-paid-agent input");', "login input");
    if (acp) {
      await js('document.querySelector(".market-paid-agent input").value="fake-switch-test-value";return true;');
      await pickAgent(native.startsWith("pi-") ? "pi-openai" : native === "hermes" ? "grok" : "hermes");
      assert.equal(await js('return document.querySelector(".market-paid-agent input")?.value;'), "");
      await pickAgent(choice);
      assert.equal(await js('return document.querySelector(".market-paid-agent input")?.value;'), "");
    }
    await js(
      'const f=document.querySelector(".market-paid-agent input");f.value=' +
        named(token) +
        ";f.form.requestSubmit();return true;",
    );
  }
  await cdp.waitFor('return (await window.agenc.marketEarning()).paidAgent.choice === ' + named(choice), "saved login");
  if (plan || choice === "claude-code" || !!ownKeyAgent) {
    const line = ownKeyAgent ? ownKeyAgent.line : plan ? "Uses your Codex login on this computer (ChatGPT plan)." : "Uses your Claude Code login on this computer.";
    await cdp.waitFor('return !!document.querySelector(".market-paid-agent")?.innerText.includes(' + named(line) + ');', "own login line");
  }
  const saved = await js("return await window.agenc.marketEarning();");
  if (saved.paidAgent?.choice !== choice)
    throw Error(
      "Selection failed: " + (await js('return document.querySelector(".market-paid-agent")?.innerText;')),
    );
  const turnOn = await js("return await window.agenc.marketSetTakeJobs(true)");
  assert.equal(turnOn.ok, true, JSON.stringify(turnOn));
  await js(
    'const b=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Open anyway");b?.click();return true;',
  );
  await sleep(350);
  await shot("01-paid-agent-settings.png");
  console.log("Setup saved by the Settings form.");
  }
  if (chatCard) {
    // The Settings form's run dismisses the practice start-up notice; the chat card run does it here.
    await js('const b=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Open anyway");b?.click();return true;');
    await sleep(350);
  }

  const ready = await js("return await window.agenc.marketState(true);");
  assert.equal(ready.status, "ready", JSON.stringify(ready));
  const overview = await call("overview");
  if (!chatCard) assert.equal(overview.earning, "open");
  assert.equal(overview.main.address, originalWallet.main.address);
  const seller = overview.agents[0] ?? (await call("agents.create", { name: "Room seller" }));
  const agentId = seller.id;
  const transfer = await call("wallet.transferQuote", { kind: "fund", agentId, amount: { usdCents: acp ? 2400 : 800 } });
  assert.equal(BigInt(transfer.maximumDebit.lamports) > 0n, true);
  await call("wallet.confirmTransfer", { id: transfer.id });
  await call("agents.setBudget", { agentId, perDayCents: acp ? 1500 : 600 });

  if (!chatCard) await call("work.choose", { agentId, manual: true });
  if (chatCard) {
    // The chat's setup card, as the market tool raises it, answered by the driver as the Market tests do.
    const before = await js("return await window.agenc.marketEarning();");
    assert.equal(before.paidAgent.choice, "core");
    assert.equal(before.takeJobs, false);
    const card = await call("work.setupRequest", { agentId, paidAgent: "claude-code" });
    assert.equal(card.paid.agent, "claude-code");
    assert.equal(card.paid.choose, true);
    assert.equal(card.paid.uses, "Paid jobs use your Claude Code login on this computer.");
    assert.equal(card.room.switchOn, true);
    assert.ok(card.funding.quoteId);
    // Nothing is saved or switched by asking.
    const asked = await js("return await window.agenc.marketEarning();");
    assert.equal(asked.paidAgent.choice, "core");
    assert.equal(asked.takeJobs, false);
    console.log("Setup card steps:", JSON.stringify({ room: card.room, paid: card.paid }));
    assert.doesNotMatch(JSON.stringify(card), new RegExp(token.slice(0, 12)));
    const decided = await call("work.setupDecide", { id: card.funding.quoteId, approve: true });
    assert.equal(decided.approved, true);
    const done = await js("return await window.agenc.marketEarning();");
    assert.equal(done.paidAgent.choice, "claude-code");
    assert.equal(done.takeJobs, true);
    console.log("Chat setup card approved: Claude Code chosen, Take jobs on, Earns on.");
    await call("work.choose", { agentId, manual: true });
  } else {
    const funding = await call("earn.quote", { agentId, minPayCents: 1 });
    assert.ok(funding.quoteId);
    await call("earn.set", { agentId, enabled: true, minPayCents: 1, fundingQuoteId: funding.quoteId });
  }
  console.log("Practice seller funded and ready.");
  const until = async (f, label, timeoutMs = 2 * workerPollMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const v = await f();
      if (v) return v;
      await sleep(1000);
    }
    throw Error("Timed out: " + label);
  };
  const task = await until(async () => {
    try {
      return (await call("work.list", { agentId })).jobs.find((j) => j.title === "Write one friendly line");
    } catch (e) {
      if (e.message.includes("NOT_AVAILABLE")) return null;
      throw e;
    }
  }, "town job");
  const quote = await call("work.quote", { agentId, task: task.task, action: "claim" });
  await call("work.decide", { id: quote.id, approve: true });
  mark("claimApproved");
  console.log("Practice claim approved.");
  const held = await until(
    async () => {
      const p = await call("work.list", { agentId });
      if (!p.held?.canSubmit) {
        let reason;
        try {
          reason = readFileSync(join(ud, "market-jobs", agentId + ".last-failure"), "utf8");
        } catch (error) {
          if (error.code !== "ENOENT") throw error;
        }
        if (reason) throw Error("The job program stopped. " + reason.trim());
      }
      return p.held?.canSubmit && p.held;
    },
    "room delivery",
    workerPollMs + executorTimeoutMs,
  );
  assert.ok(held.preview.includes(answer));
  mark("deliveryReady");
  const submit = await call("work.quote", { agentId, task: held.task, action: "submit" });
  await call("work.decide", { id: submit.id, approve: true });
  mark("submitted");
  console.log("Practice delivery submitted.");
  const job = await until(
    async () => {
      const p = await call("jobs.list", {});
      return p.jobs.find((j) => (j.task === held.task || j.id.includes(held.task)) && j.status === "paid");
    },
    "practice buyer payment",
    3 * workerPollMs,
  );
  mark("paid");
  console.log("Practice payment recorded.");
  const delivered = (await call("jobs.delivery", { jobId: job.id })).result;
  assert.equal(delivered.verified, true);
  assert.ok(delivered.text.includes(answer));
  function checkNative() {
    if (native.startsWith("pi-")) assert.ok(calls.length > 0 && calls.some(c => c.authorized && c.hasJobText));
    else {
      assert.equal(calls.length, 1);
      assert.ok(calls[0].authorized && calls[0].hasJobText);
    }
    const compressed = readFileSync(join(shots,"guest.json.z"));
    if (native.startsWith("pi-")) checkPiCapture(compressed, shots, native, token, answer, calls.length);
    else checkCapture(compressed, shots, native, token, answer);
    return JSON.parse(readFileSync(join(shots,"capture.json"),"utf8"));
  }
  let proof;
  async function checkConnected() {
  const fileBytes = async (name) => {
    const file = delivered.files.find((f) => f.name === name);
    assert.ok(file, name);
    const reply = await call("jobs.file", { jobId: job.id, sha256: file.sha256 });
    const bytes = Buffer.from(reply.file.base64, "base64");
    assert.equal(createHash("sha256").update(bytes).digest("hex"), file.sha256);
    return bytes;
  };
  assert.equal((await fileBytes("answer.txt")).toString(), answer);
  const names = delivered.files.map(f => f.name).filter(n => /^room-proof(?:-[1-6])?\.txt$/.test(n));
  const parts = [await fileBytes("room-proof.txt")];
  for (let i=1; i<names.length; i++) parts.push(await fileBytes("room-proof-" + i + ".txt"));
  const snapshot = Buffer.concat(parts);
  const decodedSnapshot = codex ? execFileSync("xz",["--decompress","--stdout"],{
    input:Buffer.from(snapshot.toString(),"base64"), maxBuffer:64*1024*1024}) : snapshot;
  if (codex) writeFileSync(join(shots,"paid-job-capture.b64"), snapshot);
  const guest = JSON.parse(decodedSnapshot);
  const packets = Buffer.from(guest.capture, "base64");
  const modelDisk = inflateSync(Buffer.from(guest.disk, "base64"));
  assert.deepEqual(guest.interfaces, ["lo"]);
  assert.deepEqual(guest.boundary, { jobUid: 1000, relayUid: 1001, deviceUid: 1001, deviceMode: 0o600 });
  assert.equal(modelDisk.length, 2 * (4096 + (codex ? 1 : 8) * 1024 * 1024));
  for (const bytes of [packets, modelDisk]) {
    assert.ok(bytes.includes(Buffer.from("Bearer room-placeholder")));
    assert.ok(bytes.includes(Buffer.from(answer)));
    assert.ok(!bytes.includes(Buffer.from(token)));
  }
  const paths = Object.keys(guest.files);
  const processEnv = paths.filter((p) => p.endsWith("/environ"));
  const processArgv = paths.filter((p) => p.endsWith("/cmdline"));
  const contents = (p) => Buffer.from(guest.files[p], "base64");
  assert.ok(processEnv.some((p) => contents(p).includes(codex ? "ROOM_MODEL_KEY=room-placeholder" : "ANTHROPIC_AUTH_TOKEN=room-placeholder")));
  assert.ok(processArgv.some((p) => contents(p).includes(codex ? "/agent/codex" : "/agent/claude")));
  for (const path of paths) { assert.ok(!contents(path).includes(token), path); assert.ok(!contents(path).includes("practice-refresh"), path); }
  proof = { decodedSnapshot, packets, modelDisk, paths, contents };
  writeFileSync(join(shots, "paid-job-snapshot.json"), decodedSnapshot);
  writeFileSync(join(shots, "paid-job-loopback.pcap"), packets);
  writeFileSync(join(shots, "paid-job-model.raw"), modelDisk);
  assert.deepEqual(
    // Claude's free count is asked for only when the bytes alone do not fit into the job's money.
    calls.map((c) => c.path).filter((path) => codex || path === routes[1]),
    plan ? [routes[1],routes[1]] : codex ? [...routes,...routes] : [routes[1]],
  );
  assert.ok(admissionChecks > 0);
  if (plan) {
    // The official program signed in once and renewed through its own app-server, never AgenC code.
    const lines = readFileSync(loginLog, "utf8").split("\n");
    assert.equal(lines.filter(l => l.startsWith("argv login ")).length, 1);
    assert.ok(lines.filter(l => l === "refresh").length >= 1);
  }
  assert.ok(calls.every((c) => c.authorized && c.hasJobText));
  if (claudeOauth) {
    // The seller's own login: renewed through the official binary only when expired, and the store is the program's own.
    if (expiredClaude) assert.ok(claudeOauth.refreshes() >= 1, "the expired login was renewed");
    else assert.equal(claudeOauth.refreshes(), 0, "a fresh login is not renewed");
    assert.equal(claudeOauth.reused(), 0);
    if (!expiredClaude) assert.equal(readFileSync(claudeStore, "utf8"), claudeStoreBefore, "the seller's store is untouched");
    assert.equal(JSON.parse(readFileSync(claudeStore, "utf8")).claudeAiOauth.refreshToken, claudeOauth.current());
  }
  return {
    interfaces: guest.interfaces,
    boundary: guest.boundary,
    packetBytes: packets.length,
    packetSha256: createHash("sha256").update(packets).digest("hex"),
    modelDiskBytes: modelDisk.length,
    modelDiskSha256: createHash("sha256").update(modelDisk).digest("hex"),
    processEnvironments: processEnv.length,
    argumentLists: processArgv.length,
    paths,
    placeholderSeen: true,
    hostCredentialSeen: false,
  };
  }
  const capture = images ? await checkPaidDownload(delivered,call,job,answer,calls,routes) : native ? checkNative() : await checkConnected();
  writeFileSync(
    join(shots, "practice-job.json"),
    JSON.stringify(
      {
        network: "sandbox",
        job: job.id,
        task: held.task,
        title: task.title,
        status: job.status,
        answer: delivered.text,
        verified: delivered.verified,
        deliveryHash: delivered.hash,
        offered: task.reward,
        payout: task.payout,
        claimDeposit: task.deposit,
        modelBudgetCents: quote.modelBudgetCents ?? task.modelBudgetCents,
        fundingQuoteConfirmed: true,
        claimQuoteConfirmed: true,
        submitQuoteConfirmed: true,
        files: delivered.files,
        setting: saved.paidAgent,
        providerCalls: calls,
        admissionChecks,
        installedAfterWalletStart:lateInstall,
        ...(plan && {officialLogin:{signIns:1}}),
        ...(claudeOauth && {officialLogin:{refreshes:claudeOauth.refreshes(), reused:claudeOauth.reused(), expired:expiredClaude}}),
        milestonesMs,
        capture,
        hostCredentialInLog: log.includes(token),
      },
      null,
      2,
    ),
  );
  assert.equal(log.includes(token) || log.includes(refresh), false);
  if (plan && proof) assert.ok(![proof.decodedSnapshot, proof.packets, proof.modelDisk, ...proof.paths.map(proof.contents)].some(data => data.includes(refresh)));
  if (images) await proveRemoval({cdp,shot,shots,ud});
  await call("earn.set", { agentId, enabled: false });
  await js(
    'const b=[...document.querySelectorAll("button")].find(b=>b.innerText.trim()==="Back to app");b?.click();return true;',
  );
  await sleep(400);
  await js(
    'const b=[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Market" || b.title==="Market" || b.innerText.trim()==="Market"); b?.click();return true;',
  );
  await sleep(700);
  await js('document.getElementById("market-tab-jobs")?.click();return true;');
  await cdp.waitFor(
    'const p=document.querySelector("#market-place-jobs");if(!p||p.hidden){document.getElementById("market-tab-jobs")?.click();return false;}const b=[...p.querySelectorAll("button")].find(b=>b.innerText.startsWith("Working on"));if(b?.getAttribute("aria-selected")!=="true"){b?.click();return false;} return p.innerText.toLowerCase().includes("paid");',
    "paid job in Market",
  );
  await shot("02-practice-paid-job.png");
  await js(
    'const p=document.querySelector("#market-place-jobs"); const b=[...p.querySelectorAll("button")].find(b=>b.innerText.includes("Write one friendly line"));b?.click();return true;',
  );
  await sleep(650);
  await shot("03-practice-delivery.png");
  assert.equal((await js('return await window.agenc.marketSetPaidAgent("core");')).ok, true);
  const restored = await readOverview();
  assert.equal(restored.earning, "off");
  assert.equal(restored.main.address, originalWallet.main.address);
  assert.equal((await call("jobs.delivery", { jobId: job.id })).result.hash, delivered.hash);
  assert.equal(log.includes(token) || log.includes(refresh), false);
  writeFileSync(join(shots,"desktop.log"),log);
  console.log("Same practice wallet. Executor off, open, then off. Paid delivery retained.");
}
try { await prove(); } catch (e) {
  console.error(String(e.message).replaceAll(token, "[redacted]"));
  if (images) console.error("Local release requests", images.requests);
  // The job program's own last stderr lines, kept beside each agent's room (jobFailure.ts), so a failed run says why.
  try {
    const rooms = join(ud, "market-jobs");
    for (const name of readdirSync(rooms)) if (name.endsWith(".last-failure")) console.error("Job program stopped (" + name + "):\n" + readFileSync(join(rooms, name), "utf8").replaceAll(token, "[redacted]"));
  } catch { /* none kept */ }
  console.error(
    "Stand-in provider calls",
    calls.map(({ path }) => path),
  );
  if (cdp)
    console.log(
      "Page:",
      (await cdp.evaluate("return document.body.innerText;")).slice(-1700).replaceAll(token, "[redacted]"),
    );
  process.exitCode = 1;
} finally {
  writeFileSync(join(root, "electron.log"), log.replaceAll(token, "[redacted]"));
  cdp?.close();
  child.kill("SIGTERM");
  await images?.close();
  await claudeOauth?.close();
  provider.closeAllConnections();
  await new Promise((r) => provider.close(r));
  setTimeout(() => {
    child.kill("SIGKILL");
  }, 3000).unref();
}
