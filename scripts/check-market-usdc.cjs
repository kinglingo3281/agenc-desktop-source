// AGENC_PROTOCOL_DIR=/path/to/built/agenc-protocol npm run test:market-usdc
const { app, BrowserWindow } = require("electron");
const { buildSync } = require("esbuild");
const { fork } = require("node:child_process");
const { mkdtempSync, rmSync, writeFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { pathToFileURL } = require("node:url");
const { tmpdir } = require("node:os");
const { once } = require("node:events");
const assert = require("node:assert/strict");

const dir = mkdtempSync(join(tmpdir(), "market-usdc-"));
app.setPath("userData", join(dir, "profile"));
app.disableHardwareAcceleration();
const root = resolve(__dirname, "..");
const protocol = resolve(process.env.AGENC_PROTOCOL_DIR || "../agenc-protocol");
const fixture = join(__dirname, "market-usdc");
let peer;
const deadline = setTimeout(() => { peer?.kill(); app.exit(1); }, 60000);

async function check() {
  buildSync({ entryPoints: [join(root, "src/vendor/agenc-wallet/socket-client.ts")],
    bundle: true, platform: "node", outfile: join(dir, "client.cjs") });
  buildSync({
    stdin: { resolveDir: root, loader: "tsx", contents: `
      import { createRoot } from "react-dom/client";
      import { MarketPane } from "./src/renderer/src/components/market/MarketPane";
      createRoot(document.getElementById("root")).render(<MarketPane/>);` },
    loader: { ".svg": "file", ".png": "file", ".woff2": "file" }, jsx: "automatic", bundle: true, platform: "browser", define: { "process.env.NODE_ENV": '"production"' },
    outfile: join(dir, "view.js"),
  });
  buildSync({
    stdin: { resolveDir: root, contents: `
      export { registerMarketIpc } from "./src/main/market/marketIpc";
      export { MarketHost } from "./src/main/market/marketHost";` },
    platform: "node", bundle: true, external: ["electron"], outfile: join(dir, "ipc.cjs"),
    define: { "import.meta.url": JSON.stringify(pathToFileURL(__filename).href) },
  });
  const { registerMarketIpc, MarketHost } = require(join(dir, "ipc.cjs"));
  writeFileSync(join(dir, "index.html"), `<meta charset=utf-8>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self'; style-src 'self' 'unsafe-inline'">
    <link rel=stylesheet href="view.css"><div id=root></div><script src="view.js"></script>`);
  peer = fork(join(fixture, "peer.mjs"), [dir, protocol], { execPath: process.env.AGENC_TEST_NODE || "node", execArgv: [] });
  const [ready] = await Promise.race([once(peer, "message"), once(peer, "exit").then(() => { throw Error("Wallet fixture exited"); })]);
  assert.ok(ready.ready);
  const pending = new Map(), quotes = new Map();
  let seq = 0;
  peer.on("message", ({ id, answer }) => {
    pending.get(id)?.(answer);
    pending.delete(id);
  });
  async function call(method, params) {
    const id = ++seq;
    const answer = await new Promise(resolve => {
      pending.set(id, resolve);
      peer.send({ id, method, params });
    });
    if (["earn.quote", "wallet.quotePost", "wallet.quoteHire"].includes(method)) quotes.set(method, { params, answer });
    return answer;
  }
  const win = new BrowserWindow({ show: false, width: 1280, height: 980, webPreferences: {
    offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true,
    preload: join(fixture, "preload.cjs"),
  } });
  // Exercise the same allowlist and funding validation as the app. Connect only
  // to our fixture instead of asking the host to launch a wallet service.
  registerMarketIpc({
    state: { status: "ready", agentId: ready.agentId, network: "sandbox", practiceAvailable: true },
    ensureStarted: async () => {}, callScope: () => "sandbox",
    workerSetup: { pending: () => [] },
    earnQuote: MarketHost.prototype.earnQuote, call,
  }, event => event.sender === win.webContents);
  win.webContents.session.webRequest.onBeforeRequest((request, respond) => {
    respond({ cancel: !request.url.startsWith("file:") });
  });
  win.webContents.on("console-message", (_event, level, message) => { if (level >= 3) console.error(message); });
  await win.loadFile(join(dir, "index.html"));
  const text = await win.webContents.executeJavaScript(`(${walk.toString()})()`);
  const post = quotes.get("wallet.quotePost"), offer = quotes.get("earn.quote");
  assert.deepEqual(post.params.reward, { mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6, units: "1000001" });
  assert.deepEqual(offer.params.offer.price, post.params.reward);
  const hire = quotes.get("wallet.quoteHire");
  assert.equal(hire.params.expectedMint, post.params.reward.mint);
  assert.equal(hire.params.expectedPriceLamports, "2000003");
  assert.equal(hire.answer.result.approval.price.units, "2000003");
  assert.match(text.hire, /2\.000003 USDC/);
  assert.match(text.hire, /Network fees\s+[\d.]+ SOL/);
  assert.match(text.hire, /little SOL/);
  // The total once, with who pays it.
  assert.match(text.hire, /From your main balance\s+2\.000003 USDC \+ [\d.]+ SOL/);
  const approval = post.answer.result.approval;
  assert.equal(approval.price.units, "1000001");
  assert.equal(approval.networkFees.mint, null);
  assert.equal(approval.retainedRent.mint, null);
  assert.equal(offer.answer.result.offerPrice.units, "1000001");
  assert.match(text.balance, /5 SOL.*12\.345678 USDC/);
  assert.match(text.post, /1\.000001 USDC/);
  assert.match(text.post, /Network fees\s+[\d.]+ SOL/);
  assert.match(text.post, /Kept for the marketplace's records\s+[\d.]+ SOL/);
  assert.match(text.post, /Fees and rent use SOL/);
  assert.match(text.post, /From your main balance\s+1\.000001 USDC \+ [\d.]+ SOL/);
  assert.match(text.seller, /1\.000001 USDC/);
  assert.match(text.seller, /0\.30 USDC/);
  assert.match(text.seller, /little SOL/);
  function checkSol(label, ...parts) {
    for (const part of parts) assert.equal(part.mint, null);
    const total = parts.reduce((sum, part) => sum + BigInt(part.lamports), 0n);
    const digits = total.toString().padStart(10, "0");
    const amount = (digits.slice(0, -9) + "." + digits.slice(-9)).replace(/\.?0+$/, "");
    assert.ok(text.seller.replace(/\s+/g, " ").includes(label + " " + amount + " SOL"), label);
  }
  const quote = offer.answer.result;
  const funding = quote.sellerFunding;
  checkSol("Setup and transfer fees", funding.setupFees, quote.transferFee);
  checkSol("Setup rent", funding.registrationRent, funding.listingRent, funding.moderationRent);
  // The same yes brings the first claim deposit along, in USDC. The total names both.
  assert.equal(funding.usdcFromMain.units, "300000");
  assert.match(text.seller, /USDC moved to the agent for claim deposits\s+0\.30 USDC/);
  checkSol("From your main balance 0.30 USDC +", quote.totalFromMain);
  console.log("Passed Market balance, currency choices, job, hire and service quotes, SOL costs and reminders.");
}

async function walk() {
  const wait = async (test, label) => {
    for (let i = 0; i < 140; i++) {
      const match = test();
      if (match) return match;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw Error(label + " missing. " + document.body.innerText.slice(-1200));
  };
  const button = name => wait(() => [...document.querySelectorAll("button")].find(b => b.innerText.trim() === name && !b.disabled), name);
  const get = selector => wait(() => document.querySelector(selector), selector);
  async function currency(root) {
    const select = await get(root + ' [aria-label="Currency"]');
    if (!select.innerText.includes("SOL")) throw Error("SOL should be selected first.");
    select.click();
    (await wait(() => [...document.querySelectorAll(root + ' [role="option"]')].find(b => b.textContent.includes("USDC")), "USDC option")).click();
  }
  async function type(selector, value) {
    const element = await get(selector);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value").set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const balance = (await get(".market-currencies")).innerText;
  (await button("Hire")).click();
  (await get(".market-service-side button")).click();
  await type(".market-service textarea", "Write a poem about salt water.");
  await wait(() => document.querySelector(".market-service .market-hire-form")?.innerText.includes("Network fees"), "hire quote");
  const hire = (await get(".market-service .market-hire-form")).innerText;
  (await get(".market-service-side button")).click();
  (await button("Post a request")).click();
  await currency(".market-post");
  await type(".market-post textarea", "Write one page on salt water.");
  await type('[aria-label="Reward in USDC"]', "1.000001");
  await wait(() => document.querySelector(".market-post .market-costs")?.innerText.includes("Network fees"), "post quote");
  const post = (await get(".market-post")).innerText;
  (await button("Home")).click();
  (await button("More")).click();
  await currency(".market-offer");
  await type('[aria-label="Service name"]', "Salt report");
  await type('[aria-label="What the buyer gets"]', "One page about salt water.");
  await type('[aria-label="Price of the service in USDC"]', "1.000001");
  (await button("Offer it")).click();
  const seller = (await get(".market-seller-review")).innerText;
  return { balance, hire, post, seller };
}

app.whenReady().then(check).catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  if (peer?.connected) {
    const done = once(peer, "exit");
    peer.disconnect();
    await done;
  }
  clearTimeout(deadline);
  rmSync(dir, { recursive: true, force: true });
  app.exit(process.exitCode || 0);
});
