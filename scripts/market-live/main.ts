// Live check of the Market feature: the real panel, the real IPC, the real
// wallet host and the real wallet service, on practice money.
//
// It does what a person and their agent would do: open Market, give the agent
// money, have the agent hire a service through the chat tools, click Approve
// on the card that appears, read the delivery, pay, rate, hire another from
// the panel itself and turn its delivery down, then switch on "Take jobs
// while idle" and watch the agent get paid for a job.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { strict as assert } from "node:assert";
import { app, BrowserWindow, dialog } from "electron";
import { findOnPath } from "../../src/shared/commandLaunch.js";
import { earnReadiness } from "../../src/main/market/earnReadiness.js";
import { MarketHost } from "../../src/main/market/marketHost.js";
import { registerMarketIpc } from "../../src/main/market/marketIpc.js";
import { MARKET_EVENT_CHANNEL, MARKET_STATE_CHANNEL } from "../../src/shared/market.js";
import { runMarketTool } from "../../src/vendor/agenc-wallet/tools.js";
import type { HistoryRow } from "../../src/vendor/agenc-wallet/money-operations.js";
import type { ActivityView, ApprovalView, JobView, WalletOverview } from "../../src/vendor/agenc-wallet/types.js";
import { formatUsd } from "../../src/vendor/agenc-wallet/format.js";

declare const __PRELOAD__: string;
declare const __REPO__: string;

const origin = process.env.AGENC_MARKET_PREVIEW_URL || "http://127.0.0.1:5197";
const captures = process.env.AGENC_MARKET_CAPTURES || mkdtempSync(join(tmpdir(), "agenc-market-live-"));
const service = resolve(
  process.env.AGENC_WALLET_SERVICE ||
    join(__REPO__, "..", "agenc-protocol", "packages", "agenc-wallet", "dist", "cli.js"),
);

app.setPath("userData", mkdtempSync(join(tmpdir(), "agenc-market-live-profile-")));
app.disableHardwareAcceleration();
// Since agenc-protocol #359 the wallet looks after jobs once a minute while one is under way, and its
// worker looks for jobs once a minute: deliveries and payments reach the panel up to a minute later.
const deadline = setTimeout(() => {
  console.error("Market live check timed out");
  app.exit(1);
}, 1_500_000);

const realSecret = randomBytes(32);

// The practice chain prices SOL at $100. Sum the actual sends in lamports
// before rounding. A future cancellation and the share within the price do
// not increase the amount leaving now.
const cent = 100_000n;
const ratingRent = 3_946_320n;
const fee = 5_000n;
function practiceDebit(quote: ApprovalView, priceCents: number): bigint {
  assert.equal(quote.price.mint == null, true);
  assert.equal(BigInt(quote.price.lamports), BigInt(priceCents) * cent);
  assert.ok(quote.networkFees && quote.retainedRent && quote.refundableDeposit && quote.cancellationRent && quote.total);
  const debit = BigInt(quote.price.lamports) + BigInt(quote.networkFees.lamports) + BigInt(quote.retainedRent.lamports)
    + BigInt(quote.refundableDeposit.lamports) + BigInt(quote.contestCosts?.registrationRent.lamports ?? 0)
    + BigInt(quote.contestCosts?.registrationStake.lamports ?? 0);
  assert.equal(debit, BigInt(quote.total.lamports) - BigInt(quote.cancellationRent.lamports));
  return debit;
}

