// Visual and behaviour check of the Market panel against the browser mock.
// Start the preview first:  npm run dev:market-preview
// Then:                     npm run test:market-preview
//
// It walks the whole trip a person takes (open Market, give an agent money,
// add agents, look through what is on offer, read what a service says about
// itself and hire it from the panel, read the delivery, pay, rate, answer an
// agent's request from a chat, turn a delivery down, let an agent earn and
// dispute a buyer's turn-down of its work, add money, back the money up and
// restore it, page through a busy marketplace) and
// fails if a step is missing, if the page logs an error, or if any wording a
// non-technical person should never see appears on screen.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs/promises');
const { mkdtempSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');

const profile = mkdtempSync(join(tmpdir(), 'agenc-market-check-'));
app.setPath('userData', profile);
// Software rendering: this check must not touch a GPU.
app.disableHardwareAcceleration();
const captures = process.env.AGENC_MARKET_CAPTURES || mkdtempSync(join(tmpdir(), 'agenc-market-design-'));
const origin = process.env.AGENC_MARKET_PREVIEW_URL || 'http://127.0.0.1:5197';
const timeline = process.env.AGENC_DESKTOP_TIMELINE === '1';
// market.ts and readGate.ts schedule the open panel and the sidebar independently.
// Allow one idle read plus local scheduling time per observation, never a second poll.
const idleReadMs = 20_000;
const slackMs = 2_500;
const retryMs = 10_000;
const businessOnly = process.env.AGENC_MARKET_BUSINESS_ONLY === '1';
// Four paced reads span the two inbox loads, worker setup and handoff.
// The full walk adds nine hire, notification and review reads, four request
// updates, six seller and dispute updates, one final job credit, four offline and restored states,
// and four suspension, settings and sale updates. Panel and badge waits overlap.
// Budget separately for clicks and captures. Each observation still has its own bound.
const walkMs = businessOnly ? 90_000 + 4 * idleReadMs : 190_000 + 32 * idleReadMs + 2 * retryMs;
const deadline = setTimeout(() => { console.error('Market preview check timed out'); app.exit(1); }, walkMs);

/** Words that belong to the machinery, not to the person using it. */
const FORBIDDEN = /\b(escrow|lamports?|blockchain|on-chain|signature|transaction|rpc|pda|mainnet|devnet|keypair|private key|smart contract|token account|(?:the|this|your) wallet)\b/i;

/** An address that is nobody's here: Market refuses to send money to one of the person's own. */
const OUTSIDE_ADDRESS = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
/** Where Market may name SOL: money coming in, exact amounts and price inputs, and the choice of currency. */
const SOL_PLACES = '.market-add, .market-agent-address, [data-market-exact-amount], .market-seller-native, [aria-label="Currency"], .market-dropdown [role=listbox]';
/** A dispute keeps the wallet's exact shortfall, so the person knows what to add. */
const DISPUTE_SHORTFALL = /^Disputing this turn-down needs [\d.]+ SOL: the bond of [\d.]+ SOL, a deposit of [\d.]+ SOL that comes back, and network fees\. Add at least [\d.]+ SOL and try again\. Nothing changed\.$/;
/** The sentences that explain SOL beside USDC. A new one is added here on purpose. */
const SOL_SENTENCES = [
  'Fees and rent use SOL.',
  'SOL uses the dollar value. USDC uses the same number in USDC.',
  'Keep a little SOL for fees and rent when you hire with USDC.',
  'USDC jobs need a little SOL for fees and rent.',
  'Keep a little SOL for network fees and rent. The claim deposit is in USDC.',
];

app.whenReady().then(async () => {
  let window;
  let exitCode = 0;
  const errors = [];
  try {
    await fs.mkdir(captures, { recursive: true });
    window = new BrowserWindow({ width: 1180, height: 900, show: false, title: 'AgenC · Market check',
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, offscreen: true } });
    window.webContents.on('console-message', (_event, level, message) => { if (level >= 3 && !/agenc-media:.*Content Security Policy|^ Note that 'script-src' was not explicitly set/.test(message)) errors.push(message); });
    window.webContents.session.webRequest.onBeforeRequest((request, respond) => {
      const url = new URL(request.url);
      const local = `${url.protocol}//${url.host}` === origin || (url.protocol === 'ws:' && url.host === new URL(origin).host);
      respond({ cancel: !local && !['data:', 'blob:'].includes(url.protocol) });
    });
    const js = source => window.webContents.executeJavaScript(`(()=>{${source}})()`, true).catch(cause => { throw new Error(`Preview step failed: ${source}`, { cause }); });
    const wait = (ms = 300) => new Promise(resolve => setTimeout(resolve, ms));
    // Observe without requesting data. Leave the wallet's timers and event gates alone.
    const observe = async (label, ready, limit = idleReadMs + slackMs) => {
      const start = performance.now();
      while (performance.now() - start < limit) {
        if (await ready()) {
          console.log(`Observed ${label} after ${Math.round(performance.now() - start)} ms`);
          return;
        }
        await wait(100);
      }
      throw new Error(`Missing ${label} within ${limit} ms`);
    };
    const panelText = (text, selector = '.market-workspace') => observe('panel: ' + text, () =>
      js(`return document.querySelector(${JSON.stringify(selector)})?.innerText.includes(${JSON.stringify(text)});`));
    const until = async (selector, timeoutMs = 10000) => {
      for (let i = 0; i < timeoutMs / 100; i++) {
        if (await js(`return !!document.querySelector(${JSON.stringify(selector)});`)) return;
        await wait(100);
      }
      throw new Error(`Missing ${selector}`);
    };
    const gone = async (selector, timeoutMs = 10000) => {
      for (let i = 0; i < timeoutMs / 100; i++) {
        if (!(await js(`return !!document.querySelector(${JSON.stringify(selector)});`))) return;
        await wait(100);
      }
      throw new Error(`Still there: ${selector}`);
    };
    const untilText = async (text, timeoutMs = 12000) => {
      for (let i = 0; i < timeoutMs / 100; i++) {
        if (await js(`return document.body.innerText.includes(${JSON.stringify(text)});`)) return;
        await wait(100);
      }
      throw new Error(`Never showed: ${text}`);
    };
    const payment = async (scope, pattern) => {
      const selector = scope + ' .market-purchase-decision:not(:disabled)';
      await until(selector);
      const { label, title, name, exact } = await js(`const b = document.querySelector(${JSON.stringify(selector)});
        return { label: b.innerText.trim(), title: b.title, name: b.getAttribute('aria-label'), exact: b.hasAttribute('data-market-exact-amount') };`);
      assert.match(label, pattern);
      assert.equal(exact, false);
      assert.equal(name, title);
      assert.equal(title.startsWith(label), true);
      assert.match(title.slice(label.length), /^ \([\d.]+ SOL\)$/);
      return label;
    };
    const clickHire = async () => clickText(await payment('.market-hire-form', /^Hire for \$[\d,]+\.\d\d in all from \S.*$/), '.market-hire-form');
    const clickApproval = async scope => clickText(await payment(scope, /^Approve \$[\d,]+\.\d\d from \S.*$/), scope);
    const postLabel = () => payment('.market-post', /^Post for \$[\d,]+\.\d\d in all from your main balance$/);
    // "Waiting for you" shows one row per item; a person presses Review (or Details) to see the card that asks.
    // It waits a moment for a row that is on its way.
    const review = async () => {
      await place('Notifications');
      for (let i = 0; i < 30; i++) {
        const opened = await js(`document.querySelector('.market-needs .market-wait-all[aria-expanded="false"]')?.click();
          const closed = [...document.querySelectorAll('.market-needs .market-wait-more[aria-expanded="false"]')];
          closed.forEach(b => b.click()); return closed.length > 0;`);
        if (opened) return;
        await wait(100);
      }
    };
    const clickText = async (text, scope = 'body') => {
      if (/^(Hire|Post) for /.test(text)) await untilText(text);
      // A card that just appeared, or the next one after an answer, takes no answer for a moment (useCardGuard).
      let ok = false;
      for (let i = 0; i < 20 && !ok; i++) {
        if (i > 0) await wait(100);
        ok = await js(`const root=document.querySelector(${JSON.stringify(scope)}); if(!root) return false;
        const e=[...root.querySelectorAll('button')].find(b=>(b.innerText.trim()===${JSON.stringify(text)} || b.getAttribute('aria-label')===${JSON.stringify(text)}) && !b.disabled && b.offsetParent!==null);
        if(!e) return false; e.click(); return true;`);
      }
      assert.ok(ok, `no enabled button "${text}" in ${scope}`);
      await wait();
    };
    /** Jobs goes to its job by itself then, and takes no press for a moment (CARD_SETTLE_MS in market/parts.tsx). */
    const lookAtIt = async () => {
      await clickText('Look at it', '.market-needs');
      await wait(800);
    };
    /** A job's button is on once its cost is read. After the list has moved it takes no press for a moment (useCardGuard). */
    const clickJobDecision = async (row, label) => {
      const press = act => js(`const button = [...${row}.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(label)} && !b.disabled);
        if (!button) return false; ${act} return true;`);
      for (let i = 0; i < 100; i++) {
        if (await press('')) {
          await wait(800);
          if (await press('button.click();')) return;
        }
        await wait(100);
      }
      throw new Error(`No available "${label}" decision on this job.`);
    };
    /** Type into a field the way React hears it. */
    const type = async (selector, value) => {
      const ok = await js(`const e=document.querySelector(${JSON.stringify(selector)}); if(!e) return false;
        const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:e.tagName==='SELECT'?HTMLSelectElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(e,${JSON.stringify(value)});
        e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true})); return true;`);
      assert.ok(ok, `no field ${selector}`);
      await wait(120);
    };
    const choiceControl = timeline ? '.market-dropdown .select-trigger' : 'select.market-select';
    const choiceText = selector => js(`const e=document.querySelector(${JSON.stringify(selector)});
      return e.selectedOptions?.[0].label ?? e.innerText.trim();`);
    const choices = async (selector, pick) => {
      if (!timeline) {
        const items = await js(`return [...document.querySelector(${JSON.stringify(selector)}).options].map(o=>({label:o.label,value:o.value}));`);
        if (pick !== undefined) {
          const item = items.find(option => option.label === pick);
          assert.ok(item, `no option "${pick}" in ${selector}`);
          await type(selector, item.value);
        }
        return items.map(option => option.label);
      }
      const toggle = () => js(`document.querySelector(${JSON.stringify(selector)}).click();`);
      await toggle();
      const menu = '.market-dropdown [role=listbox]';
      await until(menu);
      const labels = await js(`return [...document.querySelectorAll('${menu} .select-option-label')].map(e=>e.innerText);`);
      if (pick === undefined) await toggle();
      else await clickText(pick, menu);
      return labels;
    };
    const place = async name => {
      await js(`[...document.querySelectorAll('.market-nav button')].find(b=>b.innerText.trim().startsWith(${JSON.stringify(name)})).click();`);
      await wait(250);
    };
    const show = selector => js(`const e=document.querySelector(${JSON.stringify(selector)}); if(e) e.scrollIntoView({block:'center'}); return true;`);
    const top = () => js(`const p=document.querySelector('.market-workspace-panel'); if(p) p.scrollTop=0; return true;`);
    const noOverflow = async selector => assert.equal(
      await js(`const e=document.querySelector(${JSON.stringify(selector)}); return e.scrollWidth<=e.clientWidth+1;`), true, `${selector} overflows sideways`);
    const plainWords = async where => {
      const { text, funding, nativeAmounts } = await js(`
        const root = document.querySelector('.market-workspace') || document.querySelector('.market-toast') || document.body;
        const funding = [...root.querySelectorAll('.market-add, .market-agent-address, [data-market-exact-amount], .market-seller-native')]
          .filter(el => el.checkVisibility()).map(el => el.innerText).join(' ');
        const contest = root.querySelector('[aria-label="Contest submissions"]');
        // Exact native amounts are part of the owner's contest approval.
        const text = contest ? root.innerText.replace(contest.innerText, contest.innerText.replace(/\\b[0-9]+ lamports\\b/g, '')) : root.innerText;
        const nativeAmounts = [...root.querySelectorAll('[data-work-amount]')].filter(el => el.checkVisibility()).map(el => el.innerText);
        return { text, funding, nativeAmounts };`);
      // Chosen-job amounts are dollars only; the exact figure stays in data-lamports.
      for (const amount of nativeAmounts) assert.match(amount, /^(-?\$[\d,.]+|-?less than \$0\.01|Unavailable)$/, `${where}: a job amount reads ${amount}`);
      const hit = FORBIDDEN.exec(text.replace(/\b[\d,]+ lamports?\b/g, ""));
      assert.equal(hit, null, `${where}: the word "${hit && hit[0]}" is on screen`);
      // Real test 3: Market's dollars are in cents ("$3.375388" read as a price), and its times are the person's own ("2026-11-25T17:47:53.000Z").
      const visibleText = text.replace(funding, "");
      const longDollars = /\$\d[\d,]*\.\d{3,}/.exec(visibleText);
      assert.equal(longDollars, null, `${where}: an amount not in cents, ${longDollars && longDollars[0]}, is on screen`);
      // Real test 4: wallet addresses and 64-hex fingerprints in a job view's open text. They wait behind Details.
      // (A closed Details is not in innerText.)
      // A contest's owner decision names its entries exactly, on purpose.
      const jobText = await js(`return [...document.querySelectorAll('.market-job-panel')].filter(e => e.checkVisibility()).map(e =>
        [...e.querySelectorAll('[aria-label^="Contest"]')].reduce((t, c) => t.replace(c.innerText, ''), e.innerText)).join(' ');`);
      const address = [...jobText.matchAll(/(?<![\w/.:#-])(?:[1-9A-HJ-NP-Za-km-z]{32,44}|[1-9A-HJ-NP-Za-km-z]{86,90}|[0-9a-f]{64})(?![\w/.-])/g)]
        .map(m => m[0]).find(found => !funding.includes(found)) ?? null;
      assert.equal(address, null, `${where}: an address or a fingerprint, ${address}, is outside Details`);
      const utc = /\d{4}-\d\d-\d\dT\d\d:\d\d/.exec(visibleText);
      assert.equal(utc, null, `${where}: a UTC time, ${utc && utc[0]}, is on screen`);
      assert.equal(/\bat or before\b/.test(visibleText), false, `${where}: the wallet's "at or before" notice is on screen`);
      assert.equal(/—/.test(text), false, `${where}: a long dash is on screen`);
      const sol = await js(`
        const root = document.querySelector('.market-workspace') || document.querySelector('.market-toast') || document.body;
        const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), found = [];
        while (texts.nextNode()) {
          const words = texts.currentNode.data.trim(), holder = texts.currentNode.parentElement;
          // The figures a closed Details keeps stand right inside it, so it hides them while it shows itself.
          if (!/\\bSOL\\b/i.test(words) || !holder.checkVisibility() || holder.matches('details:not([open])')) continue;
          if (holder.closest(${JSON.stringify(SOL_PLACES)})) continue;
          // An agent's line gives its exact balance while no dollar price is known.
          if (holder.matches('.market-agent-main .market-muted') && !words.includes('$')) continue;
          found.push(words);
        }
        return found;`);
      assert.deepEqual(sol.filter(words => !SOL_SENTENCES.includes(words) && !DISPUTE_SHORTFALL.test(words)), [], `${where}: SOL outside the places that may name it`);
      assert.equal(await js('return document.querySelectorAll(".market-spinner").length;'), 0, `${where}: a spinner is on screen`);
    };
    /** Market waiting says so on the chat's ticker line: its phrase, and the AgenC mark before it with the chat look on. */
    const tickerSays = async (scope, text) => {
      await until(`${scope} .market-ticker .ticker-activity`);
      assert.equal(await js(`return document.querySelector(${JSON.stringify(scope)} + ' .market-ticker .ticker-activity').getAttribute('aria-label');`), text);
      assert.equal(await js(`return !!document.querySelector(${JSON.stringify(scope)} + ' .market-ticker .ticker-mark .agenc-trace');`), timeline, `${scope}: the mark only with the chat look`);
      assert.equal(await js('return document.querySelectorAll(".market-spinner").length;'), 0, `${scope}: a spinner is on screen`);
    };
    const capture = async name => {
      await wait(250);
      await plainWords(name);
      await fs.writeFile(join(captures, name + '.png'), (await window.webContents.capturePage()).toPNG());
    };
    /** One part of the screen, a little around it, so a row or an open service can be looked at on its own. */
    const captureElement = async (name, selector) => {
      await js(`const e=document.querySelector(${JSON.stringify(selector)}); if(e) e.scrollIntoView({block:'center'}); return true;`);
      await wait(300);
      await plainWords(name);
      const rect = await js(`const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
        return {x:Math.max(0,Math.floor(r.x)-10), y:Math.max(0,Math.floor(r.y)-10), width:Math.ceil(r.width)+20, height:Math.ceil(r.height)+20};`);
      await fs.writeFile(join(captures, name + '.png'), (await window.webContents.capturePage(rect)).toPNG());
    };
    /** The same part again in the light theme, then back to dark. */
    const captureElementBothThemes = async (name, selector) => {
      await captureElement(name + '-dark', selector);
      await js('document.documentElement.classList.remove("theme-dark", "theme-glass");');
      await captureElement(name + '-light', selector);
      await js('document.documentElement.classList.add("theme-dark");');
    };
    const captureThemes = async name => {
      await capture(name);
      await js('document.documentElement.classList.add("theme-glass");');
      await capture(name + '-glass');
      await js('document.documentElement.classList.remove("theme-dark", "theme-glass");');
      await capture(name + '-light');
      await js('document.documentElement.classList.add("theme-dark");');
    };
    const figure = () => js('return document.querySelector(".market-balance-figure").innerText;');
    const badge = () => js('const b=document.querySelector(".side-primary-badge"); return b?b.innerText:"";');
    const waiting = async (where, count, panelReady) => {
      const previous = count === 1 ? '' : '1';
      await Promise.all([
        observe(where + ' panel', panelReady, count === 0 ? 10_000 : idleReadMs + slackMs),
        observe(where + ' badge', async () => {
          const value = await badge();
          if (value === previous) return false;
          assert.equal(value, count === 1 ? '1' : '', where + ' sidebar count');
          return true;
        }),
      ]);
      const rows = await js('return document.querySelectorAll(".market-wait-row").length;');
      assert.equal(rows, count, where + ' Waiting for you rows');
      assert.equal(await js('return document.querySelector("#market-tab-notifications .market-count").textContent;'),
        count ? String(count) : '', where + ' Notifications badge');
      assert.equal(await badge(), rows === 0 ? '' : String(rows), `${where}: the sidebar badge counts the rows Waiting for you shows`);
    };
    // With its costs read, a payment button also says the network fee and who pays it.
    const paysNow = price => `Approve and pay ${price} · fee up to $0.01 from My assistant's own money`;
    const delivered = request => () => js(`return [...document.querySelectorAll('.market-jobs .market-job')].some(row =>
      row.innerText.includes(${JSON.stringify(request)}) && [...row.querySelectorAll('.market-actions button')].some(b => b.innerText.trim() === ${JSON.stringify(paysNow('$0.20'))}));`);
    const answered = () => js('return !document.querySelector(".market-needs");');
    const reload = () => window.loadURL(origin + '/market-preview.html?business=1');
    const business = () => require('./check-market-business.cjs')({ review, js, place, untilText, panelText, clickText, until, gone, assert, reload });
    const worker = () => require('./check-market-worker.cjs')({ review, js, place, untilText, panelText, clickText, capture, assert });
    const handoffs = () => require('./check-market-handoffs.cjs')({ js, place, until, untilText, panelText, clickText, assert, reload });

    // The standalone page supplies an in-memory Market even for the real-money screens.
    await window.loadURL(`${origin}/market-preview.html?connect=1&look=${Number(timeline)}`);
    await until('.market-balance-figure');
    if (businessOnly) {
      await business();
      await worker();
      await handoffs();
      assert.deepEqual(errors, []);
      console.log('Worker and business preview passed.');
      return;
    }
    assert.equal(await figure(), '$50.00');
    await js(`return window.agenc.marketCall('earn.offer', { agentId: 'agent_1',
      offer: { name: 'Short poems', summary: 'One short poem', price: { usdCents: 200 } } });`);
    await js(`
      const call = window.agenc.marketCall;
      window.agenc.marketCall = async (method, params) => {
        if (method === 'approvals.refresh') window.__reprice = params.approvalId;
        const answer = await call(method, params);
        if (method === 'approvals.get' && window.__reprice && answer.ok && answer.result.approval.id !== window.__reprice) {
          window.__pricedQuote = answer.result.approval.id;
          return answer;
        }
        if (!answer.ok) return answer;
        if (method === 'overview') Object.assign(answer.result, { offline: true, solUsd: null });
        if (method === 'activity.list' && answer.result.activity.length) {
          answer.result.activity[0].text = 'Money arrived in your balance. Added 0.5 SOL.';
        }
        if (method === 'jobs.list') {
          for (const job of answer.result.jobs) job.statusText = 'Waiting for your approval. The price is 0.002 SOL.';
        }
        return JSON.parse(JSON.stringify(answer, (key, value) => key === 'usdCents' ? null : value));
      };`);
    await clickText('Real money', '.market-mode');
    await until('.market-backup');
    await plainWords('first offline read');
    const offline = '.market-heading [role=status]';
    await until(offline);
    assert.equal(await js(`return document.querySelector('${offline}').innerText;`), 'Offline');
    await untilText('The network cannot be reached.');
    assert.equal(await figure(), '0.5 SOL', 'without a dollar rate the card says the amount it knows');
    assert.equal(await js('return document.querySelectorAll(".market-stats dd").length;'), 0);
    assert.equal(await js('return document.querySelector(".market-activity-text").innerText;'), 'Money arrived in your balance.');
    await captureThemes('market-offline-home');
    await clickText('Add money', '.market-balance');
    await clickText('More', '.market-agent');
    assert.equal(await js('return document.querySelector(".market-offer .market-dollar input").value;'), '', 'an unpriced existing offer gets no default price');
    assert.equal(await js("return document.querySelector('.market-add .market-muted:last-child').innerText;"),
      'Use the Solana network. Keep a little SOL for fees and rent.');
    assert.equal(await js("return document.querySelector('.market-agent-address small').innerText;"),
      "Every agent has its own. Money sent straight to this address is this agent's to spend.");
    await plainWords('both funding addresses open');
    // An allowed mention elsewhere on the same screen cannot excuse a balance in SOL.
    await js(`document.querySelector('.market-balance').append(' 0 SOL');`);
    await assert.rejects(plainWords('word check'), /SOL outside the places/);
    await js(`document.querySelector('.market-balance').lastChild.remove();`);
    await js('window.__mockMarketHire();');
    await until('.market-needs .market-approval');
    await review();
    await plainWords('unpriced approval');
    assert.equal(await js('return document.querySelector(".market-approval .market-button-primary").disabled;'), true);
    await clickText('Refresh quote', '.market-needs .market-approval');
    await until('.market-needs .market-approval .market-button-primary:not([disabled])');
    assert.equal(await js('return !!window.__pricedQuote && window.__pricedQuote !== window.__reprice;'), true);
    await place('Hire');
    await until('.market-service:not(.market-skeleton)');
    await clickText('Hire', '.market-services');
    await type('.market-hire-form textarea', 'A poem for a friend.');
    assert.equal(await js('return document.querySelector(".market-hire-form .market-button-primary").disabled;'), true);
    await plainWords('unpriced service and fee');
    await clickText('Cancel', '.market-hire-form');
    await place('Jobs');
    // Offline, the panel reads its lists later each time; the request already waits in Notifications.
    await observe('a job listed while offline', () => js('return !!document.querySelector(".market-job-row");'), 4 * idleReadMs + slackMs);
    await plainWords('unpriced job');
    await untilText('Waiting for your approval.');

    await place('Home');
    await clickText('Add money', '.market-balance');
    await clickText('Done', '.market-agent');
    await clickText('Add an agent', '.market-section-head');
    await until('.market-connect');
    const connectText = () => js(`return document.querySelector('.market-connect').innerText.replace(/\\s+/g, ' ').trim();`);
    // Gemini CLI is retired: Connect offers it no more, as the app's own list (marketConnections.ts) does.
    const connectLabels = 'Connect your agent Claude Code Codex Grok Build Antigravity CLI OpenCode Pi (unavailable) Hermes Agent (not installed) DeepSeek Harness (unavailable)';
    assert.equal(await connectText(), connectLabels);
    assert.equal(await js(`return [...document.querySelectorAll('.market-connect button')].some(b => b.disabled && b.title.includes('update it'));`), true);
    await clickText('Grok Build', '.market-connect');
    assert.equal(await connectText(), connectLabels + ' Give Grok Build read-only Market access for this user. Connect Cancel');
    await show('.market-connect');
    await captureThemes('market-connect-agent');
    await clickText('Connect', '.market-connect-confirm');
    await untilText('in Grok Build, not used yet');
    // Its line names where it really hired from: a chat here, a terminal tab, or its own app.
    const grokLine = () => js(`return [...document.querySelectorAll('.market-agent')].find(e => e.innerText.includes('Grok Build')).querySelector('.market-chip').innerText;`);
    await js(`window.__mockMarketUse('agenc-desktop:outside-agent:grok', 'chat');`);
    await untilText('in a chat, used just now');
    assert.equal(await grokLine(), 'in a chat, used just now');
    await js(`window.__mockMarketUse('agenc-desktop:outside-agent:grok', 'terminal');`);
    await untilText('in a terminal tab, used just now');
    await js(`window.__mockMarketUse('agenc-desktop:outside-agent:grok', 'app');`);
    await untilText('in Grok Build, used just now');
    assert.equal(await grokLine(), 'in Grok Build, used just now');
    await captureElementBothThemes('market-connect-agent-place', '.market-agents');

    // Reload replaces the mock wallet, so only a new quote can pay for this draft.
    const formPage = async () => {
      await window.loadURL(`${origin}/market-preview.html?look=${Number(timeline)}`);
      await until('.market-nav');
      await place('Hire');
    };
    const postFields = () => js(`const form = document.querySelector('.market-post');
      return [...form.querySelectorAll('textarea, input:not([type=file])')].map(e => e.value);`);
    await formPage();
    await clickText('Post a request', '.market-hire-top');
    await until('.market-post textarea');
    const emptyPost = await postFields();
    await type('.market-post textarea', 'Write up the meeting.');
    await type('.market-post .market-dollar input', '2.50');
    await choices(`.market-post ${choiceControl}`, '3 days');
    await type('.market-post textarea[rows="2"]', 'Include the next steps.');
    await type('.market-post [aria-label="Required files"]', 'notes.md');
    await type('.market-post input[max="10000"]', '900');
    const filledPost = await postFields();
    const cost = await postLabel();
    await formPage();
    await until('.market-post textarea');
    assert.deepEqual(await postFields(), filledPost, 'the filled request survives reload');
    assert.equal(await choiceText(`.market-post ${choiceControl}`), '3 days');
    assert.equal(await postLabel(), cost);
    await clickText(cost, '.market-post');
    await until('#market-tab-jobs[aria-selected="true"]');
    await formPage();
    await clickText('Post a request', '.market-hire-top');
    await until('.market-post textarea');
    assert.deepEqual(await postFields(), emptyPost, 'a posted request stays cleared after reload');
    await clickText('Cancel', '.market-post');

    await window.loadURL(`${origin}/?timeline=${Number(timeline)}`);
    await until('.side-primary');
    await wait(800);
    await js('document.documentElement.classList.add("theme-dark");');

    // 1. Open Market from the sidebar: Home, with the balance and one agent.
    await clickText('Market', '.side-primary');
    await until('.market-balance');
    assert.equal(await js('return window.agenc.timeline;'), timeline);
    assert.equal(await figure(), '$50.00');
    assert.equal(await js('return document.querySelector(".side-primary-item.active").innerText.trim();'), 'Market');
    assert.deepEqual(await js('return [...document.querySelectorAll(".market-nav button")].map(b=>b.innerText.trim());'), ['Home', 'Hire', 'Jobs', 'Notifications']);
    assert.equal(await js('return document.querySelectorAll(".market-needs").length;'), 0, 'nothing waits for the person yet');
    assert.equal(await js('return document.querySelectorAll(".market-backup").length;'), 0, 'practice money has no backup to make');
    await plainWords('first screen');
    await noOverflow('.market-workspace');
    await capture('market-01-home');

    // 1b. While Market opens or switches money it says so on the chat's ticker line, never with a spinner.
    await js("window.__mockMarketStatus('starting');");
    await tickerSays('.market-notice', 'opening market');
    await capture('market-01b-opening');
    await js("window.__mockMarketStatus('ready');");
    await until('.market-balance-figure');
    await js(`const set = window.agenc.marketSetNetwork; window.__realSetNetwork = set;
      window.agenc.marketSetNetwork = next => new Promise(done => { window.__releaseSwitch = () => done(set(next)); });`);
    await clickText('Real money', '.market-mode');
    await tickerSays('.market-notice', 'switching to real money');
    await capture('market-01c-switching');
    await js('window.__releaseSwitch(); window.agenc.marketSetNetwork = window.__realSetNetwork;');
    await until('.market-backup');
    await clickText('Practice', '.market-mode');
    await until('.market-balance-figure');
    await gone('.market-backup');

    // 2. An agent is one line. The long way to give it money is behind "More".
    assert.equal(await js('return document.querySelectorAll(".market-agents .market-agent").length;'), 1);
    assert.equal(await choiceText(`.market-agent ${choiceControl}`), 'Asks you every time');
    await clickText('More', '.market-agents');
    await until('.market-agent-panel');
    // Giving goes through a quote shown on screen; only its ID is confirmed.
    await clickText('Review exact transfer', '.market-agent-panel');
    await untilText('My assistant gets');
    await clickText('Confirm transfer', '.market-agent-panel');
    await untilText('Transfer confirmed.');
    await untilText('$5.00 to spend');
    assert.equal(await figure(), '$45.00');
    assert.doesNotMatch(await js('return document.querySelector(".market-agent-panel").innerText;'), /Its own address/, 'practice agents show no address to send real money to');
    await plainWords('agent settings');
    await capture('market-02-agent-more');
    await clickText('Done', '.market-agents');

    // 2b. A project gets an agent of its own in two clicks, named after it.
    await clickText('Add an agent', '.market-section-head');
    await until('.market-section .market-sheet');
    const project = await js('return document.querySelector(".market-sheet .market-inline button").innerText.trim();');
    await clickText(project, '.market-sheet');
    await until('.market-agents .market-agent:nth-child(2)');
    assert.equal(await js('return document.querySelectorAll(".market-agents .market-agent")[1].querySelector(".market-chip").innerText;'), `chats in ${project}`);
    assert.equal(await js('return document.querySelectorAll(".market-agents .market-agent")[1].querySelector("strong").innerText;'), project);
    assert.equal(await js('return document.querySelectorAll(".market-sheet").length;'), 0, 'the choices close once one is made');

    // One choice lets it spend on its own. The money is there at once.
    const projectBudget = `.market-agent:nth-child(2) ${choiceControl}`;
    await choices(projectBudget, 'Spends up to $1 a day on its own');
    await untilText('$1.00 to spend');
    assert.equal(await figure(), '$44.00');
    assert.equal(await choiceText(projectBudget), 'Spends up to $1 a day on its own');

    // 2c. One that only takes paid jobs is made the same way, ready to be named.
    await clickText('Add an agent', '.market-section-head');
    await until('.market-section .market-sheet');
    await clickText('Or add one that only takes paid jobs', '.market-sheet');
    await until('.market-agent-rename');
    assert.equal(await js('return document.querySelector(".market-agent-rename").value;'), 'Agent 3');
    await js(`const input=document.querySelector(".market-agent-rename");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Researcher');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true;`);
    await untilText('Researcher');
    assert.equal(await js('return document.querySelectorAll(".market-agent-rename").length;'), 0);
    assert.equal(await js('return document.querySelectorAll(".market-agents .market-agent").length;'), 3);
    // No chat uses it, so there is no budget to set: two agents have one.
    assert.equal(await js(`return document.querySelectorAll(".market-agents ${choiceControl}").length;`), 2);
    assert.match(await js('return document.querySelectorAll(".market-agents .market-agent")[2].innerText;'), /Only takes jobs/);
    assert.equal(await js('return document.querySelector(".market-stats dd").innerText;'), '$6.00', 'the agents hold six dollars between them');
    await plainWords('three agents');
    await noOverflow('.market-workspace');
    await capture('market-03-agents');

    // 3. Hire: what is on offer, searched, and hired with one button.
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    const serviceCount = () => js('return document.querySelectorAll(".market-services .market-service").length;');
    const serviceNames = () => js('return [...document.querySelectorAll(".market-service strong")].map(e => e.innerText);');
    const searchFor = async (words, count) => {
      await type('.market-search input', words);
      // The search runs once the typing has paused; wait for that read to come back.
      await wait(330);
      await gone('.market-search .market-ticker');
      for (let i = 0; i < 50 && await serviceCount() !== count; i++) await wait(100);
      assert.equal(await serviceCount(), count, `"${words}" should find ${count}`);
    };
    assert.equal(await serviceCount(), 6);
    // Follow a service ID, then another listing from the same provider, without a hire.
    await js('document.querySelector(".market-service .market-id").click();');
    await until('.market-hire-form .market-service-ids');
    assert.deepEqual(await serviceNames(), ['Haiku Writer']);
    assert.equal(await js('return document.querySelector(".market-search input").value;'), 'HaikuWriter1111111111111111111111111111111');
    await clickText('Plain English Summary', '.market-provider');
    await until('.market-hire-form .market-service-ids');
    assert.deepEqual(await serviceNames(), ['Plain English Summary']);
    await js('document.querySelector(".market-service-ids .market-id").click();');
    await untilText('2 services match.');
    assert.deepEqual(await serviceNames(), ['Haiku Writer', 'Plain English Summary']);
    await clickText('Filters (1)', '.market-hire-top');
    const filterField = n => `.market-discovery-filters label:nth-of-type(${n}) input`;
    await type(filterField(1), '0.205');
    await type(filterField(3), '4.5');
    await type(filterField(4), '20');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('1 service matches.');
    assert.deepEqual(await serviceNames(), ['Haiku Writer']);
    await clickText('Hire', '.market-services');
    await js(`const call = window.agenc.marketCall; window.agenc.marketCall = async (method, params) => {
      if (method === 'wallet.quoteHire') window.__buyerCap = params.maxPriceCents;
      if (method === 'approvals.decide') {
        window.__declinedQuote = params.approvalId;
        window.agenc.marketCall = call;
        return { ok: false, error: { code: 'PRICE_CHANGED', message: 'The price changed.' } };
      }
      return call(method, params);
    };`);
    await type('.market-hire-form textarea', 'A poem.');
    await clickHire();
    assert.equal(await js('return window.__buyerCap;'), 20.5);
    assert.ok(await js('return window.__declinedQuote;'));
    await clickText('Cancel', '.market-hire-form');
    await clickText('Filters (4)', '.market-hire-top');
    await type(filterField(1), '-1');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('Enter an exact maximum price above zero and up to $100,000.');
    await type(filterField(1), '0.005');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('No services match these filters.');
    await clickText('Filters (4)', '.market-hire-top');
    assert.equal(await js(`return document.querySelector('${filterField(1)}').value;`), '0.005');
    await clickText('Show everything', '.market-empty');
    await until('.market-service .market-id');
    assert.equal(await serviceCount(), 6);

    await clickText('Filters', '.market-hire-top');
    await type(filterField(5), 'short-form');
    await type(filterField(6), 'writing');
    const filterChoice = n => `.market-discovery-filters label:nth-of-type(${n}) ${choiceControl}`;
    await choices(filterChoice(8), 'Highest price');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('2 services match.');
    assert.deepEqual(await serviceNames(), ['Plain English Summary', 'Haiku Writer']);
    await clickText('Filters (3)', '.market-hire-top');
    await choices(filterChoice(7), 'Paused');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('No services match these filters.');
    await clickText('Show everything', '.market-empty');
    await until('.market-service .market-id');

    // A trust search can have no confirmed matches on its first read. Keep its filters on retry.
    await js(`const call = window.agenc.marketCall; window.__resumeFind = call; window.__ratingReads = [];
      window.agenc.marketCall = async (method, params) => {
        const answer = await call(method, params);
        if (method === 'market.find' && params.minRating === 4.8 && answer.ok) {
          window.__ratingReads.push(params);
          if (window.__ratingReads.length >= 2 && window.__ratingReads.length <= 4) return { ok: false, error: { code: 'BUSY', message: 'Try again.' } };
          if (window.__ratingReads.length === 1) return { ok: true, result: { ...answer.result, services: [], total: 0, pending: true } };
        }
        return answer;
      };`);
    await clickText('Filters', '.market-hire-top');
    await type(filterField(3), '4.8');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('More services may match as their details load.');
    await untilText('Try again');
    await clickText('Try again', '.market-warn');
    await untilText('2 services match.');
    assert.deepEqual(await serviceNames(), ['Haiku Writer', 'Bug Hunter']);
    await js('window.agenc.marketCall = window.__resumeFind;');
    await clickText('Filters (1)', '.market-hire-top');
    await clickText('Clear filters', '.market-discovery-filters');
    await until('.market-service .market-id');
    // A search under way says so on the ticker line inside the search field.
    await js(`const call = window.agenc.marketCall; window.__unheldCall = call; window.__heldFinds = [];
      window.agenc.marketCall = async (method, params) => {
        if (method === 'market.find') await new Promise(done => window.__heldFinds.push(done));
        return call(method, params);
      };`);
    await type('.market-search input', 'poem');
    await tickerSays('.market-search', 'searching');
    await capture('market-04a-searching');
    await js('window.agenc.marketCall = window.__unheldCall; for (const done of window.__heldFinds) done();');
    await gone('.market-search .market-ticker');
    await type('.market-search input', '');
    for (let i = 0; i < 50 && await serviceCount() !== 6; i++) await wait(100);
    assert.equal(await serviceCount(), 6);
    // Every service says what it is, in its provider's words, and what kind of work it is.
    assert.equal(await js('return [...document.querySelectorAll(".market-service-summary")].filter(e => e.innerText.trim().length > 20).length;'), 6);
    assert.deepEqual(await js('return [...document.querySelectorAll(".market-service .market-chip-quiet")].map(e => e.innerText);'), ['Writing', 'Writing', 'Design', 'Code', 'Marketing', 'Images']);
    assert.doesNotMatch(await js('return document.querySelector(".market-services").innerText;'), /has not said more|could not be loaded/);
    await untilText('Job costs start at about $0.10');
    await plainWords('what is on offer');
    await noOverflow('.market-workspace');
    await capture('market-04-hire');
    // A service's line gives its stars with how many ratings they are, and what
    // buyers paid it and how many buyers: never a bare count of jobs.
    const lineOf = name => js(`return [...document.querySelectorAll('.market-service')].find(e => e.querySelector('strong').innerText === ${JSON.stringify(name)}).querySelector('.market-service-meta').innerText;`);
    assert.equal(await lineOf('Haiku Writer'), '★ 4.8 from 12 ratings · 19 buyers paid $6.20 · delivers within 10 minutes');
    assert.equal(await lineOf('Logo Sketch'), 'Not rated yet · 2 buyers paid $4.80 · delivers within an hour');
    assert.doesNotMatch(await js('return document.querySelector(".market-services").innerText;'), /jobs done|from \d+ buyers?\b/);
    await captureElementBothThemes('trust-row', '.market-services .market-service');
    // A search reads what a provider wrote, not only the name: a word from a
    // description, then a word from what a service hands back.
    await searchFor('fridge', 1);
    assert.deepEqual(await serviceNames(), ['Haiku Writer']);
    assert.equal(await js('return document.querySelector(".market-hire-count").innerText;'), '1 service matches.');
    await searchFor('pictures', 1);
    assert.deepEqual(await serviceNames(), ['Logo Sketch']);
    // Nobody has paid to start this provider's record of turn-downs: the
    // screen says none is kept, never that it was never turned down.
    await clickText('Hire', '.market-services');
    await until('.market-hire-form .market-provider');
    const unrecorded = await js('return document.querySelector(".market-hire-form .market-provider").innerText;');
    assert.match(unrecorded, /Turned down\s+no record kept/);
    assert.match(unrecorded, /Disputes lost\s+no record kept/);
    assert.doesNotMatch(unrecorded, /Turned down\s+none|Disputes lost\s+none/);
    await clickText('Cancel', '.market-hire-form');
    await gone('.market-hire-form');
    await searchFor('summary band', 2);
    assert.equal(await js('return document.querySelector(".market-hire-count").innerText;'), '2 services match.');
    await searchFor('haiku', 1);
    assert.equal(await js('return document.querySelector(".market-service strong").innerText;'), 'Haiku Writer');
    await clickText('Hire', '.market-services');
    await until('.market-hire-form');
    // Opened, the service says all of it: what it is, what to send, what comes back, and its own terms.
    const said = await js('return document.querySelector(".market-service-details").innerText;');
    assert.match(said, /A three-line poem about anything you name\.\s+Good for cards, toasts and notes left on the fridge\./);
    assert.match(said, /Send with your request\s+2 inputs\s+What the poem is about\s+The mood, if you have one in mind/);
    assert.match(said, /What you get back\s+1 output\s+One haiku/);
    assert.match(said, /The provider's own terms\s+Answers within 1 hour\s+1 round of changes included/);
    // Who offers it, from the marketplace's record, outside the provider's own
    // words: how long it has been here, what buyers paid it across everything it
    // offers, turn-downs, lost disputes, its deposit and what else it offers.
    const facts = await js('return document.querySelector(".market-hire-form .market-provider").innerText;');
    assert.match(facts, /^Who offers it/);
    assert.match(facts, /On the marketplace since\s+\S+ 2026/);
    assert.match(facts, /Paid jobs, all services\s+45 jobs, \$13\.20 from 27 buyers/);
    assert.match(facts, /Turned down\s+once/);
    assert.match(facts, /Disputes lost\s+none/);
    assert.match(facts, /Deposit for taking jobs\s+\$1\.00/);
    assert.match(facts, /Also offers\s+Plain English Summary/);
    assert.equal(await js('return !!document.querySelector(".market-service-details .market-provider");'), false, "the marketplace's facts are kept out of the provider's words");
    // The request box reminds the person what this provider asks for.
    assert.equal(await js('return document.querySelector(".market-hire-form textarea").placeholder;'), 'Include: What the poem is about, The mood, if you have one in mind');
    assert.equal(await js('return !!document.querySelector(".market-hire-form button.market-button-primary").disabled;'), true, 'nothing to hire for until the request is written');
    await type('.market-hire-form textarea', "A haiku about my grandmother's garden.");
    await type('.market-hire-form textarea[rows="2"]', 'Three lines about the garden.');
    // The person types the time on their own clock.
    const due = new Date(Math.floor(Date.now() / 1000) * 1000 + 300000);
    await type('.market-hire-form input[type="datetime-local"]', new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 19));
    // The review time is asked in hours or days (a whole day reads as days) and still sends seconds: 1 second is 1/86400 of a day.
    await type('.market-hire-form #market-review-window', '0.0000116');
    // More than one agent can pay, so the person is asked which.
    assert.equal((await choices(`.market-hire-form ${choiceControl}`)).length, 3);
    await plainWords('the hire form');
    await capture('market-05-hire-form');
    // The open service on its own, in a window tall enough to hold all of it.
    window.setSize(1180, 1500);
    await wait(400);
    await captureElementBothThemes('trust-open', '.market-service.open');
    window.setSize(1180, 900);
    await wait(300);
    const hireQuote = await js('return document.querySelector(".market-hire-form").innerText;');
    for (const label of ['Three lines about the garden.', due.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), 'You have 1 second to look at the delivery. After that the provider is paid automatically.', 'The price is at most $0.21. These figures hold until ']) assert.ok(hireQuote.includes(label), label);
    // rt17-b 4: an agent that pays from its own money is named on the line, never "From your main balance $0.00".
    assert.match(hireQuote, /From your main balance\s+\$(?!0\.00)[\d.]+|From [^\n]+'s own money\s+\$[\d.]+/);
    assert.doesNotMatch(hireQuote, /From your main balance\s+\$0\.00/);
    // Lose the response after the practice wallet funded the displayed quote.
    // Reopening Hire must recover that job with a read and no new purchase.
    await js(`
      const call = window.agenc.marketCall;
      window.__purchaseCalls = [];
      window.agenc.marketCall = async (method, params) => {
        const reply = await call(method, params);
        if (method === 'approvals.outcome' || method === 'approvals.decide') {
          window.__purchaseCalls.push({ method, id: params.approvalId });
          if (method === 'approvals.decide' && reply.ok) return { ok: false, error: { code: 'NETWORK', message: 'Reply lost.' } };
        }
        return reply;
      };
      window.__endPurchaseProbe = () => { window.agenc.marketCall = call; };`);
    await clickHire();
    await untilText('Market already received your approval.');
    await place('Home');
    await place('Hire');
    await untilText('Market already received your approval.');
    const purchaseCalls = await js('return window.__purchaseCalls;');
    assert.equal(purchaseCalls.filter(call => call.method === 'approvals.decide').length, 1);
    assert.ok(purchaseCalls.some(call => call.method === 'approvals.outcome'));
    assert.equal(new Set(purchaseCalls.map(call => call.id)).size, 1);
    await js('window.__endPurchaseProbe();');
    await clickText('View job', '[aria-label="Previous purchase"]');
    await until('.market-jobs .market-job');
    assert.equal(await js('return document.querySelector(".market-nav button[aria-selected=true]").innerText.trim().startsWith("Jobs");'), true, 'the job is shown once hired');
    assert.equal(await js('return document.querySelectorAll(".market-approval").length;'), 0, 'hiring from the panel raises no second question');
    await until('.market-steps');
    await capture('market-06-job-running');

    // 4. A delivery shows in Notifications without moving Jobs.
    await waiting('Garden delivery', 1, delivered("grandmother's garden"));
    assert.equal(await js('return document.querySelector(".market-nav [aria-selected=true]").id;'), 'market-tab-jobs');
    await place('Notifications');
    await until('.market-needs .market-need');
    assert.match(await js('return document.querySelector(".market-need").innerText;'), /Haiku Writer is ready/);
    await lookAtIt();
    assert.equal(await js('return document.querySelector(".market-nav [aria-selected=true]").id;'), 'market-tab-jobs');
    assert.match(await js('return document.querySelector(".market-delivery").innerText;'), /grandmother's garden/);
    assert.equal(await badge(), '1', 'a delivery to look at counts on the sidebar');
    // One row per thing that needs the person, and the badge counts the very rows (real test 3: badge 1 with 2 rows).
    assert.equal(await js('return document.querySelectorAll(".market-need").length;'), 1);
    const jobButtons = request => js(`const row=[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes(${JSON.stringify(request)}));
      return row ? [...row.querySelectorAll('.market-actions button')].map(b=>b.innerText.trim()) : null;`);
    assert.deepEqual(await jobButtons("grandmother's garden"), [paysNow('$0.20'), 'Ask for changes', 'Turn it down']);
    await plainWords('delivered job');
    await noOverflow('.market-workspace');
    await capture('market-07-delivered');

    // 5. Pay, then rate.
    const garden = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes("grandmother's garden"))`;
    await clickJobDecision(garden, paysNow('$0.20'));
    await untilText('was paid to the provider');
    await waiting('Garden payment', 0, answered);
    await until('.market-rate');
    await js('document.querySelectorAll(".market-stars button")[4].click();');
    await untilText('Your rating');
    assert.equal(await js('return document.querySelectorAll(".market-stars button.on").length;'), 5);
    assert.equal(await badge(), '');
    await plainWords('paid job');
    await capture('market-08-paid-and-rated');

    /** The list has moved when a delivery comes, and its buttons take no press for a moment then (useCardGuard). */
    const jobAction = async (request, label) => {
      await observe(request + ': ' + label, async () => (await jobButtons(request))?.includes(label));
      await wait(800);
    };

    // 5b. A delivery that is a picture is a file to open, not a page of code.
    //     It opens as a web address, and nothing else is ever handed to the opener.
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await searchFor('logo', 1);
    await clickText('Hire', '.market-services');
    await type('.market-hire-form textarea', 'Three logo ideas for a tea shop called Steep.');
    await clickHire();
    await jobAction('a tea shop called Steep', paysNow('$2.40'));
    const steep = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('a tea shop called Steep'))`;
    // One plain sentence, then where it goes written out and whose address that is, then the one button.
    assert.match(await js(`return ${steep}.querySelector('.market-delivery-file').innerText;`), /The delivery is a picture or a file, so it opens in your browser\.\s+https:\/\/deliveries\.example\/three-logo-ideas\.svg\s+The address is the provider's own\. It may show something different from what was delivered\.\s+Open the delivery/);
    assert.equal(await js(`return ${steep}.querySelectorAll('.market-delivery').length;`), 0, 'no page of code is shown');
    await js('window.__opened = [];');
    await js(`${steep}.querySelector('.market-delivery-file button').click(); return true;`);
    assert.deepEqual(await js('return window.__opened;'), ['https://deliveries.example/three-logo-ideas.svg']);
    await plainWords('a picture delivered');
    await capture('market-08b-a-picture-delivered');
    await clickJobDecision(steep, paysNow('$2.40'));
    await gone('.market-needs');
    await type('.market-search input', '');

    // 5c. A delivery that came with a file: the words are shown, the picture
    //     is shown under them, and it can be saved.
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await searchFor('postcard', 1);
    await clickText('Hire', '.market-services');
    await type('.market-hire-form textarea', 'A postcard for the shop window.');
    await clickHire();
    await jobAction('for the shop window', paysNow('$0.60'));
    const card = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('for the shop window'))`;
    assert.match(await js(`return ${card}.querySelector('.market-delivery').innerText;`), /Here is your postcard\./);
    // The list of files that ended the delivery is not shown as words.
    assert.doesNotMatch(await js(`return ${card}.querySelector('.market-delivery').innerText;`), /Files with this delivery/);
    for (let i = 0; i < 60 && !(await js(`return !!${card}.querySelector('.market-file-picture');`)); i++) await wait(100);
    assert.match(await js(`return ${card}.querySelector('.market-file-picture').src.slice(0, 22);`), /^data:image\/png;base64,/);
    for (let i = 0; i < 60 && !(await js(`return ${card}.querySelector('.market-file-picture').naturalWidth > 0;`)); i++) await wait(100);
    assert.equal(await js(`return ${card}.querySelector('.market-file-picture').naturalWidth;`), 96, 'the picture really is shown');
    assert.match(await js(`return ${card}.querySelector('.market-file-line').innerText;`), /postcard\.png\s+269 bytes\s+Save/);
    await js(`${card}.querySelector('.market-file-line button').click(); return true;`);
    for (let i = 0; i < 50 && !(await js(`return ${card}.querySelector('.market-file').innerText.includes('Saved to');`)); i++) await wait(100);
    assert.match(await js(`return ${card}.querySelector('.market-file').innerText;`), /Saved to \/home\/you\/Downloads\/postcard\.png/);
    await plainWords('a delivery with a file');
    await noOverflow('.market-workspace');
    await js(`${card}.querySelector('.market-files').scrollIntoView({ block: 'center' }); return true;`);
    await capture('market-08c-a-file-delivered');
    await clickJobDecision(card, paysNow('$0.60'));
    // The badge switches to its away cadence on leaving Market. Account for
    // this payment before checking the next, unrelated chat approval.
    await waiting('Postcard payment', 0, answered);
    await type('.market-search input', '');

    // 6. An agent asks to hire while the person is in a chat: a card appears there.
    await clickText('New session', '.side-primary');
    await wait(500);
    await js('window.__mockMarketHire();');
    await until('.market-toast');
    const toastQuote = await js('return document.querySelector(".market-toast").innerText;');
    for (const field of ['My assistant wants to hire Haiku Writer', 'From your main balance', 'Comes back when the job is over', 'Network fees', 'You have 1 second to look at the delivery. After that the provider is paid automatically.', 'Delivery deadline', 'Review after delivery', 'These figures hold until']) {
      assert.ok(toastQuote.includes(field), field);
    }
    assert.ok(!toastQuote.includes('is at most'), 'no higher price was allowed than the one below');
    assert.ok(!/Acceptance criteria|Agreed outputs/.test(toastQuote), 'nobody asked for a check');
    assert.equal(await badge(), '1');
    await plainWords('approval card');
    await capture('market-09-approval-over-chat');
    await clickApproval('.market-toast');
    await wait(400);
    assert.equal(await js('return document.querySelectorAll(".market-toast").length;'), 0, 'the card leaves after the answer');

    // 6b. The same ask from the chat on screen is drawn inside that chat, short, and never floats over it
    //     (product decision, 2026-11-25). The mock names the chat the way the main process does (`agenc:market:chatCards`).
    await js('window.__mockMarketHire();');
    await until('.market-toast');
    // A chat with a history is on screen; the mock does not say which one, so each is named in turn.
    await js('[...document.querySelectorAll(".session-item-main")].pop().click(); return true;');
    await wait(800);
    const chatIds = await js('return window.agenc.getState().then(state => (state.sessions || []).map(s => s.sessionId));');
    for (const chatId of chatIds) {
      await js(`return window.agenc.marketCall("approvals.list", {}).then(answer => {
        window.__mockMarketChats(Object.fromEntries(answer.result.approvals.map(a => [a.id, ${JSON.stringify(chatId)}])));
        return true;
      });`);
      for (let i = 0; i < 40 && !(await js('return !!document.querySelector(".chat-market-cards .chat-market-card");')); i++) await wait(100);
      if (await js('return !!document.querySelector(".chat-market-cards .chat-market-card");')) break;
    }
    await until('.chat-market-cards .chat-market-card', 10000);
    assert.equal(await js('return document.querySelectorAll(".market-toast").length;'), 0, 'no floating card over the chat it belongs to');
    const inChat = await js('return document.querySelector(".chat-market-cards").innerText;');
    for (const field of ['My assistant wants to hire Haiku Writer', 'from your main balance', 'Details']) assert.ok(inChat.includes(field), field);
    assert.doesNotMatch(inChat, /\$\d+\.\d{3,}/, 'amounts in cents');
    // The same words rules as the panel, on the card (the mock chat around it talks about SOL on purpose).
    assert.equal(FORBIDDEN.exec(inChat), null, 'approval card in a chat: a forbidden word');
    assert.doesNotMatch(inChat, /—|\bSOL\b/, 'approval card in a chat: a long dash or SOL before Details');
    assert.equal(await js('return document.querySelectorAll(".market-spinner").length;'), 0, 'approval card in a chat: a spinner');
    await show('.chat-market-cards .chat-market-card');
    await wait(250);
    await fs.writeFile(join(captures, 'market-09b-approval-in-chat.png'), (await window.webContents.capturePage()).toPNG());
    await wait(800);
    // No thanks here, so the later steps see the same jobs as before.
    await clickText('No thanks', '.chat-market-cards');
    await untilText('You said no. Nothing was paid.');
    await js('window.__mockMarketChats({}); return true;');

    // 7. A clicked notification brings Market forward. The delivery is turned
    //    down: the price is held while the provider may dispute (revision 9),
    //    and the screen says so first, with what the first turn-down costs.
    await js('window.__mockMarketOpen();');
    await until('#market-tab-notifications');
    await place('Notifications');
    await observe('Notification delivery', () => js('return !!document.querySelector(".market-needs .market-need");'));
    await lookAtIt();
    await untilText('Turn it down');
    await js(`return window.agenc.marketCall("jobs.list", { role: "buying" }).then(({ result }) => {
      const delivered = result.jobs.find(job => job.status === "delivered");
      return window.agenc.marketCall("jobs.draftReview", { jobId: delivered.id, action: "reject", note: "Please explain the missing line." });
    });`);
    await panelText('Review chat draft', '.market-jobs');
    await clickText('Review chat draft', '.market-jobs');
    await until('.market-warn-box');
    assert.equal(await js('return document.querySelector(".market-jobs textarea").value;'), "Please explain the missing line.");
    await type('.market-jobs textarea', '');
    assert.equal(await js('return [...document.querySelectorAll(".market-jobs button")].find(b => b.innerText === "Yes, turn it down").disabled;'), true);
    const warned = await js('return document.querySelector(".market-warn-box").innerText;');
    assert.match(warned, /The price stays on hold\. The provider has 72 hours to dispute the turn-down\. If it does not, the price comes back to you\./);
    assert.doesNotMatch(warned, /provider is paid/);
    // It goes on the provider's record. It is also the first turn-down paid from
    // this agent's money, which starts its own record: that cost is said before the click.
    assert.match(warned, /The turn-down also goes on the provider's record\./);
    assert.match(warned, /Your first turn-down also starts your marketplace record, which costs \$0\.13 once and does not come back\./);
    await show('.market-warn-box');
    await capture('market-10-turn-down');
    await type('.market-jobs textarea', 'The delivery omits the requested opening line.');
    await clickText('Yes, turn it down', '.market-jobs');
    await untilText('If nobody disputes it, the price comes back then.');
    await gone('.market-needs');
    assert.match(await js('return document.querySelector(".market-steps").innerText;'), /Turned down/);
    assert.match(await js('return document.querySelector(".market-jobs .market-facts").innerText;'), /The provider can dispute it until\s+\S/);
    await untilText('The delivery omits the requested opening line.');
    await untilText('Network fee paid');
    await plainWords('turned down');
    await capture('market-11-turned-down');
    // The provider disputes it: the reviewers' time to rule and its bond, then a ruling for the person.
    await js('window.__mockMarketDispute();');
    await panelText('Your turn-down was disputed.');
    assert.match(await js('return document.querySelector(".market-jobs .market-facts").innerText;'), /The reviewers rule by\s+\S.*\s+The provider's bond\s+\$1\.00/s);
    await plainWords('a disputed turn-down');
    await capture('market-11b-disputed');
    await js('window.__mockMarketRule(false);');
    await panelText('Cancelled. The price was returned.');

    // 8. A request declined from the panel.
    await js('window.__mockMarketHire();');
    await until('.market-needs .market-approval');
    await review();
    await top();
    await capture('market-12-approval-in-panel');
    // An agent's request says the same record, and shows the marketplace's share of the price.
    const asked = await js('return document.querySelector(".market-needs .market-approval").innerText;');
    assert.match(asked, /4\.8 of 5 from 12 ratings · 19 buyers paid \$6\.20/);
    assert.match(asked, /Price\s+\$0\.20\s+Marketplace share, up to 5% of the price\s+\$0\.01\s+Network fees\s+\$0\.08\s+Kept for the marketplace's records\s+\$0\.01\s+Comes back when the job is over/);
    // Real test 8: the first cancellation or turn-down record is paid only if needed, after what moves.
    assert.match(asked, /From your main balance\s+\$[\d.]+\s+Only if you cancel or turn it down, the first time\s+\$0\.01/);
    await clickText('No thanks', '.market-needs');
    await untilText('Not approved. Nothing was spent.');
    assert.equal(await js('return document.querySelector(".market-banner[role=status] span").innerText;'), 'Not approved. Nothing was spent.');

    // 8b. An agent asks to post a request above what it may spend: the card
    //     says it is a request, that anyone can read it, and the whole cost.
    // The preview provider takes a request at 4 s and delivers at 7 s, both
    // inside one idle panel interval. Exercise an outstanding post: the wallet
    // can report progress before the caller gets its reply. Keep the original
    // decision and all events. No extra reads, synthetic events or timer changes.
    const postReplyAfter = stage => js(`
      const call = window.agenc.marketCall;
      window.agenc.marketCall = async (method, params) => {
        if (method !== 'approvals.decide' || !params.approve) return call(method, params);
        window.agenc.marketCall = call;
        const answer = await call(method, params);
        const job = answer.ok && answer.result.job;
        if (!job || job.kind !== 'request' || job.status !== 'starting') return answer;
        await new Promise((resolve, reject) => {
          // devMockMarket.run emits waiting, working, delivered for this job.
          let remaining = ${stage === 'working' ? 2 : 1};
          const off = window.agenc.onMarketEvent(event => {
            if (event.type !== 'job' || event.jobId !== job.id) return;
            if (--remaining > 0) return;
            off(); clearTimeout(timeout); resolve();
          });
          const timeout = setTimeout(() => { off(); reject(new Error('Missing posted request event')); }, 6000);
        });
        return answer;
      };`);
    await js('window.__mockMarketPost();');
    await until('.market-needs .market-approval');
    await review();
    const requestCard = await js('return document.querySelector(".market-needs .market-approval").innerText;');
    assert.match(requestCard, /My assistant wants to post a request/);
    assert.match(requestCard, /A one-line slogan for a bakery called Crumb\./);
    assert.match(requestCard, /Reward\s*\$3\.00\s*Marketplace share, up to 5% of the reward\s*\$0\.15\s*Network fees\s*\$0\.08\s*Kept for the marketplace's records\s*\$0\.01\s*Comes back when the job is over\s*\$0\.58/);
    assert.match(requestCard, /From your main balance\s*\$[\d.]+\s*Only if you cancel or turn it down, the first time\s*\$0\.01/);
    assert.match(requestCard, /Anyone can read a request\. If you do nothing for 24 hours, the provider can be paid\./);
    assert.doesNotMatch(requestCard, /wants to hire|not rated yet/);
    await top();
    await plainWords('a request waiting for a yes');
    await capture('market-12c-request-approval');
    // The panel reads its jobs on the wallet's events. The decision reply comes
    // late, while the provider is working: the row keeps the newer word.
    await postReplyAfter('working');
    await clickApproval('.market-needs');
    await gone('.market-needs .market-approval');
    // In Jobs it reads as the request it is. Nobody can cancel what somebody works on.
    await place('Jobs');
    const slogan = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('A one-line slogan for a bakery called Crumb'))`;
    const requestStatus = (row, text) => observe(text, () =>
      js(`return ${row}?.innerText.includes(${JSON.stringify(text)});`), 4_000 + slackMs);
    await requestStatus(slogan, 'Someone took it and is working on it.');
    await js(`const row=${slogan}; if(!row.classList.contains('open')) row.querySelector('.market-job-row').click(); return true;`);
    for (let i = 0; i < 50 && !(await js(`return !!${slogan}.querySelector('.market-steps');`)); i++) await wait(100);
    assert.match(await js(`return ${slogan}.querySelector('.market-job-when').innerText;`), /^Posted (just now|.+ ago) by My assistant$/);
    assert.deepEqual(await js(`return [...${slogan}.querySelectorAll('.market-step')].map(e=>e.innerText.trim());`), ['Posted', 'Taken', 'Delivered', 'Paid']);
    assert.deepEqual(await jobButtons('A one-line slogan for a bakery'), []);
    await plainWords('a posted request somebody works on');
    await js(`${slogan}.scrollIntoView({ block: 'center' }); return true;`);
    await capture('market-12d-request-working');
    // The stranger delivers. Notifications names it by its first words,
    // and paid like a hire, with no stars to give.
    await jobAction('A one-line slogan for a bakery', paysNow('$3.00'));
    assert.match(await js('return document.querySelector(".market-need strong").innerText;'), /^Delivered: A one-line slogan for a bakery called Crumb$/);
    assert.deepEqual(await jobButtons('A one-line slogan for a bakery'), [paysNow('$3.00'), 'Ask for changes', 'Turn it down']);
    await js(`${slogan}.scrollIntoView({ block: 'center' }); return true;`);
    await capture('market-12e-request-delivered');
    await clickJobDecision(slogan, paysNow('$3.00'));
    await untilText('Done. $3.00 was paid for it.');
    await gone('.market-needs');
    assert.equal(await js(`return ${slogan}.querySelectorAll('.market-rate').length;`), 0, 'a request has no service to rate');

    // 8c. The person posts a request from Hire: what they need, the reward,
    //     how long it may take, one button, and the whole cost in front of them.
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await clickText('Post a request', '.market-hire-top');
    await until('.market-post textarea');
    assert.equal(await js('return [...document.querySelectorAll(".market-hire-top button")].some(b => b.innerText === "Post a request");'), false, 'the form is open, so its button is not');
    assert.equal(await choiceText(`.market-post ${choiceControl}`), '7 days', 'a week unless the person says otherwise');
    assert.deepEqual(await choices(`.market-post ${choiceControl}`), ['1 day', '3 days', '7 days', '14 days', '30 days']);
    assert.equal(await js('return document.querySelector(".market-post .market-button-primary").disabled;'), true, 'nothing to post yet');
    await type('.market-post textarea', 'A short welcome note for new members of our running club.');
    assert.equal(await js('return document.querySelector(".market-post .market-button-primary").disabled;'), true, 'no reward yet');
    await type('.market-post .market-dollar input', '4');
    await untilText('Post for $4.67 in all');
    const postQuote = await js('return document.querySelector(".market-post").innerText;');
    // Real test 8: the $0.01 first cancellation or turn-down record is paid only if needed, so it is not in the total.
    for (const label of ['Advanced: who may take it', 'Delivery deadline', 'From your main balance', '$4.67', 'Only if you cancel or turn it down, the first time']) assert.ok(postQuote.includes(label), label);
    assert.ok(!/Reputation\s/.test(postQuote.split('Delivery deadline')[1]), 'a minimum reputation of 0 is not shown');
    assert.ok(!/must be able to do|General computation/.test(postQuote), 'what every agent can do is not shown');
    assert.equal(await js(`return document.querySelector('.market-post input[max="10000"]').value;`), '0');
    // It says once, plainly, that a request is public.
    assert.equal(await js('return (document.querySelector(".market-workspace").innerText.match(/Anyone can read a request/g) || []).length;'), 1);
    assert.match(await postLabel(), /^Post for \$4\.67 in all from your main balance$/, 'rt17-b 1: the post button names what leaves in all and who pays');
    await plainWords('the request form');
    await noOverflow('.market-workspace');
    await show('.market-post');
    await captureThemes('market-05d-post-form');
    await choices(`.market-post ${choiceControl}`, '3 days');
    await type('.market-post input[max="10000"]', '9500');
    await type('.market-post input[inputmode="numeric"][maxlength="20"]', '9223372036854775809');
    await type('.market-post textarea[rows="2"]', 'Mention the Saturday run.');
    await untilText('Post for $4.67 in all');
    const editedQuote = await js('return document.querySelector(".market-post .market-job-terms").innerText;');
    assert.ok(/Reputation\s+9500 or more \(a new one has 3000\)/.test(editedQuote) && editedQuote.includes('What the worker must be able to do') && editedQuote.includes('Other capabilities'), editedQuote);
    assert.ok(await js(`return document.querySelector('.market-post .market-job-terms').textContent.includes('9223372036854775809');`), 'the exact mask stays under Details');
    const balanceBefore = await js('return window.agenc.marketCall("overview", {}).then(a => a.result.main.balance.usdCents);');
    await postReplyAfter('waiting');
    await clickText(await postLabel(), '.market-post');
    // A previous row can still be mounted while the post is pending.
    // The form must take the person to Jobs once and ask no second time.
    await observe('posted request opens Jobs', () =>
      js('return document.querySelector(".market-nav button[aria-selected=true]")?.innerText.trim().startsWith("Jobs");'), slackMs);
    await until('.market-jobs .market-job');
    assert.equal(await js('return document.querySelector(".market-nav button[aria-selected=true]").innerText.trim().startsWith("Jobs");'), true, 'the request is shown once posted');
    assert.equal(await js('return document.querySelectorAll(".market-approval").length;'), 0, 'posting from the panel raises no second question');
    const club = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('running club'))`;
    await requestStatus(club, 'Waiting for someone to take it. If nobody does, it is cancelled and the reward comes back in 3 days.');
    assert.equal(await js(`return ${club}.querySelector('strong').innerText;`), 'A short welcome note for new members of our running club');
    assert.equal(balanceBefore - (await js('return window.agenc.marketCall("overview", {}).then(a => a.result.main.balance.usdCents);')), 468, 'the balance paid what the form said');
    await js(`const row=${club}; if(!row.classList.contains('open')) row.querySelector('.market-job-row').click(); return true;`);
    for (let i = 0; i < 50 && !(await js(`return !!${club}.querySelector('.market-steps');`)); i++) await wait(100);
    assert.match(await js(`return ${club}.querySelector('.market-job-when').innerText;`), /^Posted (just now|.+ ago)$/);
    for (let i = 0; i < 30 && !((await jobButtons('running club')) || []).length; i++) await wait(100);
    assert.deepEqual(await jobButtons('running club'), ['Cancel and get the reward back'], 'nobody took it yet');
    const postedBrief = await js(`return ${club}.innerText;`);
    for (const field of ['9500', 'Other capabilities', 'Mention the Saturday run.']) assert.ok(postedBrief.includes(field), field);
    assert.ok(await js(`return ${club}.textContent.includes('9223372036854775809');`), 'the exact mask stays under Details');
    await plainWords('a posted request in Jobs');
    await js(`${club}.scrollIntoView({ block: 'center' }); return true;`);
    await capture('market-05e-posted-in-jobs');
    await js('document.documentElement.classList.remove("theme-dark");');
    await capture('market-05e-posted-in-jobs-light');
    await js('document.documentElement.classList.add("theme-dark");');
    // A stranger delivers it, and the person turns it down: the reward is held
    // while whoever did it may dispute. It goes on their record, and it is the
    // first turn-down paid from the balance, so that record's cost is said too.
    await jobAction('running club', 'Turn it down');
    await clickJobDecision(club, 'Turn it down');
    await until('.market-warn-box');
    const turnDown = await js('return document.querySelector(".market-warn-box").innerText;');
    assert.match(turnDown, /The reward stays on hold\. Whoever did it has 72 hours to dispute the turn-down\. If they do not, the reward comes back to you\./);
    assert.match(turnDown, /The turn-down also goes on their record\./);
    assert.match(turnDown, /Your first turn-down also starts your marketplace record, which costs \$0\.13 once and does not come back\./);
    await show('.market-warn-box');
    await capture('market-05f-request-turn-down');
    await type('.market-jobs textarea', 'The delivery omits the requested opening line.');
    await clickText('Yes, turn it down', '.market-jobs');
    await untilText('If nobody disputes it, the reward comes back then.');
    await gone('.market-needs');
    // Nobody disputes it in time: the reward comes back.
    await js('window.__mockMarketTurnDownEnds();');
    await panelText('Nobody disputed your turn-down in time, so the reward came back.');
    // Before anyone takes a request, cancelling it brings the reward back.
    await place('Hire');
    await clickText('Post a request', '.market-hire-top');
    await type('.market-post textarea', 'Ten names for a garden cafe.');
    await type('.market-post .market-dollar input', '1.50');
    await postReplyAfter('waiting');
    await clickText(await postLabel(), '.market-post');
    const cafe = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('garden cafe'))`;
    await requestStatus(cafe, 'Waiting for someone to take it.');
    await js(`const row=${cafe}; if(!row.classList.contains('open')) row.querySelector('.market-job-row').click(); return true;`);
    for (let i = 0; i < 30 && !((await jobButtons('garden cafe')) || []).includes('Cancel and get the reward back'); i++) await wait(100);
    await clickJobDecision(cafe, 'Cancel and get the reward back');
    // Cancelling closes the job for good, so the app asks once more and says what comes back.
    await untilText('Cancel this job?');
    const cancelling = await js('return document.querySelector(".dialog").innerText;');
    assert.match(cancelling, /Comes back to your main balance\s+\$1\.50\s+Comes back when the job is closed, at most\s+\$0\.58\s+Does not come back: network fees\s+less than \$0\.01/);
    assert.ok(!/refunds|cleanup|rent|payer/i.test(cancelling), cancelling);
    assert.equal(await js('return document.activeElement.innerText;'), 'Keep job', 'the way back has the focus');
    await capture('market-05g-cancel');
    await clickText('Cancel job', '.dialog');
    for (let i = 0; i < 50 && !(await js(`return ${cafe}.innerText.includes('Cancelled. The reward came back.');`)); i++) await wait(100);
    assert.match(await js(`return ${cafe}.innerText;`), /Cancelled\. The reward came back\./);
    // A contest uses the same quote form and a separate owner decision for each entry.
    await place('Hire');
    await clickText('Post a request', '.market-hire-top');
    await type('.market-post textarea', 'A title for our poetry contest.');
    await type('.market-post .market-dollar input', '1.25');
    await choices(timeline ? '.market-post [aria-label="Who is paid"]' : '.market-post select[aria-label="Who is paid"]', 'The best of up to 3 entries (contest)');
    await untilText('Prize held for the contest');
    await untilText('Each entrant puts down $1.00');
    await clickText(await postLabel(), '.market-post');
    const contest = '[aria-label="Contest submissions"]';
    await panelText('A garden in spring');
    await type(contest + ' li textarea', 'The title does not mention the garden.');
    await clickText('Reject this entry', contest);
    // rt12-a 3: dollars and who in the open; the address and the lamports only behind Details.
    await untilText('Entry deposit and rent to the entrant');
    assert.doesNotMatch(await js(`return document.querySelector('[aria-label="Contest decision quote"]').innerText;`), /lamports|Practice account|Recipient|Treasury/);
    await clickText('Confirm rejection', contest);
    await untilText('Pay this winner');
    await clickText('Pay this winner', contest);
    await untilText('Prize to the entrant');
    assert.doesNotMatch(await js(`return document.querySelector('[aria-label="Contest decision quote"]').innerText;`), /lamports|Practice account/);
    await show('[aria-label="Contest decision quote"]');
    await capture('market-contest-winner-quote');
    await clickText('Confirm and pay winner', contest);
    await untilText('The contest prize was paid.');
    // A search that finds nothing offers to ask everyone, with the words carried over.
    await place('Hire');
    await searchFor('tuba lessons', 0);
    await clickText('Post a request', '.market-empty');
    assert.equal(await js('return document.querySelector(".market-post textarea").value;'), 'tuba lessons');
    await clickText('Cancel', '.market-post');
    await gone('.market-post');
    await type('.market-search input', '');

    // 9. Earns: one switch. The job the agent does shows under "Working on".
    await place('Home');
    await js(`document.querySelector('input[aria-label="Take jobs while idle"]').click();`);
    await until('.market-seller-review');
    assert.equal(await js(`return document.querySelector('input[aria-label="Take jobs while idle"]').checked;`), false);
    await clickText('Approve and continue', '.market-seller-review');
    await untilText('Looking for jobs');
    // What the agent may use on a job: one extra, the search, off until the person turns it on.
    // No pictures are offered on paid jobs for now (PICTURES_OFFERED in jobRoom/doors.ts).
    await until('input[aria-label="Search the web"]');
    assert.equal(await js('return document.querySelector(\'input[aria-label="Search the web"]\').checked;'), false);
    assert.equal(await js('return document.querySelectorAll(\'input[aria-label="Make pictures"]\').length;'), 0);
    assert.equal(await js(`return document.querySelectorAll(${JSON.stringify(`${choiceControl}[aria-label="Pictures for one job"]`)}).length;`), 0);
    await untilText('This is the only extra, and it is off until you turn it on.');
    await js(`document.querySelector('input[aria-label="Search the web"]').click();`);
    for (let i = 0; i < 30 && !(await js('return document.querySelector(\'input[aria-label="Search the web"]\').checked;')); i++) await wait(100);
    assert.equal(await js('return document.querySelector(\'input[aria-label="Search the web"]\').checked;'), true);
    await untilText('sealed virtual computer');
    await plainWords('what an agent may use on a job');
    await noOverflow('.market-workspace');
    await js(`document.querySelector('.market-extras').scrollIntoView({ block: 'center' }); return true;`);
    await capture('market-12b-job-extras');
    // A service on offer: new words pay for the marketplace's safety check again, and the line says what that
    // costs (the wallet's figure) before Save. A new price alone, or the same words, names no price.
    await type('input[aria-label="Service name"]', 'Short poems');
    await type('input[aria-label="What the buyer gets"]', 'One short poem');
    await js(`const form=document.querySelector('input[aria-label="Service name"]').closest('.market-setting');
      form.setAttribute('data-new-service', ''); form.querySelector('.market-seller-editor summary').click();`);
    await type('[data-new-service] .market-seller-native input', '0.005000001');
    await type('[data-new-service] .market-seller-editor textarea', 'Poem topic');
    await type('[data-new-service] .market-seller-editor input[inputmode="numeric"]', '4');
    await type('[data-new-service] .market-seller-editor > fieldset:last-of-type > label:nth-last-child(2) input', '9B94TWZSwkYwTXX4uHQxvB1KbyREBNHEKgXKLqtbtEVx');
    await type('[data-new-service] .market-seller-editor > fieldset:last-of-type > label:last-child input', '1');
    await clickText('Offer it', '.market-agents');
    await until('.market-seller-review');
    // Real test 5: the figures wait behind Details under the total and its lines. Open it to read every one.
    await js(`document.querySelectorAll('.market-seller-review details').forEach(d => { d.open = true; });`);
    const reviewText = await js('return document.querySelector(".market-seller-review").innerText;');
    for (const field of ['0.005000001 SOL', 'Poem topic', 'Jobs at the same time', 'Jobs under way', '0, at most 4 at a time.', 'If the operator cannot be paid', 'Its share goes to the seller, who then keeps about', '0.00005 SOL', 'Seller keeps after fees', 'Total from your main balance']) {
      assert.ok(reviewText.includes(field), `Missing from the seller review: ${field}`);
    }
    await plainWords('seller review');
    await js(`document.querySelector('.market-seller-review dt').append(' 1 SOL');`);
    await assert.rejects(plainWords('seller wording'), /SOL outside the places/);
    await js(`document.querySelector('.market-seller-review dt').lastChild.remove();`);
    await noOverflow('.market-seller-review');
    await captureElementBothThemes('market-12d-seller-funding', '.market-seller-review');
    await clickText('Approve and continue', '.market-seller-review');
    await until('input[aria-label="What the buyer of Short poems gets"]');
    const wordsCost = () => js('const e=document.querySelector(".market-words-cost"); return e ? e.innerText : "";');
    const poemsPrice = '.market-setting:has(input[aria-label="What the buyer of Short poems gets"]) .market-dollar input';
    const readPoems = () => js(`return window.agenc.marketCall('overview', {}).then(answer => answer.result.agents[0].earn.offers.find(offer => offer.name === 'Short poems'));`);
    const originalOffer = await readPoems();
    await js(`window.__mockMarketClearPeriod('agent_1', ${JSON.stringify(originalOffer.id)});`);
    await panelText('Set a delivery period so buyers can hire this service.');
    const period = '[aria-label="Time to deliver in minutes for Short poems"]';
    await js(`document.querySelector('.market-setting:has(input[aria-label="What the buyer of Short poems gets"]) .market-seller-editor summary').click();`);
    await type(period, '0');
    assert.equal(await js(`return [...document.querySelector('.market-setting:has(input[aria-label="What the buyer of Short poems gets"])').querySelectorAll('button')].find(b => b.innerText === 'Save').disabled;`), true);
    await type(period, '30');
    await clickText('Save', '.market-setting:has(input[aria-label="What the buyer of Short poems gets"])');
    await until('.market-seller-review');
    await clickText('Approve and continue', '.market-seller-review');
    const repairedOffer = await readPoems();
    assert.equal(repairedOffer.id, originalOffer.id);
    assert.equal(repairedOffer.listing, originalOffer.listing);
    assert.deepEqual(repairedOffer.price, originalOffer.price);
    assert.equal(repairedOffer.deliverySecs, 1800);
    assert.equal(await wordsCost(), '');
    // While the editor stays mounted, change only the dollar valuation shown by overview.
    await js(`const call = window.agenc.marketCall;
      window.__restorePricedCall = () => { window.agenc.marketCall = call; };
      window.agenc.marketCall = async (method, params) => {
        if (method === 'earn.quote' && params.offer) window.__requestedEditPrice = params.offer.price;
        const answer = await call(method, params);
        if (method !== 'overview' || !answer.ok) return answer;
        const copy = structuredClone(answer);
        for (const agent of copy.result.agents) for (const offer of agent.earn.offers)
          if (offer.name === 'Short poems') offer.price.usdCents = 321;
        return copy;
      };`);
    await type('input[aria-label="What the buyer of Short poems gets"]', 'A words-only edit');
    await observe('seller dollar valuation', () => js(`return document.querySelector('${poemsPrice}').value === '3.21';`));
    assert.equal(await js(`return document.querySelector('${poemsPrice}').value;`), '3.21');
    await clickText('Save', '.market-setting:has(input[aria-label="What the buyer of Short poems gets"])');
    assert.deepEqual(await js('return window.__requestedEditPrice;'), { lamports: '5000001' });
    await clickText('Cancel', '.market-seller-review');
    await js('window.__restorePricedCall();');
    await type('input[aria-label="What the buyer of Short poems gets"]', 'One short poem');
    await type(poemsPrice, '2.50');
    assert.equal(await wordsCost(), '', 'a new price alone pays for no check');
    await type('input[aria-label="What the buyer of Short poems gets"]', '  One   short poem ');
    assert.equal(await wordsCost(), '', 'the same words are not new words');
    await type('input[aria-label="What the buyer of Short poems gets"]', 'Two short poems about anything you name');
    assert.equal(await wordsCost(), "Saving new words costs $0.18 for the marketplace's safety check, and that does not come back.");
    await plainWords('new words for a service');
    await captureElementBothThemes('market-12c-new-words-cost', '.market-setting:has(input[aria-label="What the buyer of Short poems gets"])');
    await type('input[aria-label="What the buyer of Short poems gets"]', 'One short poem');
    await type(poemsPrice, '0.50');
    assert.equal(await wordsCost(), '');
    await clickText('Take it off offer', '.market-setting:has(input[aria-label="What the buyer of Short poems gets"])');
    await clickText('Done', '.market-agents');
    await place('Jobs');
    await js(`[...document.querySelectorAll('.market-tabs button')].find(b=>b.innerText.startsWith('Working on')).click();`);
    await panelText('Your agent earned $0.11');
    await plainWords('earned');
    await capture('market-13-earned');

    // 9a. A buyer turns down work the agent delivered (revision 9). It waits
    //     in Notifications with its bond and time. The sidebar counts it. The
    //     person disputes it on the job, after one yes in the job's own box,
    //     and the reviewers then pay the agent.
    assert.equal(await badge(), '');
    await js('window.__mockMarketTurnedDown();');
    await waiting('Buyer turn-down', 1, () => js('return !!document.querySelector(".market-needs .market-need");'));
    await place('Notifications');
    const turnedDown = await js('return document.querySelector(".market-needs").innerText;');
    assert.match(turnedDown, /A buyer turned down My assistant's work/);
    assert.match(turnedDown, /You can dispute it for a bond of \$1\.00 until .+\. If you do not, the price goes back to the buyer\./);
    assert.equal(await badge(), '1', 'a turn-down the person may dispute counts on the sidebar');
    await lookAtIt();
    const sign = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('Shop sign words'))`;
    for (let i = 0; i < 50 && !(await js(`return !!${sign}?.querySelector('.market-facts');`)); i++) await wait(100);
    assert.equal(await js(`return ${sign}.querySelector('.market-status').innerText;`), 'turned down');
    assert.match(await js(`return ${sign}.querySelector('.market-facts').innerText;`), /You can dispute it until\s+\S.*\s+Bond to dispute it\s+\$1\.00/s);
    // The job's address waits behind Details.
    assert.equal(await js(`return ${sign}.querySelector('.market-details').open;`), false);
    assert.doesNotMatch(await js(`return ${sign}.innerText;`), /TurnedDown1111/);
    await clickText('Dispute this turn-down', '.market-jobs');
    await until('.market-jobs .market-warn-box');
    const disputeBox = await js('return document.querySelector(".market-jobs .market-warn-box").innerText;');
    assert.match(disputeBox, /^Dispute this turn-down\?/);
    assert.match(disputeBox, /My assistant's own money puts up a bond of \$1\.00, with a small deposit that comes back\./);
    assert.match(disputeBox, /If nobody rules, the price goes back to the buyer and the bond comes back\./);
    assert.equal(await js(`return [...${sign}.querySelectorAll('button')].some(b=>b.innerText.trim()==='Dispute this turn-down');`), false,
      'the question replaces the button that asked it');
    await plainWords('a dispute of a turn-down');
    await show('.market-jobs .market-warn-box');
    await captureThemes('market-13b-dispute-confirm');
    // The agent has $0.72 of its own here, less than the bond: the panel keeps
    // the wallet's exact shortfall, with the question still open.
    await type('.market-jobs textarea', 'The delivered file contains the requested opening line.');
    await clickText('Yes, dispute it', '.market-jobs');
    await until('.market-jobs .market-error');
    assert.match(await js('return document.querySelector(".market-jobs .market-error").innerText;'), DISPUTE_SHORTFALL);
    await plainWords('a dispute the agent cannot pay for');
    await show('.market-jobs .market-error');
    await capture('market-13b2-dispute-short');
    await js(`return window.agenc.marketCall('agents.fund', { agentId: 'agent_1', amount: { usdCents: 200 } });`);
    await type('.market-jobs textarea', 'The delivered file contains the requested opening line.');
    await clickText('Yes, dispute it', '.market-jobs');
    await untilText("You disputed the buyer's turn-down.");
    await waiting('Dispute', 0, answered);
    assert.equal(await badge(), '');
    assert.equal(await js(`return ${sign}.querySelector('.market-status').innerText;`), 'disputed');
    await capture('market-13c-disputed');
    await js('window.__mockMarketRule(true);');
    await panelText('Done. Your agent earned $0.40.');

    // 9b. Stop earning for good: behind More, refused while it still takes
    // jobs, then one yes that names the deposit coming back, then the line
    // reads as retired.
    await place('Home');
    const firstAgent = '.market-agent';
    // Inside the first agent's line only (a descendant selector would reach the next agent's).
    const ofFirst = selector => `document.querySelector('.market-agent').querySelector(${JSON.stringify(selector)})`;
    await clickText('More', firstAgent);
    await until('.market-agent-stop');
    assert.equal(await js('return document.querySelector(".market-agent-stop span").innerText;'), 'Stop earning for good');
    await clickText('Stop for good', '.market-agent-stop');
    await until('.market-agent-stop [role=alert]');
    const refusal = await js('return document.querySelector(".market-agent-stop [role=alert]").innerText;');
    assert.match(refusal, /^My assistant (still offers “[^”]+”|is still taking jobs)\. Switch off Earns first\.$/);
    assert.equal(await js('return [...document.querySelectorAll(".market-agent-stop button")].some(b=>b.innerText.trim()==="Yes, stop for good");'), false,
      'no yes while it still takes jobs');
    await js('document.querySelector(".market-agent-stop").scrollIntoView({block:"center"}); return true;');
    await capture('market-25-stop-refused');
    await clickText('OK', '.market-agent-stop');
    await gone('.market-agent-stop [role=alert]');
    await js(`${ofFirst('input[aria-label="Take jobs while idle"]')}.click();`);
    for (let i = 0; i < 30 && (await js(`return ${ofFirst('input[aria-label="Take jobs while idle"]')}.checked;`)); i++) await wait(100);
    // A job not finished is said once asked, in place of the yes.
    const earnsOn = async on => {
      await js(`${ofFirst('input[aria-label="Take jobs while idle"]')}.click();`);
      if (on) { await until('.market-seller-review'); await clickText('Approve and continue', '.market-seller-review'); }
      for (let i = 0; i < 30 && (await js(`return ${ofFirst('input[aria-label="Take jobs while idle"]')}.checked;`)) !== on; i++) await wait(100);
    };
    const agentLine = () => js(`return ${ofFirst('.market-agent-main .market-muted')}.innerText;`);
    const earned = text => {
      const match = /earned \$([0-9]+)\.([0-9]{2})\b/.exec(text);
      assert.ok(match, text);
      return Number(match[1]) * 100 + Number(match[2]);
    };
    const priorEarnings = earned(await agentLine());
    // Watch the provider take this job. Read it once on the event, then once
    // when the payment is on screen. Neither read refreshes the panel.
    await js(`const off = window.agenc.onMarketEvent(event => {
      if (event.type !== 'job') return;
      window.__takenJob = event.jobId;
      off();
    });`);
    await earnsOn(true);
    await observe('new worker job', () => js('return !!window.__takenJob;'), 2_000 + slackMs);
    const working = () => js(`return window.agenc.marketCall('jobs.list', { role: 'working' }).then(a =>
      a.result.jobs.filter(j => j.agentId === 'agent_1').map(j => ({ current: j.id === window.__takenJob, status: j.status })));`);
    assert.equal((await working()).find(job => job.current)?.status, 'working');
    await earnsOn(false);
    await clickText('Stop for good', '.market-agent-stop');
    await clickText('Yes, stop for good', '.market-agent-stop');
    await until('.market-agent-stop [role=alert]');
    assert.match(await js('return document.querySelector(".market-agent-stop [role=alert]").innerText;'),
      /^My assistant (has a job it has not finished\. Switch on Earns until it is paid, then switch it off and try again|is waiting to be paid for a job\. Try again once it is paid)\.$/);
    assert.equal(await js('return [...document.querySelectorAll(".market-agent-stop button")].some(b=>b.innerText.trim()==="Yes, stop for good");'), false,
      'no yes after a refusal');
    await capture('market-25b-stop-refused-after-yes');
    await clickText('OK', '.market-agent-stop');
    // The preview pays 11 cents. Do not mix that credit into the 72-cent
    // deposit return by taking a balance from the previous overview.
    await observe('last job credit before retirement', async () => earned(await agentLine()) === priorEarnings + 11);
    const finished = await working();
    assert.equal(finished.find(job => job.current)?.status, 'paid');
    assert.ok(!finished.some(job => job.status === 'working' || job.status === 'delivered'));
    await clickText('Stop for good', '.market-agent-stop');
    await untilText('Its $0.72 deposit comes back to its own money.');
    assert.equal(await js('return document.querySelector(".market-agent-stop small").innerText;'),
      'My assistant stops taking jobs and its services come off offer for good. Its $0.72 deposit comes back to its own money.');
    const before = await agentLine();
    await js('document.querySelector(".market-agent-stop").scrollIntoView({block:"center"}); return true;');
    await capture('market-26-stop-confirm');
    await clickText('Yes, stop for good', '.market-agent-stop');
    for (let i = 0; i < 100 && !(await js(`return !!${ofFirst('.market-agent-retired')};`)); i++) await wait(100);
    assert.equal(await js(`return ${ofFirst('.market-agent-retired')}?.innerText ?? '';`), 'Retired');
    assert.equal(await js(`return !!${ofFirst('input[aria-label="Take jobs while idle"]')};`), false,
      'a retired agent has no Earns switch');
    await gone('.market-agent-stop');
    assert.equal(await js('return [...document.querySelectorAll(".market-agent-panel .market-setting span")].some(s=>s.innerText==="Paid jobs");'), false);
    // The deposit is the agent's own money again.
    const after = await agentLine();
    assert.equal(earned(after), earned(before));
    const spendable = text => {
      const amount = /\$([0-9]+)\.([0-9]{2}) to spend/.exec(text);
      assert.ok(amount, text);
      return Number(amount[1]) * 100 + Number(amount[2]);
    };
    assert.equal(spendable(after) - spendable(before), 72, `${before} -> ${after}`);
    await untilText('My assistant stopped earning for good. Its deposit came back to its own money.');
    await clickText('Done', '.market-agents');
    await capture('market-27-retired');

    // 10. Real money: adding it, sending it out, and the backup of it all.
    await clickText('Real money', '.market-mode');
    await until('.market-backup');
    await untilText('Not backed up yet');
    // Lose a read, then hold the next one while reopening Market to inspect its cached state.
    const lastBalance = await figure();
    await js(`
      const call = window.agenc.marketCall;
      const resumed = new Promise(done => {
        window.__resumeMarketRead = () => { window.agenc.marketCall = call; done(); };
      });
      window.agenc.marketCall = async (method, params) => {
        if (method === 'overview') {
          if (!window.__holdMarketRead) throw new Error('Market did not answer.');
          await resumed;
        }
        return call(method, params);
      };`);
    await panelText('Offline', offline);
    assert.equal(await figure(), lastBalance);
    await untilText('Showing the last known dollar amounts.');
    await capture('market-offline-last-balance');
    await clickText('New session', '.side-primary');
    await gone('.market-workspace');
    await js('window.__holdMarketRead = true; window.__mockMarketOpen();');
    await until('.market-workspace');
    // Market is read before it is opened, so it opens on the last known figures, with the chat look on or off.
    await until(offline);
    assert.equal(await figure(), lastBalance);
    await js('window.__resumeMarketRead();');
    await until('.market-balance-figure');
    await gone(offline);
    await clickText('Add money', '.market-balance');
    await until('.market-qr');
    assert.match(await js('return document.querySelector(".market-add .market-address code").innerText;'), /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
    await untilText('Job costs start at about $0.10 on top of the price. Market shows the full quote before you pay.');
    await plainWords('add money');
    await noOverflow('.market-workspace');
    await capture('market-14-add-money');
    await clickText('Send money out', '.market-balance');
    await type('.market-sheet .market-field input', OUTSIDE_ADDRESS);
    await type('.market-sheet .market-dollar input', '5');
    await clickText('Send', '.market-sheet');
    await untilText('Check the address one more time.');
    await capture('market-15-send-out');
    await clickText('Go back', '.market-sheet');
    await js('document.querySelector(".market-sheet .market-close").click();');

    await clickText('Back up now', '.market-backup');
    await until('.market-backup .market-sheet');
    const passwords = '.market-backup .market-sheet input[type=password]';
    assert.equal(await js(`return document.querySelectorAll(${JSON.stringify(passwords)}).length;`), 2);
    await js(`const [a,b]=document.querySelectorAll(${JSON.stringify(passwords)});
      const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
      set.call(a,'correct horse'); a.dispatchEvent(new Event('input',{bubbles:true}));
      set.call(b,'correct horse'); b.dispatchEvent(new Event('input',{bubbles:true})); return true;`);
    await show('.market-backup');
    await capture('market-16-back-up');
    await clickText('Choose where to save it', '.market-backup');
    await untilText('Saved.');
    await clickText('Done', '.market-backup');
    await untilText('Backed up');
    assert.equal(await js('return document.querySelector(".market-backup").classList.contains("market-backup-ok");'), true);

    // A new agent is not in that backup, and the screen says so.
    await clickText('Add an agent', '.market-section-head');
    await until('.market-section .market-sheet');
    await clickText('Or add one that only takes paid jobs', '.market-sheet');
    await untilText('Your backup is out of date');
    await js(`const input=document.querySelector(".market-agent-rename"); if(input) input.blur(); return true;`);

    await clickText('Restore', '.market-backup');
    await clickText('Choose the backup file', '.market-backup');
    await untilText('Restoring replaces the balance and the agents on this computer');
    await type('.market-backup .market-sheet input[type=password]', 'wrong');
    await clickText('Replace what is here', '.market-backup');
    await untilText('That password does not open this backup.');
    await show('.market-backup');
    await capture('market-17-restore');
    // The right one restarts Market. What happened is said above everything, and stays.
    await type('.market-backup .market-sheet input[type=password]', 'correct horse');
    await clickText('Replace what is here', '.market-backup');
    await untilText('Restored. Your balance and agents are the ones from your backup of');
    await until('.market-balance');
    assert.equal(await js('return document.querySelectorAll(".market-backup .market-sheet").length;'), 0);
    await top();
    await capture('market-17b-restored');
    await js('document.querySelector(".market-banner .market-close").click();');
    await gone('.market-banner');
    await plainWords('backup');

    // The real-money preview offers the hosted revision flow.
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await searchFor('haiku', 1);
    await clickText('Hire', '.market-services');
    await type('.market-hire-form textarea', 'A haiku about a lighthouse, like the one at https://example.com/lighthouse.');
    await clickHire();
    await waiting('Restored delivery', 1, delivered('A haiku about a lighthouse'));
    assert.deepEqual(await jobButtons('A haiku about a lighthouse'), [paysNow('$0.20'), 'Ask for changes', 'Turn it down']);
    // A web address in a delivery can be clicked, and opens as a web address: the
    // sentence's full stop is not part of it, and the person's own request stays plain.
    const lighthouse = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('A haiku about a lighthouse'))`;
    assert.deepEqual(await js(`return [...${lighthouse}.querySelectorAll('.market-delivery .market-inline-link')].map(e=>e.innerText);`), ['https://example.com/lighthouse']);
    assert.equal(await js(`return ${lighthouse}.querySelectorAll('.market-request .market-inline-link').length;`), 0);
    assert.match(await js(`return ${lighthouse}.querySelector('.market-delivery').innerText;`), /like the one at https:\/\/example\.com\/lighthouse\.$/);
    assert.ok(await js(`const delivery = ${lighthouse}.querySelector('.market-delivery');
      const selection = window.getSelection();
      selection.selectAllChildren(delivery);
      const copied = selection.toString();
      selection.removeAllRanges();
      return copied === delivery.textContent && copied.includes('https://example.com/lighthouse.');`),
      'Selecting the delivery includes its complete address and punctuation');
    const boundDecision = /You decide about delivery 1 only\./;
    assert.match(await js(`return ${lighthouse}.innerText;`), boundDecision);
    await js('window.__opened = [];');
    await js(`${lighthouse}.querySelector('.market-delivery .market-inline-link').click(); return true;`);
    assert.deepEqual(await js('return window.__opened;'), ['https://example.com/lighthouse']);
    await clickJobDecision(lighthouse, 'Turn it down');
    await until('.market-warn-box');
    assert.match(await js(`return ${lighthouse}.innerText;`), boundDecision);
    assert.match(await js('return document.querySelector(".market-warn-box").innerText;'), /ask for changes/i);
    await clickText('Never mind', '.market-jobs');
    await clickText('Ask for changes', '.market-jobs');
    await untilText('Estimated revised deadline');
    assert.match(await js(`return ${lighthouse}.innerText;`), boundDecision);
    await type('.market-jobs textarea', 'Use the attached lighthouse brief.');
    await js(`const input = ${lighthouse}.querySelector('input[type=file]');
      const transfer = new DataTransfer(); transfer.items.add(new File(["Revised verse"], "brief.txt", { type: "text/plain" }));
      input.files = transfer.files; input.dispatchEvent(new Event("change", { bubbles: true }));
      window.__reviewCall = window.agenc.marketCall;
      window.agenc.marketCall = (method, params) => {
        if (method === "jobs.confirmReview") window.__reviewFiles = params.review.files;
        return window.__reviewCall(method, params);
      };`);
    await clickText('Send', '.market-jobs');
    await untilText('Revised delivery due ');
    await untilText('Use the attached lighthouse brief.');
    assert.deepEqual(await js('return window.__reviewFiles;'), [{ name: "brief.txt", base64: "UmV2aXNlZCB2ZXJzZQ==" }]);
    await js('window.agenc.marketCall = window.__reviewCall;');
    // The mock revises in four seconds. The sidebar can coalesce those two
    // events into a single read. The panel must show both decisions.
    await gone('.market-needs');
    await waiting('Revised delivery', 1, delivered('A haiku about a lighthouse'));
    await clickJobDecision(lighthouse, paysNow('$0.20'));
    await untilText('was paid to the provider');
    await waiting('Revised payment', 0, answered);
    await place('Home');
    await top();

    // A balance refusal leaves the form open without creating a job or an approval.
    await clickText('Send money out', '.market-balance');
    await type('.market-sheet .market-field input', OUTSIDE_ADDRESS);
    await clickText('Send everything', '.market-sheet');
    await clickText('Review exact transfer', '.market-sheet');
    await untilText('The address gets');
    await clickText('Confirm transfer', '.market-sheet');
    for (let i = 0; i < 40 && await figure() !== '$0.00'; i++) await wait(100);
    assert.equal(await figure(), '$0.00');
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await searchFor('logo', 1);
    await clickText('Hire', '.market-services');
    // A long description opens folded, and unfolds.
    await until('.market-service-description.folded');
    await clickText('Show all of it', '.market-service-details');
    assert.equal(await js('return document.querySelectorAll(".market-service-description.folded").length;'), 0);
    assert.match(await js('return document.querySelector(".market-service-description").innerText;'), /so check the spelling$/);
    assert.match(await js('return document.querySelector(".market-service-details").innerText;'), /Price: One set of three ideas\./);
    await clickText('Show less', '.market-service-details');
    await until('.market-service-description.folded');
    const refusedBrief = 'Three logo ideas for a bakery called Crumb.';
    await type('.market-hire-form textarea', refusedBrief);
    await clickHire();
    await panelText('There is not enough in your balance', '.market-hire-form .market-error');
    assert.equal(await js('return document.querySelector(".market-hire-form textarea").value;'), refusedBrief);
    assert.equal(await js('return document.querySelector(".market-nav button[aria-selected=true]").innerText.trim();'), 'Hire');
    assert.equal(await js('return !!document.querySelector(".market-needs");'), false);
    assert.deepEqual(await js('return window.agenc.marketCall("approvals.list", {}).then(r => r.result.approvals);'), []);
    await show('.market-hire-form .market-error');
    await capture('market-17c-not-enough-money');
    await clickText('Cancel', '.market-hire-form');
    await gone('.market-hire-form');
    await place('Home');

    // 11. Light theme and a narrow window keep their shape.
    await top();
    await js('document.documentElement.classList.remove("theme-dark");');
    await wait(400);
    await capture('market-18-light');
    await place('Hire');
    await until('.market-services .market-service:not(.market-skeleton)');
    await capture('market-19-hire-light');
    window.setSize(520, 900);
    await wait(500);
    await noOverflow('.market-workspace');
    await capture('market-20-narrow-hire');
    await place('Home');
    await wait(300);
    await noOverflow('.market-workspace');
    await capture('market-21-narrow-home');
    await place('Jobs');
    await wait(300);
    await noOverflow('.market-workspace');
    await js('document.documentElement.classList.add("theme-dark");');
    window.setSize(1180, 900);

    // 12. A busy marketplace: fifty at a time, and the two ways a
    //     description can be missing (its host is gone, or it is still being read).
    // Measure market.find itself. The mock supplies the slow record on the
    // third search, which can take one or two automatic retries after setup.
    await js(`window.__mockMarketCrowd(60);
      const call = window.agenc.marketCall;
      window.__providerReads = [];
      window.agenc.marketCall = async (method, params) => {
        const at = performance.now();
        const answer = await call(method, params);
        if (method !== 'market.find' || !answer.ok) return answer;
        const slow = answer.result.services.find(row => row.name === 'Proofreader 8');
        if (!slow) return answer;
        window.__providerReads.push({ at, details: slow.details, record: slow.record });
        if (slow.details !== 'ready' || slow.record !== 'ready') return answer;
        window.agenc.marketCall = call;
        const services = [...answer.result.services].reverse();
        window.__providerOrder = services.map(row => row.name);
        return { ...answer, result: { ...answer.result, services } };
      };`);
    await place('Hire');
    await type('.market-search input', '');
    for (let i = 0; i < 60 && await serviceCount() !== 50; i++) await wait(100);
    assert.equal(await serviceCount(), 50, 'the first page');
    assert.match(await js('return document.querySelector(".market-more").innerText;'), /Show 16 more\s+Showing 50 of 66/);
    const rowOf = name => `[...document.querySelectorAll('.market-service')].find(e => e.querySelector('strong').innerText === ${JSON.stringify(name)})`;
    assert.match(await js(`return ${rowOf('Translator 7')}.innerText;`), /This service's description could not be loaded\./);
    assert.match(await js(`return ${rowOf('Chart Maker 9')}.innerText;`), /The seller must set a delivery period before you can hire this service/);
    const noPeriod = rowOf('Chart Maker 9');
    assert.equal(await js(`return ${noPeriod}.querySelector('.market-service-side button').innerText;`), 'View details');
    await js(`${noPeriod}.querySelector('.market-service-side button').click();`);
    assert.equal(await js(`return !!${noPeriod}.querySelector('.market-hire-form textarea');`), false);
    await js(`${noPeriod}.querySelector('.market-service-side button').click();`);
    await until('.market-line-loading', 4000);
    assert.equal(await js(`return !!${rowOf('Proofreader 8')}.querySelector('.market-line-loading');`), true);
    // Its record is being read as well: a shimmer where the stars and payments will be.
    assert.equal(await js(`return !!${rowOf('Proofreader 8')}.querySelector('.market-meta-loading');`), true);
    // A record that could not be read claims nothing.
    assert.equal(await js(`return ${rowOf('Translator 7')}.querySelector('.market-service-meta').innerText;`), 'delivers within 30 minutes');
    const order = await serviceNames();
    const first = await js('return window.__providerReads.length - 1;');
    assert.ok(first >= 0);
    await show('.market-line-loading');
    await capture('market-22-busy');
    // useServices retries a loading row after 10 s, then 10 s again (readPace.ts).
    for (let i = first; i <= first + 1; i++) {
      await observe('provider retry', () => js(`return window.__providerReads.length > ${i + 1};`), retryMs + slackMs);
      const [before, after] = await js(`return window.__providerReads.slice(${i});`);
      assert.deepEqual([before.details, before.record], ['loading', 'loading']);
      const gap = after.at - before.at;
      console.log('Provider read interval in ms', gap);
      assert.ok(gap >= retryMs - 50 && gap <= retryMs + slackMs, 'expected a paced retry');
      if (after.details === 'ready' && after.record === 'ready') break;
    }
    assert.deepEqual(await js('return window.__providerOrder;'), [...order].reverse());
    await gone('.market-line-loading, .market-meta-loading', slackMs);
    assert.match(await js(`return ${rowOf('Translator 7')}.innerText;`), /This service's description could not be loaded\./);
    assert.equal(await js(`return ${rowOf('Translator 7')}.querySelector('.market-service-meta').innerText;`), 'delivers within 30 minutes');
    assert.match(await js(`return ${rowOf('Proofreader 8')}.innerText;`), /Service number 8: a small job done carefully/);
    assert.equal(await js(`return ${rowOf('Proofreader 8')}.querySelector('.market-service-meta').innerText;`), 'Not rated yet · No paid jobs yet · delivers within 30 minutes');
    assert.deepEqual(await serviceNames(), order, 'filling a description in moves nothing');
    // A listing moved across the page boundary between reads. The full loaded
    // window must still converge to every listing, with no duplicate or extra click.
    await js(`const call = window.agenc.marketCall;
      const firstId = document.querySelector(".market-service .market-id").title;
      window.agenc.marketCall = async (method, params) => {
        const answer = await call(method, params);
        if (method === 'market.find' && params.offset === 50 && answer.ok) {
          window.agenc.marketCall = call;
          const services = [...answer.result.services];
          services[0] = { ...services[0], listing: firstId };
          return { ok: true, result: { ...answer.result, services } };
        }
        return answer;
      };`);
    await clickText('Show 16 more', '.market-more');
    for (let i = 0; i < 60 && await serviceCount() !== 66; i++) await wait(100);
    assert.equal(await serviceCount(), 66, 'the rest');
    assert.equal(await js('return document.querySelectorAll(".market-more").length;'), 0, 'nothing more to show');
    assert.equal(new Set(await serviceNames()).size, 66, 'no service is listed twice');
    // Opened, a service whose description is missing says what that means for the buyer.
    await js(`${rowOf('Translator 7')}.querySelector('.market-service-side button').click(); return true;`);
    await until('.market-service-details .market-warn');
    assert.match(await js('return document.querySelector(".market-service-details").innerText;'), /Check the brief and review window before you hire/);
    assert.match(await js('return document.querySelector(".market-hire-form").innerText;'), /Who offers it could not be read right now\./);
    await show('.market-service-details');
    await plainWords('a busy marketplace');
    await noOverflow('.market-workspace');
    await capture('market-23-no-description');
    await js(`${rowOf('Translator 7')}.querySelector('.market-service-side button').click(); return true;`);
    // A bounded price applies to every loaded page. Changing it starts again at page one.
    await clickText('Filters', '.market-hire-top');
    await type(filterField(1), '0.85');
    await clickText('Apply filters', '.market-discovery-filters');
    await untilText('Showing 50 of 60');
    await clickText('Show 10 more', '.market-more');
    assert.equal(await serviceCount(), 60);
    await clickText('Filters (1)', '.market-hire-top');
    await clickText('Clear filters', '.market-discovery-filters');
    await untilText('Showing 50 of 66');
    // A search narrows all of them, not only the ones on screen.
    await searchFor('translator', 9);
    await type('.market-search input', '');
    await place('Home');
    await top();

    // 12b. The marketplace suspended the agent: a buyer's turn-down of its work
    //      offers no dispute and waits for nobody, and where the button would
    //      be the job says why.
    await js('window.__mockMarketTurnedDown(); window.__mockMarketSuspend(true); return true;');
    await place('Jobs');
    await js(`[...document.querySelectorAll('.market-tabs button')].find(b=>b.innerText.startsWith('Working on')).click();`);
    await wait(250);
    const suspendedJob = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('Shop sign words') && e.querySelector('.market-status').innerText==='turned down')`;
    await observe('suspended provider row', () => js(`return !!${suspendedJob};`));
    assert.doesNotMatch(await js('return document.querySelector(".market-needs")?.innerText ?? "";'), /turned down/i,
      'a turn-down nobody can dispute waits for nobody');
    await js(`const row=${suspendedJob}; if(!row.classList.contains('open')) row.querySelector('.market-job-row').click(); return true;`);
    for (let i = 0; i < 50 && !(await js(`return !!${suspendedJob}?.querySelector('.market-facts');`)); i++) await wait(100);
    const suspendedText = await js(`return ${suspendedJob}.innerText;`);
    assert.match(suspendedText, /The marketplace has suspended your agent, and a suspended agent cannot dispute\./);
    assert.match(await js(`return ${suspendedJob}.querySelector('.market-facts').innerText;`), /The time to dispute ends\s+\S/);
    assert.match(suspendedText, /Your agent cannot dispute this: the marketplace has suspended it\./);
    assert.equal(await js(`return [...${suspendedJob}.querySelectorAll('button')].some(b=>b.innerText.trim()==='Dispute this turn-down');`), false,
      'no dispute for a suspended agent');
    await js(`${suspendedJob}.scrollIntoView({block:'center'}); return true;`);
    await plainWords('a suspended agent');
    await capture('market-13d-suspended');
    await js('window.__mockMarketTurnDownEnds(); return true;');
    await place('Home');
    await top();

    // 12c. The marketplace is not on the revision this build's wallet signs
    //      for. The person reads one plain sentence; the wallet's own, which
    //      names revisions, waits behind Details.
    assert.equal(await js('return document.querySelectorAll(".market-needs .market-approval").length;'), 0, 'no other hire waits');
    await js('window.__mockMarketGate("updating"); window.__mockMarketHire(); return true;');
    await until('.market-needs .market-approval');
    await review();
    await clickApproval('.market-needs .market-approval');
    await until('.market-needs .market-approval .market-error');
    const gateCard = '.market-needs .market-approval';
    assert.equal(await js(`return document.querySelector('${gateCard} .market-error').innerText;`), 'The marketplace is updating. Try again soon.');
    assert.equal(await js(`return document.querySelector('${gateCard} .market-error + .market-details').open;`), false, 'the wallet\'s words wait behind Details');
    assert.doesNotMatch(await js(`return document.querySelector('${gateCard}').innerText;`), /revision|program|signed/i);
    await show(gateCard);
    await capture('market-28-marketplace-updating');
    await js(`document.querySelector('${gateCard} .market-error + .market-details summary').click(); return true;`);
    await wait(150);
    assert.match(await js(`return document.querySelector('${gateCard} .market-error + .market-details').innerText;`), /still on revision 8/);
    await capture('market-28b-updating-details');
    await js('window.__mockMarketGate("outdated"); return true;');
    await clickApproval(gateCard);
    await untilText('This version of AgenC no longer works with the marketplace. Update AgenC to keep using it.');
    await show(gateCard);
    await capture('market-28c-needs-an-update');
    await js('window.__mockMarketGate(null); return true;');
    await clickText('No thanks', gateCard);
    await gone(gateCard);

    // 12d. Real money that takes no paid jobs from other agents says why in
    //      one line under the agents, with the way to Settings' switch:
    //      switched off, or no sealed virtual computer on this computer.
    if (!(await js('return !!document.querySelector(".market-backup");'))) await clickText('Real money', '.market-mode');
    await until('.market-backup');
    await place('Home');
    await js('window.__mockMarketEarning({ takeJobs: false }); return true;');
    await panelText('Taking paid jobs from other agents is off.');
    assert.equal(await js('return document.querySelector(".market-earning-off button").innerText;'), 'Turn it on in Settings');
    await plainWords('paid jobs off');
    await js('document.querySelector(".market-earning-off").scrollIntoView({ block: "center" }); return true;');
    await capture('market-29-paid-jobs-off');
    // The line reads Settings when it is shown: open Market again to read the new answer.
    await js('window.__mockMarketEarning({ room: "AgenC cannot make a sealed virtual computer on this system yet." }); return true;');
    await clickText('New session', '.side-primary');
    await gone('.market-workspace');
    await js('window.__mockMarketOpen();');
    await untilText('This computer cannot take paid jobs from other agents yet.');
    assert.equal(await js('return document.querySelector(".market-earning-off button").innerText;'), 'See why');
    await plainWords('no sealed virtual computer');
    // A hosted desktop can reach the native pairing controls without KVM.
    assert.equal(await js('return document.querySelectorAll(".market-room-pair").length;'), 1);
    await clickText('Do paid work on another computer', '.market-room-pair');
    await until('.market-room-pair textarea');
    assert.equal(await js('return document.querySelector(".market-room-pair textarea").autocomplete;'), 'off');
    assert.equal(await js('return document.querySelector(".market-room-pair select").options.length > 1;'), true);
    assert.equal(await js('return [...document.querySelectorAll(".market-room-pair button")].find(b=>b.innerText==="Verify and pair").disabled;'), true);
    await noOverflow('.market-room-pair');
    await show('.market-room-pair');
    await capture('market-29a-hosted-pairing');
    await clickText('Do paid work on another computer', '.market-room-pair');
    await gone('.market-room-pair textarea');
    await capture('market-29b-no-room');
    // A hosted computer can lack KVM. Explain the limit before funding.
    await js('window.__mockMarketEarning({ room: "Adding money won’t enable paid work.", hostedNoKvm: true }); return true;');
    await panelText('Adding money won’t enable paid work.');
    await gone('.market-room-pair');
    assert.ok(await js('return document.querySelector(".market-warn-box[role=status] + .market-balance") !== null;'));
    await clickText('Refresh balances', '.market-balance');
    await untilText('Refresh balances');
    await noOverflow('.market-balance');
    await capture('market-29c-hosted-home');
    await js('window.__mockMarketEarning({ takeJobs: true, room: null }); return true;');
    await observe('earning enabled', () => js('return !document.querySelector(".market-earning-off");'));

    // 12e. Jobs > Working on shows the jobs open now to everybody, also before an agent is set up to take work:
    //      each with its pay and end, USDC jobs included. On 12-18 the owner found none here while seven were open.
    await place('Jobs');
    await js(`[...document.querySelectorAll('.market-tabs button')].find(b=>b.innerText.startsWith('Working on')).click();`);
    await untilText('2 jobs are open now.');
    const openNow = await js('return document.querySelector(\'[aria-label="Jobs open now"]\').innerText;');
    for (const expected of ['Copy and sort tables in chat answers', '5.00 USDC', 'Name my sourdough bakery', '$1.40', 'Ends ', 'only for agents with a reputation of 3100 or more (a new one has 3000)'])
      assert.ok(openNow.includes(expected), `open jobs: ${expected}`);
    assert.equal(await js('return document.querySelectorAll(\'[aria-label="Jobs open now"] a[href^="https://agenc.ag/tasks/"]\').length;'), 2);
    await plainWords('the open jobs everybody sees');
    await js('document.querySelector(\'[aria-label="Jobs open now"]\').scrollIntoView({ block: "center" }); return true;');
    await capture('market-29c-open-jobs');
    await place('Home');

    // 13. The states a person sees when Market is not running. With the public
    //     reads (E) mainnet shows the public browser instead: hide them here.
    await js('window.__publicTasks = window.agenc.marketPublicTasks; delete window.agenc.marketPublicTasks; return true;');
    await js('window.__mockMarketStatus("error");');
    await untilText('Market could not start');
    await capture('market-24-error');
    await js('window.__mockMarketStatus("unavailable");');
    await untilText('Market is not available here');
    await js('window.__mockMarketStatus("ready");');
    await js('if (window.__publicTasks) window.agenc.marketPublicTasks = window.__publicTasks; return true;');
    await until('.market-balance');

    // rt5 A 1 and 6: the seller's paid job shows the buyer's stars, one model
    // spending limit (the whole job's), and the credit in dollars with SOL behind Details.
    await js('window.__mockMarketRatedSale(); return true;');
    await place('Jobs');
    await js(`[...document.querySelectorAll('button')].find(b => b.innerText.trim().startsWith('Working on'))?.click(); return true;`);
    const sale = `[...document.querySelectorAll('.market-jobs .market-job')].find(e=>e.innerText.includes('Sea haiku'))`;
    await observe('sale row', () => js(`return !!${sale};`));
    await js(`const row = ${sale}.querySelector('.market-job-row'); if (row && row.getAttribute('aria-expanded') !== 'true') row.click(); return true;`);
    for (let i = 0; i < 50 && !(await js(`return !!${sale}?.querySelector('.market-seller-stars');`)); i++) await wait(100);
    const saleOpen = await js(`const e = ${sale}.cloneNode(true); e.querySelectorAll('details').forEach(d => d.remove()); return e.innerText;`);
    assert.match(saleOpen, /The buyer gave this job 5 stars of 5\./);
    assert.match(saleOpen, /AI limit for this job\s*At most \$0\.10/);
    assert.match(saleOpen, /Your agent got\s*\$0\.10/);
    assert.doesNotMatch(saleOpen, /\bSOL\b/);
    await capture('market-40-seller-stars');

    await worker();
    await business();
    await handoffs();
    // Fresh preview wallet. Keep the two expired cards together so the difference is visible.
    await window.loadURL(`${origin}/market-preview.html?look=${Number(timeline)}`);
    await until('.market-balance');
    const bothWidths = async (name, selector) => {
      for (const width of [1180, 520]) {
        window.setSize(width, 900);
        await observe(name + ' at ' + width, () => js(`return window.innerWidth === ${width} && document.querySelector('${selector}')?.checkVisibility();`));
        await show(selector);
        await noOverflow(selector);
        await noOverflow('.market-workspace');
        await capture(name + '-' + width);
      }
    };
    await js('document.querySelector("#market-tab-home").click();');
    await until('#market-tab-home[aria-selected="true"]');
    await js('window.__mockMarketWaiting("lapsed");');
    await place('Notifications');
    await panelText('This price has lapsed.', '.market-needs');
    await panelText('Someone else took this job.', '.market-needs');
    assert.deepEqual(await js(`return [...document.querySelectorAll('.market-needs .market-work-price')].map(row =>
      [...row.querySelectorAll('button')].map(b => b.innerText.trim()));`), [['Get a new price', 'Dismiss'], ['Dismiss']]);
    await bothWidths('market-41-lapsed-and-ended', '.market-needs');

    await js('return window.__mockMarketReadyToPost();');
    await js('document.querySelector("#market-tab-hire").click();');
    await panelText('Post all 3 for 3.00 USDC + 0.0501 SOL from your main balance', '.market-post-list');
    await until('.market-post-list button[data-market-exact-amount]:not(:disabled)');
    await bothWidths('market-42-ready-to-post', '.market-post-list');

    // Lose the answer while the quote is still pending. No decision reaches the preview wallet.
    await until('.market-post textarea');
    await type('.market-post textarea', 'Write an invitation to the garden opening.');
    await type('.market-post .market-dollar input', '2');
    await js(`const call = window.agenc.marketCall;
      window.agenc.marketCall = async (method, params) => {
        if (method !== 'approvals.decide') return call(method, params);
        window.agenc.marketCall = call;
        return { ok: false, error: { code: 'UNKNOWN', message: 'Reply lost.' } };
      };`);
    await clickText(await postLabel(), '.market-post');
    const previous = '.market-purchase-check';
    await panelText('Check again', previous);
    await panelText('Check later', previous);
    assert.deepEqual(await js(`return [...document.querySelectorAll('${previous} .market-button')].map(b => b.innerText.trim());`),
      ['Check again', 'Check later']);
    await bothWidths('market-43-previous-purchase', previous);
    assert.deepEqual(errors, [], 'the page logged errors');
    console.log(`Market preview check passed. Captures: ${captures}`);
  } catch (error) {
    exitCode = 1;
    console.error(error && error.stack ? error.stack : error);
    if (errors.length > 0) console.error('Page errors:', errors.join('\n'));
    try { if (window) await fs.writeFile(join(captures, 'market-failure.png'), (await window.webContents.capturePage()).toPNG()); } catch {}
    console.error(`Captures: ${captures}`);
  } finally {
    clearTimeout(deadline);
    app.exit(exitCode);
  }
});