void app.whenReady().then(async () => {
  let exitCode = 0;
  let host: MarketHost | null = null;
  let window: BrowserWindow | null = null;
  const errors: string[] = [];
  const log: string[] = [];
  try {
    assert.ok(existsSync(service), `no wallet service at ${service}`);
    const node = findOnPath("node", process.env);
    assert.ok(node, "no node on PATH");
    mkdirSync(captures, { recursive: true });

    const send = (channel: string, payload: unknown): void => {
      if (window !== null && !window.isDestroyed()) window.webContents.send(channel, payload);
    };
    host = new MarketHost({
      userDataPath: app.getPath("userData"),
      resolveService: () => ({ file: service, kind: "checkout" }),
      resolveNode: () => node,
      serviceEnv: () => ({ PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR }),
      // The same secret every time: real money has to open again after a restore.
      unlockSecret: () => Buffer.from(realSecret),
      // Real money here never reaches a network: nothing answers at this address.
      rpcUrl: () => "http://127.0.0.1:9",
      // A stand-in for Core: the same seam (an argv run in a throwaway
      // folder), without spending model credits on a check. The wallet takes
      // no job for it without the check it runs before every claim: the one
      // a job without a room gets, with Node standing in for Core's program.
      earnExecutor: () => {
        const readiness = earnReadiness({ node, roomsDir: join(app.getPath("userData"), "market-jobs"), room: null, agencCommand: node });
        return {
          argv: [node, "-e", "process.stdout.write('Welcome to the street, neighbour.')", "{prompt}"],
          mode: "sandboxed",
          envAllowlist: [],
          timeoutMs: 30_000,
          ...(readiness === null ? {} : { readiness }),
        };
      },
      onState: (state) => send(MARKET_STATE_CHANNEL, state),
      onEvent: (event) => send(MARKET_EVENT_CHANNEL, event),
      log: (line) => log.push(line),
    });
    const wallet = host;
    // Observe the panel's own quote and decision IDs without issuing a second
    // quote. Every call goes to the same host, with its original arguments.
    const hostCall = wallet.call.bind(wallet);
    let panelQuote: ApprovalView | undefined;
    const confirmations: string[] = [];
    wallet.call = async (method, params) => {
      const answer = await hostCall(method, params);
      if (answer.ok && (method === "wallet.quoteHire" || method === "wallet.quotePost")) {
        panelQuote = (answer.result as { approval: ApprovalView }).approval;
      }
      if (answer.ok && method === "approvals.decide") {
        const decision = params as { approve: boolean; approvalId: string };
        if (decision.approve) confirmations.push(decision.approvalId);
      }
      return answer;
    };
    registerMarketIpc(wallet, (event) => window !== null && event.sender === window.webContents);
    await wallet.setNetwork("sandbox");
    assert.equal(wallet.state.status, "ready", wallet.state.message ?? "wallet did not start");

    window = new BrowserWindow({
      width: 900,
      height: 980,
      show: false,
      webPreferences: {
        preload: __PRELOAD__,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        offscreen: true,
      },
    });
    const page = window.webContents;
    page.on("console-message", (_event, level, message) => {
      if (level >= 3 && !/^ ?Note that 'script-src' was not explicitly set/.test(message)) errors.push(message);
    });
    const js = <T,>(source: string): Promise<T> => page.executeJavaScript(`(()=>{${source}})()`, true) as Promise<T>;
    const wait = (ms = 300): Promise<void> => new Promise((done) => setTimeout(done, ms));
    const untilText = async (text: string, timeoutMs = 20_000): Promise<void> => {
      for (let i = 0; i < timeoutMs / 100; i += 1) {
        if (await js<boolean>(`return document.body.innerText.includes(${JSON.stringify(text)});`)) return;
        await wait(100);
      }
      throw new Error(`Never showed: ${text}`);
    };
    const clickText = async (text: string, scope = "body"): Promise<void> => {
      // A card that just appeared, or the next one after an answer, takes no answer for a moment (useCardGuard).
      let ok = false;
      for (let attempt = 0; attempt < 200 && !ok; attempt += 1) {
        if (attempt > 0) await wait(100);
        ok = await js<boolean>(`const root=document.querySelector(${JSON.stringify(scope)}); if(!root) return false;
        const t=${JSON.stringify(text)}, said=b=>b.innerText.trim(), e=[...root.querySelectorAll('button')].find(b=>(said(b)===t || [' $',' from ',' · '].some(x=>said(b).startsWith(t+x))) && !b.matches(':disabled'));
        if(!e) return false; e.click(); return true;`);
      }
      assert.ok(ok, `no enabled button "${text}" in ${scope}`);
      await wait();
    };
    /** Jobs goes to its job by itself then, and takes no press for a moment (CARD_SETTLE_MS in market/parts.tsx). */
    const lookAtIt = async (): Promise<void> => {
      await clickText("Look at it", ".market-needs");
      await wait(800);
    };
    const clickJobDecision = async (row: string, label: string): Promise<void> => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const clicked = await js<boolean>(`const button = [...${row}.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.matches(":disabled"));
          if (!button) return false; button.click(); return true;`);
        if (clicked) return;
        await wait(100);
      }
      throw new Error(`No available "${label}" decision on this job.`);
    };
    const capture = async (name: string): Promise<void> => {
      await wait(250);
      writeFileSync(join(captures, `${name}.png`), (await page.capturePage()).toPNG());
    };
    // "Waiting for you" shows one row per item: Review opens the card that asks, as a person would.
    const review = async (row: string): Promise<void> => {
      await place("Notifications");
      for (let i = 0; i < 200; i++) {
        const opened = await js<boolean>(`const closed = [...document.querySelectorAll('.market-needs .market-wait-row')]
            .filter(r => r.getAttribute('aria-label') === ${JSON.stringify(row)}).map(r => r.querySelector('.market-wait-more[aria-expanded="false"]')).filter(Boolean);
          closed.forEach(b => b.click()); return closed.length > 0;`);
        if (opened) return;
        await wait(100);
      }
      throw new Error(`Nothing waits for the person as ${row}.`);
    };
    // Click the rendered, single-use quote exactly as the person would in Market.
    const approveSeller = async (captureAs?: string): Promise<void> => {
      await untilText("Approve and continue");
      if (captureAs) await capture(captureAs);
      await clickText("Approve and continue", ".market-seller-review");
    };
    /** Home, Hire, Jobs or Notifications. */
    const place = async (name: string): Promise<void> => {
      await js(`[...document.querySelectorAll('.market-nav button')].find(b=>b.innerText.trim().startsWith(${JSON.stringify(name)})).click();`);
      await wait(250);
    };
    /** Type into a field the way React hears it. */
    const type = async (selector: string, value: string): Promise<void> => {
      const ok = await js<boolean>(`const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return false;
        const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});
        e.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
      assert.ok(ok, `no field ${selector}`);
      await wait(150);
    };

    const confirmForm = async (action: "Hire" | "Post", priceCents: number, expectedTotal?: string): Promise<ApprovalView> => {
      const form = action === "Hire" ? ".market-hire-form" : ".market-post";
      await untilText("These figures hold until");
      const quote = panelQuote;
      assert.ok(quote && quote.kind === (action === "Hire" ? "hire" : "request"));
      const debit = practiceDebit(quote, priceCents);
      const total = formatUsd(Number(debit) / Number(cent));
      if (expectedTotal) assert.equal(total, expectedTotal);
      const label = quote.contestCosts ? "Prize held for the contest" : action === "Hire" ? "Price" : "Reward";
      const costs = await js<Record<string, string>>(`return Object.fromEntries([...document.querySelectorAll("${form} .market-costs dt")]
        .map(row => [row.innerText, row.nextElementSibling.innerText]));`);
      assert.equal(costs[label], formatUsd(priceCents));
      // The total names who pays it.
      assert.deepEqual(Object.entries(costs).filter(([row]) => row.startsWith("From ")).map(([, sum]) => sum), [total]);
      const button = `${action} for ${total} in all`;
      const start = confirmations.length;
      await clickText(button, form);
      for (let i = 0; i < 100 && confirmations.length === start; i++) await wait(100);
      assert.deepEqual(confirmations.slice(start), [quote.id]);
      console.log(action, label, costs[label], "debit", String(debit), "lamports", button, "one matching approval");
      return quote;
    };

    const checkContest = async (): Promise<void> => {
      await place("Hire");
      await clickText("Post a request", ".market-hire-top");
      await type(".market-post textarea", "Write a title for the garden contest.");
      await type(".market-post .market-dollar input", "1.25");
      await js(`const select=document.querySelector('select[aria-label="Who is paid"]'); select.value='2'; select.dispatchEvent(new Event('change',{bubbles:true}));`);
      await untilText("Prize held for the contest");
      await confirmForm("Post", 125);
      const panel = '[aria-label="Contest submissions"]';
      await untilText("Contest submissions", 30000);
      const jobs = await wallet.call("jobs.list", { role: "buying" });
      assert.ok(jobs.ok);
      const id = (jobs.result as { jobs: JobView[] }).jobs.find(j => j.terms?.contest)?.id;
      assert.ok(id, "the approved contest has a job ID");
      const read = async (): Promise<JobView> => {
        const reply = await wallet.call("jobs.get", { jobId: id });
        assert.ok(reply.ok);
        return (reply.result as { job: JobView }).job;
      };
      let job = await read();
      for (let attempt = 0; attempt < 120 && !job.contestEntries?.some(e => e.status === "submitted"); attempt++) {
        await wait(1000);
        job = await read();
      }
      const entries = job.contestEntries?.filter(e => e.status === "submitted") ?? [];
      assert.ok(entries.length > 0, "a practice worker submitted");
      type Delivery = { ok: boolean; result: { result: { hash: string; text: string; verified: boolean } } };
      for (const entry of entries) {
        const delivery: Delivery = await js<Delivery>(
          `return window.agenc.marketCall("jobs.delivery", ${JSON.stringify({ jobId: id, entryId: entry.id })});`);
        assert.ok(delivery.ok && delivery.result.result.verified && delivery.result.result.text);
        assert.equal(delivery.result.result.hash, entry.hash);
      }
      if (entries.length === 2) {
        await untilText("Reject this entry");
        await type(panel + " li textarea", "Choose the other submitted title.");
        await clickText("Reject this entry", panel);
        await untilText("Confirm rejection");
        await clickText("Confirm rejection", panel);
      }
      await untilText("Pay this winner");
      await clickText("Pay this winner", panel);
      await untilText("Confirm and pay winner");
      const approved = (await read()).contestQuote!;
      assert.equal(approved.action, "winner");
      assert.ok(approved.transfers?.some(t => t.label === "Prize" && t.recipient === approved.recipient));
      await capture("live-contest-winner-quote");
      await clickText("Confirm and pay winner", panel);
      await untilText("The contest prize was paid.", 30000);
      const receipt = (await read()).contestReceipt!;
      assert.equal(receipt.quoteId, approved.id);
      assert.deepEqual(receipt.transfers, approved.transfers);
      assert.ok(receipt.signature);
      await capture("live-contest-receipt");
    };

    await window.loadURL(`${origin}/market-preview.html`);
    await untilText("Your balance");
    await untilText("$50.00");
    await untilText("practice money");
    await capture("live-1-opened");
    if (process.env.AGENC_MARKET_CONTEST_ONLY === "1") {
      await checkContest();
      console.log(`Practice contest check passed. Captures: ${captures}`);
      return;
    }

    // Give the agent money the long way: a real transfer between two wallets.
    await clickText("More", ".market-agents");
    // Only the quote shown here, confirmed by its ID, moves the money.
    await clickText("Review exact transfer", ".market-agent-panel");
    await untilText("My assistant gets", 20_000);
    await clickText("Confirm transfer", ".market-agent-panel");
    await untilText("Transfer confirmed.", 20_000);
    await untilText("$5.00 to spend");
    await untilText("$45.00");
    await clickText("Done", ".market-agents");

    // The agent hires through the chat tools, on its own narrow connection.
    const { client, agentId } = await wallet.agentConnection();
    // Keep every purchase behind the person's approval. The agent still needs
    // daily room for the network fees and record costs of the reviewed jobs.
    const policy = await wallet.call("agents.setPolicy", { agentId, policy: {
      askAboveCents: 0, refill: { enabled: true, topUpToCents: 0, perDayCents: 1000 },
    } });
    assert.ok(policy.ok);
    if (process.env.AGENC_MARKET_WAITING_SHOTS === "1") {
      // Screenshots of "Waiting for you" with real practice requests: none, one and eight waiting.
      const shots = async (name: string): Promise<void> => {
        window!.setSize(1180, 1000); await js("window.scrollTo(0, 0); return 1;"); await capture(`${name}-wide`);
        window!.setSize(560, 1000); await capture(`${name}-narrow`); window!.setSize(1180, 1000);
      };
      await place("Notifications");
      await shots("waiting-0");
      const list = await runMarketTool(client, agentId, "market_find", { query: "" });
      const services = list.services ?? [];
      assert.ok(services.length > 0, "practice money offers services");
      const asked = [runMarketTool(client, agentId, "market_hire", { service: services[0]!.id, request: "A haiku about my grandmother's garden." })];
      await untilText("Waiting for you");
      await wait(1500);
      await shots("waiting-1");
      for (let index = 1; index < 8; index++) {
        asked.push(index % 3 === 0
          ? runMarketTool(client, agentId, "market_post", { request: `Write one friendly line welcoming baker number ${index} to the street.`, reward_usd: 0.3 })
          : runMarketTool(client, agentId, "market_hire", { service: services[index % services.length]!.id, request: `Request ${index}: three short names for a night bakery, with one line on why each fits.` }));
      }
      for (let i = 0; i < 300; i++) {
        const listed = await wallet.call("approvals.list", {});
      assert.ok(listed.ok);
        if (listed.ok && (listed.result as { approvals: ApprovalView[] }).approvals.length >= 8) break;
        await wait(200);
      }
      await wait(2500);
      await shots("waiting-8");
      await js(`document.querySelector('.market-needs .market-wait-more')?.click(); return 1;`);
      await wait(800);
      await capture("waiting-8-first-open-wide");
      const listed = await wallet.call("approvals.list", {});
      assert.ok(listed.ok);
      for (const approval of (listed.result as { approvals: ApprovalView[] }).approvals) await wallet.call("approvals.decide", { approvalId: approval.id, approve: false });
      await Promise.allSettled(asked);
      console.log(`Waiting shots taken. Captures: ${captures}`);
      return;
    }
    const found = await runMarketTool(client, agentId, "market_find", { query: "haiku" });
    assert.equal(found.services?.[0]?.name, "Haiku Writer");
    // The agent is told what the service is, what to send and what comes back.
    assert.deepEqual(
      (({ name, category, what_you_get, asks_for, hands_back }) => ({ name, category, what_you_get, asks_for, hands_back }))(
        found.services![0] as unknown as Record<string, unknown>,
      ),
      {
        name: "Haiku Writer",
        category: "writing",
        what_you_get: "A three-line poem about anything you name.",
        asks_for: ["What the poem is about"],
        hands_back: ["One haiku"],
      },
    );
    // It is told the marketplace's share of the price, and the service's record,
    // which is empty: nobody has paid it yet.
    assert.deepEqual(
      (({ marketplace_fee, rating, paid_jobs }) => ({ marketplace_fee, rating, paid_jobs }))(
        found.services![0] as unknown as Record<string, unknown>,
      ),
      { marketplace_fee: "$0.01 of the price (5%)", rating: "not rated yet", paid_jobs: "none yet" },
    );
    // A search reads the description: no service has "poem" in its name.
    const byDescription = await runMarketTool(client, agentId, "market_find", { query: "poems" });
    assert.deepEqual(byDescription.services?.map((entry) => entry.name), ["Haiku Writer"]);
    const hiring = runMarketTool(client, agentId, "market_hire", {
      service: found.services![0]!.id,
      request: "A haiku about my grandmother's garden.",
    });
    await review("Hire Haiku Writer");
    await untilText("wants to hire");
    await untilText("Network fees");
    const pending = await wallet.call("approvals.list", {});
    assert.ok(pending.ok);
    const quoteId = (pending.result as { approvals: ApprovalView[] }).approvals[0]!.id;
    const saved = await wallet.call("approvals.get", { approvalId: quoteId });
    assert.ok(saved.ok);
    const firstQuote = (saved.result as { approval: ApprovalView }).approval;
    const networkFee = firstQuote.networkFees!;
    const shownFee = await js<string>(`return [...document.querySelectorAll(".market-approval dt")].find(row => row.innerText === "Network fees").nextElementSibling.innerText;`);
    assert.equal(networkFee.lamports, "30000");
    assert.equal(networkFee.quotedUsd, "0.003");
    assert.equal(shownFee, "less than $0.01");
    console.log("Network fees", networkFee.lamports, "lamports, USD", networkFee.quotedUsd, shownFee);
    await untilText("Marketplace share, up to 5% of the price");
    await capture("live-2-approval");
    await clickText("Approve", ".market-approvals");
    const hired = await hiring;
    assert.equal(hired.ok, true, hired.message);

    // The house provider delivers. Notifications names the delivery,
    // and one click shows it, already open.
    await untilText("Haiku Writer is ready", 150_000);
    await lookAtIt();
    await untilText("Approve and pay $0.20");
    await untilText("grandmother's garden");
    await capture("live-3-delivered");
    await clickText("Approve and pay $0.20", ".market-jobs");
    await untilText("Done. The total price was $0.20.", 20_000);
    // Stars are paid for: the chosen score gets the wallet's rating quote, and
    // only that quote's ID confirms it (an unquoted rating is refused).
    await untilText("Review rating cost");
    await clickText("Review rating cost", ".market-jobs");
    await untilText("5 of 5 stars for", 20_000);
    const ratingAmounts = await js<string[]>(`const box = [...document.querySelectorAll('.market-jobs [aria-label="Job review"] details')]
      .find(d => d.textContent.includes("Permanent rating rent"));
      box.querySelector("summary").click();
      return [...box.querySelectorAll("p:has([data-market-exact-amount])")].map(p => p.innerText);`);
    assert.deepEqual(ratingAmounts, ["Permanent rating rent 0.00394632 SOL", "Fee 0.000005 SOL", "In all, at most 0.00395132 SOL"]);
    await clickText("Confirm rating", ".market-jobs");
    for (let i = 0; ; i++) {
      const text = await js<string>(`return document.querySelector(".market-jobs").innerText;`);
      if (text.includes("Listing rating: 5 of 5 stars.")) break;
      assert.ok(i < 200, "the rating never showed: " + text.slice(-800));
      await wait(100);
    }
    await capture("live-4-paid");

    // The agent's own view of the same job, through the tool.
    const status = await runMarketTool(client, agentId, "market_status", { job_id: hired.job!.job_id });
    assert.equal(status.job?.status, "paid");

    // Hiring from the panel: look through what is on offer, say what is
    // wanted, one button. The agent asks every time, and the button is the
    // answer: no card asks again.
    await place("Hire");
    await untilText("Plain English Summary", 20_000);
    await untilText("Review the full quote");
    // Every service on offer says what it is and what kind of work it is.
    const rows = await js<{ name: string; summary: string; chip: string }[]>(
      `return [...document.querySelectorAll(".market-services .market-service")].map(e => ({
        name: e.querySelector("strong").innerText,
        summary: (e.querySelector(".market-service-summary") || { innerText: "" }).innerText,
        chip: (e.querySelector(".market-chip") || { innerText: "" }).innerText }));`,
    );
    assert.ok(rows.length >= 3, "the practice town has at least three services");
    for (const row of rows) {
      assert.ok(row.summary.length > 20 && !/has not said more|could not be loaded/.test(row.summary), `${row.name} says what it is`);
    }
    assert.equal(rows.find((row) => row.name === "Name Ideas")?.chip, "Marketing");
    await capture("live-4b-on-offer");
    // The service just paid for and rated says so, weighed by money in the
    // wallet: its stars with how many ratings they are, and what buyers paid it.
    const haikuRow = `[...document.querySelectorAll(".market-services .market-service")].find(e => e.querySelector("strong").innerText === "Haiku Writer")`;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (/from 1 rating/.test(await js<string>(`return ${haikuRow}.querySelector(".market-service-meta").innerText;`))) break;
      assert.ok(attempt < 99, "the paid and rated job never showed in the service's record");
      await wait(100);
    }
    assert.match(
      await js<string>(`return ${haikuRow}.querySelector(".market-service-meta").innerText;`),
      /^★ 5\.0 from 1 rating · 1 buyer paid \$0\.20 · delivers within /,
    );
    assert.doesNotMatch(await js<string>(`return document.querySelector(".market-services").innerText;`), /jobs done/);
    // Opened, it says who offers it. The marketplace's share of the price is in the quote, and behind the service's Details.
    await js(`${haikuRow}.querySelector(".market-service-side button").click(); return true;`);
    await untilText("Who offers it");
    const facts = await js<string>(`return ${haikuRow}.querySelector(".market-provider").innerText;`);
    assert.match(facts, /On the marketplace since\s+\S+ \d{4}/);
    assert.match(facts, /Paid jobs, all services\s+1 job, \$0\.20 from 1 buyer/);
    // Since revision 9 a provider's first claim starts its record of
    // turn-downs, so this one is counted, and clean so far.
    assert.match(facts, /Turned down\s+none/);
    assert.match(facts, /Disputes lost\s+none/);
    // The practice marketplace's stake: 0.01 at a hundred dollars.
    assert.match(facts, /Deposit for taking jobs\s+\$1\.00/);
    await type(".market-hire-form textarea", "A haiku about rain.");
    await untilText("Marketplace share, up to 5% of the price");
    const listed = await js<{ open: string; all: string }>(`const box=${haikuRow}.querySelector(".market-service-details");
      return { open: box.querySelector(".market-costs").innerText, all: box.querySelector("details").textContent };`);
    assert.doesNotMatch(listed.open, /marketplace fee|Seller keeps/);
    assert.match(listed.all, /Estimated marketplace fee 0\.0001 SOL/);
    assert.match(listed.all, /Seller keeps after fees, estimated 0\.0019 SOL/);
    const haikuBox = await js<{ x: number; y: number; width: number; height: number }>(`const e=${haikuRow}; e.scrollIntoView({block:"start"});
      const r=e.getBoundingClientRect(); return {x:Math.max(0,Math.floor(r.x)-10), y:Math.max(0,Math.floor(r.y)-10), width:Math.ceil(r.width)+20, height:Math.min(Math.ceil(r.height)+20, 960)};`);
    await wait(250);
    writeFileSync(join(captures, "live-4b2-who-offers-it.png"), (await page.capturePage(haikuBox)).toPNG());
    await js(`document.documentElement.classList.toggle("theme-dark");`);
    await wait(250);
    writeFileSync(join(captures, "live-4b3-who-offers-it-other-theme.png"), (await page.capturePage(haikuBox)).toPNG());
    await js(`document.documentElement.classList.toggle("theme-dark");`);
    await js(`${haikuRow}.querySelector(".market-service-side button").click(); return true;`);
    await wait(250);
    const narrowTo = async (words: string, name: string): Promise<void> => {
      await type(".market-search input", words);
      for (let attempt = 0; attempt < 80; attempt += 1) {
        const names = await js<string[]>(`return [...document.querySelectorAll(".market-services .market-service strong")].map(e => e.innerText);`);
        if (names.length === 1 && names[0] === name) return;
        await wait(100);
      }
      assert.fail(`searching for "${words}" never narrowed what is on offer to ${name}`);
    };
    // A word that is only in a description, then one that is only in what a service asks for.
    await narrowTo("poem", "Haiku Writer");
    await narrowTo("feeling", "Name Ideas");
    await narrowTo("summary", "Plain English Summary");
    await clickText("Hire", ".market-services");
    const said = await js<string>(`return document.querySelector(".market-service-details").innerText;`);
    assert.match(said, /A short, plain summary of the text you send\./);
    assert.match(said, /Send with your request\s+2 inputs\s+The text to sum up\s+How long the summary should be/);
    assert.match(said, /What you get back\s+1 output\s+A summary in plain words/);
    assert.equal(
      await js<string>(`return document.querySelector(".market-hire-form textarea").placeholder;`),
      "Include: The text to sum up, How long the summary should be",
    );
    await type(".market-hire-form textarea", "Sum up in one line: the practice town has a baker, a tailor and a clockmaker.");
    await capture("live-4c-hire-form");
    // Whose money pays decides whose record a turn-down starts: the agent's
    // own money when it covers the job, the balance otherwise.
    const balanceNow = async (): Promise<string> => {
      const read = await wallet.call("overview", {});
      assert.ok(read.ok);
      return (read.result as { main: { balance: { lamports: string } } }).main.balance.lamports;
    };
    const balanceBeforeHire = await balanceNow();
    const heldQuote = await confirmForm("Hire", 50, "$2.03");
    await untilText("Jobs your agents are paying for", 20_000);
    assert.equal(await js<number>(`return document.querySelectorAll(".market-approval").length;`), 0, "hiring from the panel raised a second question");
    await place("Notifications");
    await untilText("Plain English Summary is ready", 150_000);
    await lookAtIt();
    assert.equal(await balanceNow(), balanceBeforeHire, "the agent's own money paid for the hire");
    await capture("live-4d-second-delivery");

    // On practice money a note can reach the provider, so asking for changes is offered.
    assert.equal(
      await js<boolean>(`return [...document.querySelectorAll(".market-jobs .market-actions button")].some(b => b.innerText.trim() === "Ask for changes");`),
      true,
      "asking for changes is offered where it works",
    );

    // Turning a delivery down: the screen says what happens to the price
    // before anything is done, and the job then waits for the provider's
    // dispute (revision 9). It is the first turn-down of the agent's own
    // money, so it starts that money's marketplace record, whose cost the
    // wallet names before the yes.
    await clickText("Turn it down", ".market-jobs");
    await untilText("The provider has 72 hours to dispute the turn-down.");
    assert.match(
      await js<string>(`return document.querySelector(".market-warn-box").innerText;`),
      /Your first turn-down also starts your marketplace record, which costs \$\d+\.\d\d once and does not come back\./,
    );
    await type(".market-jobs textarea", "The delivery omits the requested opening line.");
    await clickText("Yes, turn it down", ".market-jobs");
    await untilText("turned down", 30_000);
    await untilText("If nobody disputes it, the price comes back then.");
    await capture("live-4e-turned-down");
    const held = await wallet.call("jobs.list", { role: "buying" });
    assert.ok(held.ok);
    type Held = {
      title: string;
      status: string;
      reviewEndsAt: number | null;
      turnDown: { disputable: boolean; disputeEndsAt: number | null; ifNobodyActs: string; bond: { lamports: string } | null } | null;
    };
    const heldJobs = (held.result as { jobs: Held[] }).jobs;
    const frozen = heldJobs.find((entry) => entry.title === "Plain English Summary");
    assert.equal(frozen?.status, "in_review");
    assert.ok((frozen?.reviewEndsAt ?? 0) > Date.now(), "a turned-down job says when its clock ends");
    // The provider may dispute it for 72 hours, for a bond of 10% of the
    // price and at least 0.01 SOL; nobody acting refunds the buyer.
    assert.equal(frozen?.turnDown?.disputable, true);
    assert.equal(frozen?.turnDown?.ifNobodyActs, "buyer_refunded");
    assert.equal(frozen?.turnDown?.bond?.lamports, "10000000");
    assert.ok((frozen?.turnDown?.disputeEndsAt ?? 0) > Date.now() + 60 * 3_600_000, "the provider has about 72 hours to dispute");

    // A request: the agent asks the whole marketplace through its chat tool.
    // It may not spend on its own, so the person sees a card for it: a
    // request, public, with its whole cost.
    const asking = runMarketTool(client, agentId, "market_post", {
      request: "Write one friendly line welcoming a new baker to the street.",
      reward_usd: 0.3,
    });
    await review("Post a request");
    await untilText("wants to post a request");
    await untilText("Anyone can read a request.");
    const pendingPost = await wallet.call("approvals.list", {});
    assert.ok(pendingPost.ok);
    const post = (pendingPost.result as { approvals: ApprovalView[] }).approvals;
    assert.equal(post.length, 1);
    const requestQuote = post[0]!;
    await capture("live-4f-request-approval");
    await clickText("Approve", ".market-approvals");
    const asked = await asking;
    assert.equal(asked.ok, true, asked.message);
    assert.ok(asked.job && "posted_request" in asked.job);
    assert.equal(asked.job.posted_request, "Write one friendly line welcoming a new baker to the street");
    // A house provider of the practice town, which nobody hired, takes it and
    // delivers. It is named by its first words and paid like a hire.
    await untilText("Delivered: Write one friendly line welcoming a new baker to the street", 150_000);
    await lookAtIt();
    await untilText("Approve and pay $0.30");
    await capture("live-4g-request-delivered");
    // The agent's own money paid for this one too, and its record is started:
    // turning this down would not cost that again, and the screen does not say it would.
    assert.equal(await balanceNow(), balanceBeforeHire, "the agent's own money paid for its request");
    const baker = `[...document.querySelectorAll(".market-jobs .market-job")].find(e=>e.innerText.includes("new baker"))`;
    await clickJobDecision(baker, "Turn it down");
    await untilText("Whoever did it has 72 hours to dispute the turn-down.");
    assert.doesNotMatch(await js<string>(`return ${baker}.querySelector(".market-warn-box").innerText;`), /marketplace record/);
    await js(`[...${baker}.querySelectorAll("button")].find(b=>b.innerText.trim()==="Never mind").click(); return true;`);
    await untilText("Approve and pay $0.30");
    await clickText("Approve and pay $0.30", ".market-jobs");
    await untilText("Done. $0.30 was paid for it.", 20_000);
    const askedStatus = await runMarketTool(client, agentId, "market_status", { job_id: asked.job!.job_id });
    assert.equal(askedStatus.job?.status, "paid");

    // The person posts a request from Hire, from the balance: one button.
    await place("Hire");
    await clickText("Post a request", ".market-hire-top");
    await type(".market-post textarea", "A two-line poem about the clock tower in the square.");
    await type(".market-post .market-dollar input", "0.40");
    await untilText("These figures hold until");
    await capture("live-4h-post-form");
    await confirmForm("Post", 40, "$1.85");
    await untilText("Jobs your agents are paying for", 20_000);
    await place("Notifications");
    await untilText("Delivered: A two-line poem about the clock tower in the square", 150_000);
    await lookAtIt();
    await untilText("Approve and pay $0.40");
    await capture("live-4i-posted-delivered");
    // Turned down: held while whoever did it may dispute. It goes on their
    // record, and as the balance's first turn-down it starts the balance's
    // own record, whose cost the wallet names before the yes.
    const tower = `[...document.querySelectorAll(".market-jobs .market-job")].find(e=>e.innerText.includes("clock tower"))`;
    await clickJobDecision(tower, "Turn it down");
    await untilText("Whoever did it has 72 hours to dispute the turn-down.");
    const warned = await js<string>(`return document.querySelector(".market-warn-box").innerText;`);
    assert.match(warned, /The turn-down also goes on their record\./);
    assert.match(warned, /Your first turn-down also starts your marketplace record, which costs \$\d+\.\d\d once and does not come back\./);
    await type(".market-jobs textarea", "The delivery omits the requested opening line.");
    await clickText("Yes, turn it down", ".market-jobs");
    await untilText("If nobody disputes it, the reward comes back then.", 30_000);
    await capture("live-4j-request-turned-down");

    // Too small for anyone in the practice town to take: it waits, and
    // cancelling it before anyone does brings the reward back.
    await place("Hire");
    await clickText("Post a request", ".market-hire-top");
    await type(".market-post textarea", "Ten names for a garden cafe.");
    await type(".market-post .market-dollar input", "0.05");
    await confirmForm("Post", 5, "$1.37");
    await untilText("Waiting for someone to take it.", 90_000);
    const cafe = `[...document.querySelectorAll(".market-jobs .market-job")].find(e=>e.innerText.includes("garden cafe"))`;
    // Posted from the panel, it is already open in Jobs.
    await js(`const row=${cafe}; if(!row.classList.contains("open")) row.querySelector(".market-job-row").click(); return true;`);
    await untilText("Cancel and get the reward back");
    // The balance's record was started by the turn-down above: cancelling
    // does not cost that again, and the screen does not say it would.
    assert.doesNotMatch(await js<string>(`return ${cafe}.innerText;`), /marketplace record/);
    // The row is read once more right after the post. Until then its buttons are off, as they are for a person.
    await clickJobDecision(cafe, "Cancel and get the reward back");
    await clickText("Cancel job", ".overlay");
    await untilText("Cancelled. The reward came back.", 30_000);
    await capture("live-4k-request-cancelled");
    const requests = await wallet.call("jobs.list", { role: "buying" });
    assert.ok(requests.ok);
    const purchases = (requests.result as { jobs: JobView[] }).jobs;
    const posted = purchases.filter((entry) => entry.kind === "request");
    assert.deepEqual(
      posted.map((entry) => [entry.title, entry.status]),
      [
        ["Ten names for a garden cafe", "refunded"],
        ["A two-line poem about the clock tower in the square", "in_review"],
        ["Write one friendly line welcoming a new baker to the street", "paid"],
      ],
    );

    // Earns: one switch on the agent's own line. The worker loop registers,
    // takes the practice town's public job, delivers it and is paid. With
    // nothing on offer yet, the place to name a service opens by itself.
    await place("Home");
    await js(`document.querySelector('input[aria-label="Take jobs while idle"]').click();`);
    await approveSeller("live-5a-earning-needs-approval");
    await untilText("Looking for jobs", 30_000).catch(() => untilText("Working on a job", 5_000));
    await capture("live-5-earning");
    await clickText("Done", ".market-agents");
    await place("Jobs");
    await js(`[...document.querySelectorAll('.market-tabs button')].find(b=>b.innerText.startsWith('Working on')).click();`);
    await untilText("Your agent earned $0.11", 300_000);
    await capture("live-6-earned");
    // Home adds it up. (The practice town keeps hiring, so it may be more than one job by now.)
    await place("Home");
    let line = "";
    for (let attempt = 0; attempt < 300; attempt += 1) {
      line = await js<string>(`return document.querySelector(".market-agents .market-agent-main").innerText;`);
      if (/earned \$(?!0\.00)/.test(line)) break;
      await wait(100);
    }
    assert.match(line, /earned \$\d+\.\d\d/);
    assert.doesNotMatch(line, /earned \$0\.00/);
    await capture("live-6b-home-after-earning");

    const overview = await wallet.call("overview", {});
    assert.ok(overview.ok);
    const balances = overview.result as WalletOverview;
    const agent = balances.agents.find(entry => entry.id === agentId);
    assert.ok(agent);
    assert.equal(balances.solUsd, 100);
    // Read each paid price independently of the spending total. The held hire
    // and the requests paid from the main balance must stay out of that total.
    const own = purchases.filter(job => job.agentId === agentId);
    const paidPrices = own.filter(job => job.status === "paid");
    assert.equal(paidPrices.length, 2);
    assert.equal(paidPrices.find(job => job.id === hired.job!.job_id)?.price.lamports, "2000000");
    assert.equal(paidPrices.find(job => job.id === asked.job!.job_id)?.price.lamports, "3000000");
    assert.equal(own.find(job => job.title === "Plain English Summary" && job.status === "in_review")?.price.lamports, "5000000");
    const prices = paidPrices.reduce((sum, job) => sum + BigInt(job.price.lamports), 0n);
    assert.equal(prices, 5_000_000n);
    const activity = async (): Promise<ActivityView[]> => {
      const result = await wallet.call("activity.list", { limit: 100 });
      assert.ok(result.ok);
      return (result.result as { activity: ActivityView[] }).activity.filter(row => row.agentId === agentId);
    };
    const priorActivity = await activity();
    const stars = priorActivity.filter(row => row.jobId === hired.job!.job_id && row.text === "Paid for the stars on Haiku Writer.");
    assert.equal(stars.length, 1);
    assert.ok(stars[0]!.signature);
    assert.equal(stars[0]!.amount?.lamports, String(ratingRent + fee));
    const spending = prices + ratingRent + fee;
    assert.equal(spending, 8_951_320n);
    assert.equal(BigInt(agent.spent.lamports), spending);
    assert.equal(agent.spent.usdCents, 89.51);
    assert.match(line, /\bspent \$0\.90\b/);
    console.log("Spending in lamports", String(prices), "+", String(ratingRent), "+", String(fee), "=", String(spending), "shown as $0.90");
    assert.ok(agent.earned.usdCents !== null && agent.earned.usdCents > 0);
    assert.ok(agent.earn.jobsDone >= 1);

    // Read the remaining allowance at a known cap without triggering a refill.
    // The dropdown then sets the actual cap and target. Practice prices are fixed at $100/SOL.
    const budgetProbe = await wallet.call("agents.setPolicy", { agentId, policy: {
      askAboveCents: 0, refill: { enabled: true, topUpToCents: 0, perDayCents: 2001 },
    } });
    assert.ok(budgetProbe.ok);
    const beforeTopUp = await wallet.earnQuote({ agentId });
    assert.ok(beforeTopUp.ok);
    // The chosen cap is one cent below the probe. Its cost includes the fee.
    const capRoom = BigInt(beforeTopUp.quote.dailyRemaining.lamports) - cent;
    const shortfall = 2000n * cent - BigInt(beforeTopUp.quote.agentBalance.lamports);
    assert.ok(shortfall > 0n && capRoom > fee);
    const spendable = capRoom - fee;
    const expectedTransfer = shortfall < spendable ? shortfall : spendable;
    // One choice sets what the agent may spend on its own each day.
    await js(`const select=document.querySelector(".market-agents .market-select");
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'2000');
      select.dispatchEvent(new Event('change',{bubbles:true})); return true;`);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const chosen = await js<string>(`return document.querySelector(".market-agents .market-select").selectedOptions[0].innerText;`);
      if (/Spends up to \$20 a day on its own/.test(chosen)) break;
      assert.ok(attempt < 99, `the budget never showed as chosen: ${chosen}`);
      await wait(100);
    }
    // A payment or returned deposit can land alongside the top-up.
    // Verify the target and the actual amount the wallet says it can spend.
    await untilText("Topped up My assistant.");
    const funded = await wallet.call("overview", {});
    assert.ok(funded.ok);
    const assistantFunds = (funded.result as { agents: { id: string; balance: { usdCents: number } }[] }).agents.find(entry => entry.id === agentId);
    assert.ok(assistantFunds && assistantFunds.balance.usdCents > 0);
    const refills = (await activity()).filter(row => row.text === "Topped up My assistant.");
    assert.equal(refills.length, 1);
    const refill = refills[0]!;
    assert.ok(refill.signature && refill.amount);
    const history = await wallet.call("wallet.moneyHistory", { limit: 100 });
    assert.ok(history.ok);
    const historyRows = (history.result as { rows: HistoryRow[] }).rows;
    const ratings = historyRows.filter(row => row.kind === "rating" && row.jobId === hired.job!.job_id);
    assert.equal(ratings.length, 1);
    const rating = ratings[0]!;
    assert.equal(rating.signature, stars[0]!.signature);
    assert.equal(rating.account, agent.address);
    assert.equal(rating.failed, false);
    assert.equal(BigInt(rating.payerFee), fee);
    assert.equal(-BigInt(rating.delta) - fee, ratingRent);

    // Reconcile both sides of this receipt. Balance differences can include
    // unrelated worker earnings or a deposit returned during the transfer.
    const transfer = historyRows.filter(row => row.signature === refill.signature);
    assert.equal(transfer.length, 2);
    const debit = transfer.find(row => row.account === balances.main.address);
    const credit = transfer.find(row => row.account === agent.address);
    assert.ok(debit && credit && !debit.failed && !credit.failed);
    const gross = -BigInt(debit.delta);
    const net = BigInt(credit.delta);
    assert.equal(BigInt(debit.payerFee), fee);
    assert.equal(BigInt(credit.payerFee), 0n);
    assert.equal(gross, BigInt(refill.amount.lamports));
    assert.equal(gross - net, fee);
    assert.equal(net, expectedTransfer);
    assert.ok(net <= shortfall && gross <= capRoom);
    const afterTopUp = await wallet.earnQuote({ agentId });
    assert.ok(afterTopUp.ok);
    // job-money.ts counts the larger of funding and purchases against the
    // day. Unlike settled spending, a purchase reserves its whole quoted
    // cost, including deposits, and a held hire still counts.
    const reserved = [firstQuote, heldQuote, requestQuote].reduce((sum, quote) => {
      assert.equal(quote.agentId, agentId);
      assert.ok(quote.total && own.some(job => job.id === quote.jobId));
      return sum + BigInt(quote.total.lamports);
    }, ratingRent + fee);
    const priorFunding = priorActivity.filter(row => row.text === "Approved funding for My assistant to earn."
      || row.text === "Set money aside so My assistant can earn.").reduce((sum, row) => {
        assert.ok(row.signature && row.amount);
        return sum + BigInt(row.amount.lamports);
      }, 0n);
    const used = (funding: bigint) => funding > reserved ? funding : reserved;
    const remaining = capRoom + used(priorFunding) - used(priorFunding + gross);
    console.log("One rating receipt matched. Top-up in lamports", { gross, fee, net, shortfall, capRoom, reserved, priorFunding, remaining });
    assert.equal(BigInt(afterTopUp.quote.dailyRemaining.lamports), remaining);
    await untilText(formatUsd(assistantFunds.balance.usdCents) + " to spend", 20_000);
    // One click makes another agent, ready to be named.
    await clickText("Add an agent", "section[aria-labelledby=market-agents-title] .market-section-head");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await js<boolean>(`return !!document.querySelector(".market-agent-rename");`)) break;
      assert.ok(attempt < 99, "the new agent never appeared");
      await wait(100);
    }
    await js(`const input=document.querySelector(".market-agent-rename");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Researcher');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true;`);
    await untilText("Researcher");
    await capture("live-7-budget-and-second-agent");
    const after = await wallet.call("overview", {});
    assert.ok(after.ok);
    const agents = (after.result as { agents: { name: string; budgetCents: number; scope: string | null }[] }).agents;
    assert.deepEqual(agents.map((entry) => entry.name), ["My assistant", "Researcher"]);
    assert.equal(agents[0]!.budgetCents, 2000);
    assert.equal(agents[1]!.budgetCents, 0);
    assert.equal(agents[1]!.scope, null);

    // New words for a service on offer: before Save the line says what they cost, the wallet's own figure,
    // and Save pays exactly that. Researcher takes no job meanwhile, so nothing else moves: with a service on
    // offer it takes jobs paying at least that service's price ($0.40), and the practice town's pay $0.12.
    type Offering = {
      name: string;
      balance: { lamports: string };
      earn: { enabled: boolean; wordsCost: { lamports: string; usdCents: number | null } | null; offers: { id: string; summary: string; status: string }[] };
    };
    const researcherView = async (): Promise<Offering> => {
      const read = await wallet.call("overview", {});
      assert.ok(read.ok);
      return (read.result as { agents: Offering[] }).agents.find((entry) => entry.name === "Researcher")!;
    };
    const researcher = `[...document.querySelectorAll(".market-agent")].find(e => e.querySelector(".market-agent-title")?.innerText.trim() === "Researcher")`;
    const inResearcher = async (source: string): Promise<void> => { await js(`const row=${researcher}; ${source} return true;`); await wait(150); };
    const setField = (find: string, value: string): string => `const field=${find}; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(field,${JSON.stringify(value)});
      field.dispatchEvent(new Event('input',{bubbles:true}));`;
    const pressIn = (text: string): string => `[...row.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(text)} && !b.disabled).click();`;
    const until = async (check: () => Promise<boolean>, what: string, tries = 600): Promise<void> => {
      for (let attempt = 0; attempt < tries; attempt += 1) {
        if (await check()) return;
        await wait(100);
      }
      assert.fail(`never: ${what}`);
    };
    await inResearcher(pressIn("More"));
    await inResearcher(setField(`[...row.querySelectorAll("label.market-sr")].find(l => l.innerText === "Smallest pay").control`, "50.00"));
    await inResearcher(`row.querySelector('input[aria-label="Take jobs while idle"]').click();`);
    const named = await wallet.call("overview", {});
    assert.ok(named.ok);
    const researcherId = (named.result as { agents: { id: string; name: string }[] }).agents.find((entry) => entry.name === "Researcher")!.id;
    await approveSeller("live-7a-researcher-needs-approval");
    await until(async () => (await researcherView()).earn.enabled, "Researcher takes jobs");
    await until(() => js<boolean>(`return !!${researcher}.querySelector('input[aria-label="Service name"]');`), "the place to name a service");
    await inResearcher(setField(`row.querySelector('input[aria-label="Service name"]')`, "Line Writer"));
    await inResearcher(setField(`row.querySelector('input[aria-label="What the buyer gets"]')`, "One friendly line about anything you name."));
    await inResearcher(setField(`[...row.querySelectorAll("label.market-sr")].find(l => l.innerText === "Price of the service").control`, "0.40"));
    await inResearcher(pressIn("Offer it"));
    await approveSeller();
    await until(async () => (await researcherView()).earn.offers[0]?.status === "live", "Line Writer on offer", 1_800);
    const offering = await researcherView();
    const wordsCost = offering.earn.wordsCost;
    assert.ok(wordsCost !== null && wordsCost.usdCents !== null, "the wallet says what new words cost");
    const wordsLine = `Saving new words costs ${formatUsd(wordsCost.usdCents)} for the marketplace's safety check, and that does not come back.`;
    const summaryField = `row.querySelector('input[aria-label="What the buyer of Line Writer gets"]')`;
    const priceField = `[...row.querySelectorAll("label.market-sr")].find(l => l.innerText === "Price of Line Writer").control`;
    const shownCost = (): Promise<string> => js<string>(`const e=${researcher}.querySelector(".market-words-cost"); return e ? e.innerText : "";`);
    await until(() => js<boolean>(`return !!${researcher}.querySelector('input[aria-label="What the buyer of Line Writer gets"]');`), "Line Writer's own setting");
    assert.equal(await shownCost(), "", "nothing changed, no price");
    // A new price alone: no check to pay for, and none is named.
    await inResearcher(setField(priceField, "0.45"));
    assert.equal(await shownCost(), "");
    // The same words with spaces around them are the same words.
    await inResearcher(setField(summaryField, "  One friendly line about anything you name.  "));
    assert.equal(await shownCost(), "");
    await inResearcher(setField(summaryField, "Two friendly lines about anything you name."));
    assert.equal(await shownCost(), wordsLine);
    await capture("live-7a-new-words-cost");
    const updated = await wallet.earnQuote({ agentId: researcherId, offerId: offering.earn.offers[0]!.id,
      offer: { name: "Line Writer", summary: "Two friendly lines about anything you name.", price: { usdCents: 45 } } });
    assert.ok(updated.ok);
    const before = BigInt((await researcherView()).balance.lamports);
    await inResearcher(pressIn("Save"));
    await approveSeller();
    await until(async () => {
      const view = await researcherView();
      return view.earn.offers[0]?.summary === "Two friendly lines about anything you name." && view.earn.offers[0]?.status === "live";
    }, "the new words on offer", 1_800);
    const paid = before + BigInt(updated.quote.fromMain.lamports) - BigInt((await researcherView()).balance.lamports);
    console.log(`new words: shown ${wordsLine.match(/\$[0-9.]+/)![0]} (${wordsCost.lamports} lamports), paid ${paid} lamports`);
    assert.equal(paid, BigInt(wordsCost.lamports), "Save paid exactly the figure shown before it");
    await until(async () => (await shownCost()) === "", "the price gone once the words are saved");
    await inResearcher(pressIn("Done"));

    // Stop earning for good, behind More: refused while it takes jobs; with
    // Earns off and its last job paid, one yes brings its deposit back to its
    // own money, and its line reads as retired.
    type Retiring = {
      balance: { lamports: string };
      earn: { enabled: boolean; retired: boolean; retire: { refusal: string | null } | null; setAside: { lamports: string } };
    };
    const assistant = async (): Promise<Retiring> => {
      const read = await wallet.call("overview", {});
      assert.ok(read.ok);
      return (read.result as { agents: Retiring[] }).agents[0]!;
    };
    await clickText("More", ".market-agent");
    await clickText("Stop for good", ".market-agent-stop");
    await untilText("My assistant is still taking jobs. Switch off Earns first.");
    await capture("live-7b-stop-refused");
    await clickText("OK", ".market-agent-stop");
    // Inside the first agent's line only (a descendant selector would reach the next agent's).
    const ofAssistant = (selector: string): string => `document.querySelector(".market-agent").querySelector(${JSON.stringify(selector)})`;
    const earnsSwitch = ofAssistant('input[aria-label="Take jobs while idle"]');
    await js(`${earnsSwitch}.click(); return true;`);
    // Switching off lets a job in progress finish first; the line is busy until then.
    for (let attempt = 0; attempt < 1_800; attempt += 1) {
      if (await js<boolean>(`const s=${earnsSwitch}; return !!s && !s.checked && !s.disabled;`)) break;
      assert.ok(attempt < 1_799, "Earns never switched off");
      await wait(100);
    }
    // A job the practice town handed it may still be waiting for its pay;
    // until then the button says why.
    let earning = await assistant();
    for (let attempt = 0; earning.earn.enabled || earning.earn.retire?.refusal !== null; attempt += 1) {
      assert.ok(attempt < 180, `still refused: ${JSON.stringify(earning.earn.retire)}`);
      await wait(1_000);
      earning = await assistant();
    }
    assert.ok(BigInt(earning.earn.setAside.lamports) > 0n, "no deposit to bring back");
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const ready = await js<boolean>(`return [...document.querySelectorAll(".market-agent-stop button")].some(b=>b.innerText.trim()==="Stop for good" && !b.disabled);`);
      if (ready) break;
      assert.ok(attempt < 99, "the button never came back");
      await wait(100);
    }
    await clickText("Stop for good", ".market-agent-stop");
    await untilText("deposit comes back to its own money.");
    await capture("live-7c-stop-confirm");
    await clickText("Yes, stop for good", ".market-agent-stop");
    await untilText("My assistant stopped earning for good. Its deposit came back to its own money.", 150_000);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (await js<boolean>(`return ${ofAssistant(".market-agent-retired")}?.innerText === "Retired";`)) break;
      assert.ok(attempt < 99, "the line never read as retired");
      await wait(100);
    }
    assert.equal(await js<boolean>(`return !!${ofAssistant('input[aria-label="Take jobs while idle"]')};`), false);
    const retired = await assistant();
    assert.equal(retired.earn.retired, true);
    assert.equal(retired.earn.setAside.lamports, "0");
    // The deposit is its own money again, less the fees of the steps that
    // retired it (the wallet's own test holds this to the lamport).
    const deposit = BigInt(earning.earn.setAside.lamports);
    const back = BigInt(retired.balance.lamports) - BigInt(earning.balance.lamports);
    console.log(`stop for good: deposit ${deposit}, its money went up by ${back}`);
    assert.ok(back <= deposit && back >= deposit - 15_000n, `deposit ${deposit}, came back ${back}`);
    await clickText("Done", ".market-agents");
    await capture("live-7d-retired");

    // The backup, on real money that never leaves this computer: a fresh,
    // empty balance and a Solana connection that answers nothing. The two
    // system dialogs are answered here, since nobody is at the screen.
    const backupFile = join(mkdtempSync(join(tmpdir(), "agenc-market-live-backup-")), "AgenC Market backup.agencbackup");
    dialog.showSaveDialog = (async () => ({ canceled: false, filePath: backupFile })) as unknown as typeof dialog.showSaveDialog;
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [backupFile] })) as unknown as typeof dialog.showOpenDialog;
    const passwordFields = ".market-backup .market-sheet input[type=password]";
    await clickText("Real money", ".market-mode");
    await untilText("Not backed up yet", 60_000);
    await untilText("The network cannot be reached");
    await capture("live-8-real-money");
    await clickText("Back up now", ".market-backup");
    await js(`const [a,b]=document.querySelectorAll(${JSON.stringify(passwordFields)});
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      set.call(a,'correct horse battery'); a.dispatchEvent(new Event('input',{bubbles:true}));
      set.call(b,'correct horse battery'); b.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
    await clickText("Choose where to save it", ".market-backup");
    await untilText("Saved.", 30_000);
    assert.ok(existsSync(backupFile), "the backup file was not written");
    await capture("live-9-backup-saved");
    await clickText("Done", ".market-backup");
    await untilText("Backed up");
    const realBefore = await wallet.call("overview", {});
    assert.ok(realBefore.ok);
    const realMain = (realBefore.result as { main: { address: string } }).main.address;

    // An agent added afterwards is not in that file.
    await clickText("Add an agent", "section[aria-labelledby=market-agents-title] .market-section-head");
    await untilText("Your backup is out of date", 20_000);
    await js(`const input=document.querySelector(".market-agent-rename"); if(input) input.blur(); return true;`);

    // Restoring: a wrong password is refused in place, with nothing stopped.
    await clickText("Restore", ".market-backup");
    await clickText("Choose the backup file", ".market-backup");
    await untilText("Restoring replaces the balance and the agents on this computer", 20_000);
    await type(passwordFields, "not the password");
    await clickText("Replace what is here", ".market-backup");
    await untilText("That password does not open this backup.", 30_000);
    assert.equal(wallet.state.status, "ready");
    await capture("live-10-wrong-password");
    // The right one puts the backup back: one agent again, the same balance.
    await type(passwordFields, "correct horse battery");
    await clickText("Replace what is here", ".market-backup");
    await untilText("Restored. Your balance and agents are the ones from your backup of", 90_000);
    await untilText("Your balance", 60_000);
    await untilText("Backed up", 20_000);
    await capture("live-11-restored");
    const realAfter = await wallet.call("overview", {});
    assert.ok(realAfter.ok);
    const restoredOverview = realAfter.result as { main: { address: string }; agents: unknown[]; backup: { upToDate: boolean } };
    assert.equal(restoredOverview.main.address, realMain);
    assert.equal(restoredOverview.agents.length, 1);
    assert.equal(restoredOverview.backup.upToDate, true);

    assert.deepEqual(errors, [], "the page logged errors");
    console.log(`Market live check passed. Captures: ${captures}`);
  } catch (error) {
    exitCode = 1;
    console.error(error instanceof Error ? error.stack : error);
    if (errors.length > 0) console.error("Page errors:", errors.join("\n"));
    if (log.length > 0) console.error("Wallet log (last lines):\n" + log.slice(-15).join("\n"));
    try {
      if (window !== null) writeFileSync(join(captures, "live-failure.png"), (await window.webContents.capturePage()).toPNG());
    } catch {
      // The capture is a convenience.
    }
    console.error(`Captures: ${captures}`);
  } finally {
    clearTimeout(deadline);
    await host?.stop().catch(() => undefined);
    app.exit(exitCode);
  }
});
