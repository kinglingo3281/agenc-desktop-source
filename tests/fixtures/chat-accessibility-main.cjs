const { app, BrowserWindow, Menu, protocol } = require("electron");
const { join } = require("node:path");
app.setPath("userData", process.env.AGENC_A11Y_PROFILE);
app.commandLine.appendSwitch("disable-gpu");
protocol.registerSchemesAsPrivileged([{ scheme: "agenc-media", privileges: { stream: true, supportFetchAPI: true } }]);
const assert = require("node:assert/strict");
const { mkdir, writeFile } = require("node:fs/promises");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function run() {
  Menu.setApplicationMenu(null);
  if (process.env.AGENC_A11Y_SCENARIO === "git") {
    protocol.handle("agenc-media", () => new Response(
      Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl9qL0AAAAASUVORK5CYII=", "base64"),
      { headers: { "content-type": "image/png" } },
    ));
  }
  const win = new BrowserWindow({ width: 1280, height: 840, useContentSize: true, show: false,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true } });
  const wc = win.webContents;
  wc.session.webRequest.onBeforeRequest((request, cb) => cb({ cancel: /^(https?|wss?):/i.test(request.url) }));
  const rendererErrors = [];
  wc.on("console-message", (_event, level, message) => { if (level >= 3) rendererErrors.push(message); });

  const js = expression => wc.executeJavaScript("(() => { return (" + expression + ") })()", true);
  const matches = selector => js("document.activeElement?.matches(" + JSON.stringify(selector) + ")");
  const exists = selector => js("!!document.querySelector(" + JSON.stringify(selector) + ")");
  const focusDescription = () => js("document.activeElement.outerHTML.slice(0, 350)");
  async function until(read, label) {
    const deadline = Date.now() + 7000;
    while (!await read()) {
      if (Date.now() > deadline) throw Error(label + "; focus " + await focusDescription());
      await sleep(30);
    }
  }
  async function key(keyCode, modifiers = []) {
    wc.focus();
    wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
    if (keyCode === "Enter" || keyCode === "Space") wc.sendInputEvent({ type: "char", keyCode: keyCode === "Enter" ? "\r" : " ", modifiers });
    wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    await sleep(18);
  }
  async function tabTo(selector, reverse = false) {
    const visited = new Set();
    for (let i = 0; i < 150; i++) {
      if (await matches(selector)) return;
      visited.add(await js("document.activeElement.className || document.activeElement.tagName"));
      await key("Tab", reverse ? ["shift"] : []);
      assert.equal(await js("!!document.activeElement.closest('[inert], [hidden], [aria-hidden=true]')"), false, "Tab entered a hidden control");
    }
    throw Error("Cannot tab to " + selector + "; visited " + [...visited].join(", "));
  }
  async function tree() { return (await wc.debugger.sendCommand("Accessibility.getFullAXTree")).nodes.filter(node => !node.ignored); }
  async function focusIs(role, name) {
    const nodes = await tree();
    const node = nodes.find(node => node.role.value !== "RootWebArea" && node.properties?.some(p => p.name === "focused" && p.value.value === true));
    assert.equal(node?.role?.value, role, JSON.stringify([await focusDescription(), node?.role?.value, node?.name?.value]));
    assert.match(node.name.value, name);
  }
  async function namedControls() {
    const interactive = ["button", "checkbox", "combobox", "DisclosureTriangle", "link", "listbox", "menu", "menuitem", "menuitemradio", "menuitemcheckbox", "option", "radio", "slider", "spinbutton", "switch", "tab", "tablist", "textbox"];
    for (const node of await tree()) {
      if (!interactive.includes(node.role.value) || node.name?.value?.trim()) continue;
      const { outerHTML } = await wc.debugger.sendCommand("DOM.getOuterHTML", { backendNodeId: node.backendDOMNodeId });
      assert.fail("Unnamed " + node.role.value + ": " + outerHTML.slice(0, 350));
    }
  }
  const captures = process.env.AGENC_A11Y_CAPTURES;
  async function capture(name, selector = "document.activeElement") {
    const ring = await js("(() => { const s = getComputedStyle(" + selector + "); return [s.outlineStyle, parseFloat(s.outlineWidth), s.outlineColor] })()");
    assert.equal(ring[0], "solid", name + " lacks a focus ring");
    assert.ok(ring[1] >= 2, name + " lacks a visible ring: " + ring);
    if (captures) {
      await mkdir(captures, { recursive: true });
      await sleep(120);
      const png = await wc.capturePage();
      assert.ok(!png.isEmpty(), name);
      await writeFile(join(captures, name + ".png"), png.toPNG());
    }
  }
  async function load(theme, look = true) {
    const flag = look ? "1" : "0";
    await win.loadFile(join(process.env.AGENC_A11Y_TEST_DIR, "index.html"), { query: { picture: scenario === "git" ? "1" : "0", timeline: flag, outsideAgents: flag, theme, find: scenario === "find" ? "1" : scenario === "find details" ? "details" : "0" } });
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Accessibility.enable");
      await wc.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    }
    await until(() => exists(".composer textarea"), "Renderer startup");
    await until(() => js("!document.querySelector('.startup-loading')"), "Startup curtain");
    assert.equal(await js("document.documentElement.classList.contains('tl-look')"), look);
    assert.equal(await js("document.documentElement.classList.contains('theme-dark')"), theme !== "light");
    assert.equal(await js("document.documentElement.classList.contains('theme-glass')"), theme === "glass");
    await js("document.fonts.ready.then(() => true)");
    if (await js("document.querySelector('.app').classList.contains('sidebar-hidden')")) {
      await tabTo(".sidebar-reveal"); await key("Enter");
    }
    await tabTo('[data-session-id="mock-session-1"] .session-item-main');
    await focusIs("button", /Check the reading order/);
    await key("Enter");
    await until(() => exists(".session-meta"), "Open chat");
    if (look) assert.ok(await js("Array.from(document.querySelectorAll('.transcript-zone [aria-live], .transcript-zone [role=alert]')).every(el => !el.textContent.trim())"), "Opening history spoke a previous reply");
  }
  /** The window that picks files takes folders too only on a Mac. Elsewhere the folders have a line of their own below. */
  async function filesIsFirst() {
    const apart = await js("window.agenc.platform !== 'darwin'");
    await focusIs("menuitem", apart ? /^Files$/ : /^Files and folders$/);
    return apart;
  }
  async function menuControls(theme) {
    await load(theme);
    await tabTo(".composer textarea");
    await focusIs("combobox", /^Message$/);
    await capture("composer-" + theme, "document.activeElement.closest('.composer-inner')");
    await key("Tab");
    await focusIs("button", /^Add$/);
    await key("Enter");
    if (await filesIsFirst()) { await key("Down"); await focusIs("menuitem", /^Folders$/); }
    await key("Down"); await focusIs("menuitemcheckbox", /.+/);
    await namedControls();
    await key("Escape"); await focusIs("button", /^Add$/);
    await key("Down"); await key("Tab"); await focusIs("button", /Permissions/);
    await key("Enter"); await focusIs("menuitemradio", /.+/);
    await key("End"); await key("Escape"); await focusIs("button", /Permissions/);
    await tabTo(".mep-pill");
    await key("Down");
    await focusIs("menuitem", /Agent|Model/);
    if (!(await js("document.activeElement.textContent.startsWith('Model')"))) await key("Down");
    await focusIs("menuitem", /^Model/);
    await key("Enter");
    await focusIs("menuitemradio", /.+/);
    assert.ok(await matches('[aria-checked="true"]'));
    await key("Down");
    await capture("model-list-" + theme);
    await namedControls();
    await key("Escape"); await focusIs("button", /Model /);
    await until(async () => !await exists(".mep-menu"), "Picker closed");
  }

  const scenario = process.env.AGENC_A11Y_SCENARIO;
  if (scenario !== "themes" && scenario !== "legacy") await load("dark");
  const checks = {
    'themes': async () => {
      for (const theme of ["light", "glass", "dark"]) await menuControls(theme);
    },
    'git': async () => {
      await key("F", ["control"]);
      await until(() => matches(".scoped-find input"), "Find opened before Git");
      await tabTo(".git-panel-toggle");
      await key("Enter"); await focusIs("button", /Close the git panel/);
      await until(() => exists(".gitp-split-more"), "Git editors");
      await tabTo(".gitp-split-more"); await key("Enter");
      await focusIs("menuitemradio", /VS Code/);
      await key("End"); await focusIs("menuitemradio", /Zed/);
      await key("Enter"); await focusIs("button", /Pick an editor/);
      await tabTo('[aria-label="Diff scope"]'); await key("Down");
      await focusIs("option", /uncommitted/i); await key("End"); await focusIs("option", /one commit/i);
      await key("Escape"); await focusIs("combobox", /^Diff scope$/);
      await tabTo(".gitp-file-btn"); await key("Space");
      assert.ok(await matches('[aria-expanded="true"]'));
      // The expanded diff hides the chat. Collapse it before opening the picture.
      await key("Space"); await until(() => matches('[aria-expanded="false"]'), "Diff closed");
      await tabTo(".gitp-prs .git-row-open");
      await focusIs("button", /Open pull request #7, Update project notes/);
      await key("Tab"); await focusIs("button", /CI checks for #7/);
      await key("Enter"); await until(() => matches(".git-ci-auto input"), "CI controls");
      await focusIs("checkbox", /Auto-merge when ready/);
      assert.equal(await js("fixture.browser().visible"), false);
      await key("Escape"); await focusIs("button", /CI checks for #7/);
      assert.equal(await exists(".git-ci-pop"), false);
      assert.ok(await exists(".scoped-find"));
      await key("Enter"); await until(() => matches(".git-ci-auto input"), "CI reopened");
      await tabTo(".tl-picture");
      await key("Enter");
      await until(() => exists("dialog.tl-viewer[open]"), "Picture opened above CI");
      assert.ok(await exists(".git-ci-pop"));
      await key("Escape");
      await until(async () => !await exists("dialog.tl-viewer[open]"), "Picture closed first");
      assert.ok(await exists(".git-ci-pop"));
      assert.ok(await exists(".scoped-find"));
      await tabTo(".gitp-message");
      await key("Escape");
      assert.equal(await exists(".git-ci-pop"), false);
      assert.ok(await exists(".scoped-find"));
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      await namedControls();
      await tabTo(".gitp-icon-btn[title=Close]", true); await key("Enter");
      await focusIs("button", /Open the git panel/);
    },
    'browser': async () => {
      await tabTo('[aria-label="Open the browser"]'); await key("Enter");
      await until(() => matches('[role=tab][aria-selected=true]'), "Browser tab focused");
      await focusIs("tab", /^Guide$/);
      await key("Right"); await focusIs("tab", /^Reference$/);
      assert.equal(await js("fixture.browser().activeTabId"), "b");
      await key("Tab"); await focusIs("button", /^Close Reference$/);
      await key("Enter"); await focusIs("tab", /^Guide$/);
      await tabTo(".browser-url"); await focusIs("textbox", /^Page address$/);
      await key("F", ["control"]); assert.equal(await exists(".scoped-find"), false);
      await key("A", ["control"]); await wc.insertText("https://example.test/notes"); await key("Enter");
      assert.equal(await js("fixture.browser().url"), "https://example.test/notes");
      await tabTo(".browser-btn[title='Browser options']", true);
      await key("Enter"); await until(() => exists("dialog[open]"), "Sites dialog");
      await namedControls(); await key("Escape");
      await focusIs("button", /Browser options/);
      await tabTo(".browser-btn[title='Close browser']", true); await key("Enter");
      await focusIs("button", /Open the browser/);
    },
    'terminal': async () => {
      await tabTo('[aria-controls="chat-terminal-pane"]'); await key("Enter");
      await until(() => matches(".xterm-helper-textarea"), "Terminal input");
      await key("F", ["control"]); assert.equal(await exists(".scoped-find"), false);
      await key("F6", ["control"]); await focusIs("tab", /Terminal/i);
      await key("Tab"); await focusIs("button", /Close terminal/i);
      await key("Tab"); await focusIs("button", /New terminal/i); await key("Enter");
      await until(() => matches(".xterm-helper-textarea"), "Second terminal input");
      await key("F6", ["control"]); await key("Home"); await focusIs("tab", /^Terminal$/);
      await key("End"); await focusIs("tab", /^Terminal 2$/);
      await key("Delete"); await focusIs("tab", /^Terminal$/);
      await tabTo('[aria-label="Open the browser"]', true); await key("Enter");
      await until(() => matches("#chat-browser-pane [role=tab]"), "Second pane opened");
      await key("Tab", ["shift"]); await focusIs("separator", /^Pane heights$/);
      const before = await js("Number(document.activeElement.getAttribute('aria-valuenow'))");
      await key("Down");
      assert.equal(await js("Number(document.activeElement.getAttribute('aria-valuenow'))"), before + 5);
      await tabTo(".browser-btn[title='Close browser']"); await key("Enter");
      await tabTo(".terminal-pane [title='Close terminal']"); await key("Enter");
      await focusIs("button", /Open a terminal/);
    },
    'sidebar and Market': async () => {
      await tabTo(".session-menu-btn");
      await key("Enter");
      // SessionMenu moves focus on its first animation frame.
      await until(() => matches(".session-menu .menu-pin-action"), "Session menu focused");
      await focusIs("menuitemcheckbox", /Pin|Unpin/i);
      await key("Down"); await focusIs("menuitem", /Rename/i);
      await key("Enter"); await focusIs("textbox", /^Rename session$/);
      await key("Tab"); await focusIs("button", /^Cancel$/);
      await key("Tab"); await focusIs("button", /^Save$/);
      await key("Escape"); await until(() => matches(".session-menu-btn"), "Return to sidebar row");
      await tabTo(".project-toggle[aria-keyshortcuts]");
      await key("F10", ["shift"]); await until(() => matches("#sidebar-project-menu [role=menuitem]"), "Project options");
      await namedControls(); await key("Escape"); await until(() => matches(".project-toggle"), "Return to project");
      await tabTo(".side-primary button:nth-last-child(1)");
      await focusIs("button", /Market/);
      await key("Enter"); await until(() => exists("#market-tab-home"), "Practice Market ready");
      await tabTo("#market-tab-home"); await key("Right"); await focusIs("tab", /^Hire/);
      await key("End"); await focusIs("tab", /^Notifications/);
      assert.ok(await matches('[aria-selected=true]'));
      await key("Left"); await focusIs("tab", /^Jobs/);
      assert.ok(await matches('[aria-selected=true]'));
      await key("Tab"); await focusIs("tab", /Paying for/);
      await key("Right"); await focusIs("tab", /Working on/);
      await namedControls();
    },
    'find': async () => {
      await tabTo(".composer textarea");
      await wc.insertText("receipt in an unsent draft");
      const find = () => key("F", ["control"]); // devMock reports Linux
      const count = () => js("document.querySelector('.scoped-find output')?.textContent");
      const active = () => js("[...CSS.highlights.get('chat-find-active')][0].toString()");
      await find();
      await until(() => matches(".scoped-find input"), "Find focuses its search box");
      await focusIs("searchbox", /Find in chat/);
      await wc.insertText("receipt");
      await until(async () => await count() === "1 of 3", "Only message text should match");
      assert.equal(await active(), "receipt");
      await key("Enter");
      assert.equal(await count(), "2 of 3");
      assert.equal(await active(), "Receipt");
      // A long timeline replaces placeholder row heights as it scrolls.
      await js("new Promise(resolve => { let frames = 14; function tick() { if (--frames) requestAnimationFrame(tick); else resolve(true); } tick(); })");
      assert.ok(await js(`(() => {
        const hit = [...CSS.highlights.get("chat-find-active")][0].getBoundingClientRect();
        const view = document.querySelector(".transcript").getBoundingClientRect();
        return hit.top >= view.top && hit.bottom <= view.bottom;
      })()`), "Active hit should stay on screen");
      await key("Enter", ["shift"]);
      await key("Enter", ["shift"]);
      assert.equal(await count(), "3 of 3");
      assert.equal(await active(), "RECEIPT");
      await key("Enter");
      assert.equal(await count(), "1 of 3");
      await key("Escape");
      assert.ok(await matches(".composer textarea"));
      assert.equal(await exists(".scoped-find"), false);
      assert.equal(await js("CSS.highlights.has('chat-find') || CSS.highlights.has('chat-find-active')"), false);
      assert.equal(await js("fixture.calls()"), 0);
    },
    'find details': async () => {
      await until(() => exists(".previous-chat-segment .msg-user-text"), "Previous segment");
      await until(() => exists(".message-file-link"), "Inline filename");
      await until(() => exists(".md-table-scroll"), "Wide table");
      await js(`(() => {
        const output = document.createElement("div");
        output.className = "code-run-output";
        output.textContent = "printed only";
        document.querySelector(".message-file-link").closest(".md").append(output);
        return true;
      })()`);
      await tabTo(".composer textarea");
      const count = () => js("document.querySelector('.scoped-find output')?.textContent");
      const find = () => key("F", ["control"]); // devMock reports Linux
      await find();
      await wc.insertText("Archived");
      assert.equal(await count(), "1 of 2");
      await key("Enter");
      assert.equal(await count(), "2 of 2");
      assert.equal(await js("document.querySelector('.transcript').scrollHeight <= document.querySelector('.transcript').clientHeight"), true);
      assert.equal(await exists(".jump-bottom"), false);
      await find(); await wc.insertText("report.csv");
      assert.equal(await count(), "1 of 1");
      await find(); await wc.insertText("printed only");
      assert.equal(await count(), "No matches");
      // Put only the first fragment of a formatted match inside the right edge.
      assert.ok(await js(`(() => {
        const box = document.querySelector(".md-table-scroll");
        const cell = box.querySelector("tbody td:last-child");
        const range = document.createRange();
        range.selectNodeContents(cell);
        const edge = box.getBoundingClientRect().right;
        box.scrollLeft += (range.getClientRects()[0].right - edge + 4) * box.offsetWidth / box.getBoundingClientRect().width;
        return range.getClientRects()[0].right <= edge && range.getBoundingClientRect().right > edge;
      })()`));
      await find(); await wc.insertText("farcolumn");
      assert.equal(await count(), "1 of 1");
      await until(() => js(`(() => {
        const box = document.querySelector(".md-table-scroll");
        const view = box.getBoundingClientRect();
        const hit = [...CSS.highlights.get("chat-find-active")][0].getBoundingClientRect();
        return box.scrollLeft > 0 && hit.left >= view.left - 1 && hit.right <= view.right + 1;
      })()`), "Offscreen table column revealed");
      assert.equal(await exists(".jump-bottom"), false);
      await find(); await wc.insertText("Melbourne");
      assert.equal(await count(), "1 of 24");
      await until(() => js("document.querySelector('.md-table-scroll').scrollLeft < 1"), "First cell revealed again");
      await tabTo(".tl-restore-button"); await key("Enter");
      await until(() => exists('.tl-restore-pop[role="dialog"]'), "Restore opened");
      assert.ok(await matches(".tl-restore-button"), "Focus stays on the trigger");
      await key("Escape");
      await until(async () => !await exists(".tl-restore-pop"), "Restore closed first");
      assert.equal(await count(), "1 of 24");
      await tabTo(".add-btn"); await key("Enter");
      await filesIsFirst();
      await key("Escape"); await focusIs("button", /^Add$/);
      assert.equal(await count(), "1 of 24");
      await key("K", ["control"]);
      await until(() => exists(".search-overlay"), "Palette opened");
      await key("Escape");
      await until(async () => !await exists(".search-overlay"), "Palette closed");
      assert.equal(await count(), "1 of 24");
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      // Test both shortcut conventions regardless of the host OS.
      const shortcut = (platform, ctrlKey, metaKey) => js(`(() => {
        window.agenc.platform = "${platform}";
        return !window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: ${ctrlKey}, metaKey: ${metaKey}, cancelable: true }));
      })()`);
      assert.equal(await shortcut("darwin", true, false), false);
      assert.equal(await shortcut("darwin", true, true), false);
      assert.equal(await shortcut("darwin", false, true), true);
      await key("Escape");
      assert.equal(await shortcut("win32", false, true), false);
      assert.equal(await shortcut("win32", true, false), true);
      await key("Escape");
    },
    'find approval': async () => {
      await tabTo(".composer textarea");
      await wc.insertText("Review notes and compare notes"); await key("Enter");
      await until(() => js("fixture.calls() === 1"), "First send");
      await js("fixture.read(), fixture.approve()");
      await until(() => exists('.tl-ask .permission-request[role="dialog"]'), "Inline approval");
      await tabTo(".tl-ask .permission-decision");
      await key("X");
      assert.ok(await matches(".composer textarea"), "Typing still reaches the composer");
      await key("F", ["control"]);
      await until(() => matches(".scoped-find input"), "Find opens with approval pending");
      await wc.insertText("notes");
      await until(() => js("document.querySelector('.scoped-find output').textContent === '1 of 2'"), "Both matches with the approval still open");
      await key("Enter");
      assert.equal(await js("document.querySelector('.scoped-find output').textContent"), "2 of 2");
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      assert.ok(await exists(".tl-ask .permission-request"));
      assert.equal(await js("fixture.decisions.length"), 0);

      await key("F", ["control"]);
      await until(() => matches(".scoped-find input"), "Find reopened with approval pending");
      await tabTo(".git-panel-toggle"); await key("Enter");
      await until(() => exists(".git-ci-chip"), "Git checks loaded");
      await tabTo(".git-ci-chip"); await key("Enter");
      await until(() => matches(".git-ci-auto input"), "CI controls");
      await tabTo(".tl-ask .permission-decision"); await focusIs("button", /^Deny$/);
      assert.ok(await exists(".git-ci-pop"));
      await key("Escape");
      assert.equal(await exists(".git-ci-pop"), false, "Escape on the inline approval closes CI");
      assert.ok(await exists(".scoped-find"));
      await focusIs("button", /^Deny$/);
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      assert.ok(await exists(".tl-ask .permission-request"));
      assert.equal(await js("fixture.decisions.length"), 0);
    },
    'find queue': async () => {
      await tabTo(".composer textarea");
      await wc.insertText("First request"); await key("Enter");
      await until(() => js("fixture.calls() === 1"), "First send");
      await wc.insertText("Original queued message"); await key("Enter");
      await until(() => exists(".queue-row"), "Message queued");
      await key("F", ["control"]);
      await until(() => matches(".scoped-find input"), "Find opened");
      const more = '.queue-act[title="More"]';
      await tabTo(more); await key("Enter");
      await until(() => exists(".queue-menu"), "More opened");
      await key("Escape");
      await until(async () => !await exists(".queue-menu"), "More closed first");
      assert.ok(await exists(".scoped-find"));
      await key("Enter");
      await until(() => exists(".queue-menu-item"), "More reopened");
      await js("document.querySelector('.queue-menu-item').click()");
      await until(() => matches(".queue-input"), "Editing message");
      await wc.insertText("discard me");
      assert.ok(await js("document.querySelector('.queue-input').value.includes('discard me')"));
      await key("Escape");
      await until(() => exists(".queue-text"), "Edit cancelled");
      assert.equal(await js("document.querySelector('.queue-text').textContent"), "Original queued message");
      assert.ok(await exists(".scoped-find"));
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      assert.equal(await js("fixture.calls()"), 1);
    },
    'turns': async () => {
      await tabTo(".composer textarea");
      const accessible = await tree();
      for (const [name, role, live] of [["Answer", "status", "polite"], ["Turn activity", "status", "polite"], ["Turn error", "alert", "assertive"]]) {
        const region = accessible.find(node => node.role.value === role && node.name?.value === name);
        assert.ok(region, name + " live region missing from the accessibility tree");
        assert.equal(region.properties.find(p => p.name === "live")?.value.value, live);
        assert.equal(region.properties.find(p => p.name === "atomic")?.value.value, true);
      }
      await wc.insertText("Summarize the notes"); await key("Enter");
      await until(() => js("fixture.calls() === 1"), "First send");
      await js(`(() => {
        window.spoken = {};
        for (const name of ["Answer", "Turn activity", "Turn error"]) {
          const el = document.querySelector('[aria-live][aria-label="' + name + '"], [role=alert][aria-label="' + name + '"]');
          const log = window.spoken[name] = [];
          new MutationObserver(() => { if (el.textContent) log.push(el.textContent) }).observe(el, { childList:true, characterData:true, subtree:true });
        }
        fixture.read(); fixture.approve();
      })()`);
      await tabTo(".tl-ask .permission-decision");
      await namedControls();
      await until(() => js('spoken["Turn activity"].includes("Waiting for you")'), "Approval announced");
      await focusIs("button", /^Deny$/); await key("Tab"); await focusIs("button", /^Allow once$/); await key("Enter");
      await until(() => js("fixture.decisions.length === 1"), "Permission answered");
      await js("fixture.ask()"); await until(() => matches(".tl-ask-panel .perm-choice"), "Question focused");
      await namedControls();
      await focusIs("button", /^List$/);
      await key("Tab"); await focusIs("button", /^Table$/);
      await capture("question-dark");
      await key("Enter");
      await tabTo(".tl-ask-panel .ask-send"); await key("Enter");
      await until(() => js("fixture.decisions.length === 2"), "Question answered");
      await js("fixture.backoff()");
      await until(() => js('spoken["Turn activity"].some(line => line.includes("limiting requests"))'), "Retry reason announced");
      await sleep(1200);
      assert.equal(await js('spoken["Turn activity"].filter(line => line.includes("limiting requests")).length'), 1, "Reading the retry countdown repeated the reason");
      await js('fixture.write("The notes ")');
      for (const word of ["cover ", "keyboard ", "access. "]) { await js("fixture.write(" + JSON.stringify(word) + ")"); await sleep(35); }
      await until(() => js('spoken.Answer.includes("The notes cover keyboard access.")'), "Streamed sentence announced");
      await js('fixture.write("All checks passed")');
      await js('fixture.finish("The notes cover keyboard access. All checks passed")');
      await until(() => js('spoken.Answer.includes("All checks passed")'), "Final tail announced");
      assert.deepEqual(await js("spoken.Answer"), ["The notes cover keyboard access.", "All checks passed"]);
      assert.ok(!(await js('spoken["Turn activity"]')).some(line => /tok\/s|\d+s/.test(line)));
      await tabTo(".tl-fold .tl-work-head");
      await key("Enter"); assert.ok(await matches('[aria-expanded=true]'));
      await key("Space"); assert.ok(await matches('[aria-expanded=false]'));
      await tabTo(".composer textarea"); await wc.insertText("Retry the report"); await key("Enter");
      await until(() => js("fixture.calls() === 2"), "Second send");
      await js("fixture.fail()");
      await until(() => js('spoken["Turn error"].length === 1'), "New failure announced");
      await js("fixture.fail()"); await sleep(200);
      assert.deepEqual(await js('spoken["Turn error"]'), ["The provider could not finish the answer."]);
      await tabTo(".tl-end button"); await focusIs("button", /^Retry$/);
      await key("Tab"); await focusIs("button", /^Change model$/);
      await key("Enter"); await until(() => matches(".mep-row-main"), "Recovery opened the focused picker");
      await key("Escape"); await focusIs("button", /Model /);
      await tabTo(".tl-end button"); await key("Enter");
      await until(() => js("fixture.calls() === 3"), "Retry admitted");
      await js('fixture.fail("Model not found.")');
      await until(() => exists('.session-notice-text[role="alert"]'), "Model error announced");
      assert.deepEqual(await js("Array.from(document.querySelectorAll('[role=alert]'), el => el.textContent.trim()).filter(Boolean)"), ["Model not found."]);
    },
    'find links': async () => {
      await load("light", false);
      await tabTo(".link-card-open-btn");
      await key("F", ["control"]);
      assert.ok(await matches(".scoped-find input"));
      await tabTo(".link-card-open-btn");
      await key("Enter");
      await until(() => exists(".link-card-menu"), "Open in menu");
      assert.equal(await js("fixture.browser().visible"), false);
      await key("Escape");
      assert.equal(await exists(".link-card-menu"), false);
      assert.ok(await exists(".scoped-find"));
      assert.ok(await matches(".link-card-open-btn"));
      await key("Escape");
      assert.equal(await exists(".scoped-find"), false);
      assert.ok(await matches(".link-card-open-btn"));
    },
    'find notes': async () => {
      await tabTo(".composer textarea");
      await wc.insertText("Review the route"); await key("Enter");
      await until(() => js("fixture.calls() === 1"), "First send");
      await js('fixture.note(), fixture.read(), fixture.finish("Route ready.")');
      await until(() => exists(".tl-fold .tl-work-head"), "Folded work");
      await key("F", ["control"]); await wc.insertText("waypoint");
      const count = () => js("document.querySelector('.scoped-find output').textContent");
      assert.equal(await count(), "No matches");
      await tabTo(".tl-fold .tl-work-head"); await key("Enter");
      await until(() => exists(".tl-note > .md"), "Assistant note visible");
      await until(async () => await count() === "1 of 1", "Expanded note searchable");
      assert.ok(await js('[...CSS.highlights.get("chat-find-active")][0].startContainer.parentElement.closest(".tl-note") !== null'));
      await key("Enter");
      await until(async () => await count() === "No matches", "Collapsed note excluded");
    },
    'find chart': async () => {
      await tabTo(".composer textarea");
      await wc.insertText("Plot the series"); await key("Enter");
      await until(() => js("fixture.calls() === 1"), "First send");
      const categories = Array.from({ length: 40 }, (_, i) => "Region " + (i + 1));
      const chart = { version: 1, kind: "category", title: "Sales", categories,
        series: [{ name: "Units", type: "bar", data: categories.map((_, i) => i + 701) }] };
      const text = ["```chart", JSON.stringify(chart), "```"].join("\n");
      await js("fixture.finish(" + JSON.stringify(text) + ")");
      await until(() => exists(".rich-chart-actions button"), "Chart rendered");
      await js("document.querySelector('.rich-chart-actions button').click()");
      await until(() => exists(".rich-chart-table-scroll"), "Data expanded");
      await key("F", ["control"]); await wc.insertText("740");
      await until(() => js(`(() => {
        const range = CSS.highlights.get("chat-find-active")?.values().next().value;
        if (!range) return false;
        const cell = range.startContainer.parentElement.closest(".rich-chart-table-scroll");
        if (!cell || !cell.scrollTop) return false;
        const hit = range.getBoundingClientRect();
        return [cell, cell.closest(".transcript")].every(el => {
          const view = el.getBoundingClientRect();
          return hit.top >= view.top && hit.bottom <= view.bottom;
        });
      })()`), "Last chart row visible in both scrollers");
      await key("F", ["control"]); await wc.insertText("701");
      await until(() => js("document.querySelector('.rich-chart-table-scroll').scrollTop < 1"), "First row visible again");
      // The match is inside the scroll box, but behind the sticky header.
      await js("document.querySelector('.rich-chart-table-scroll').dispatchEvent(new WheelEvent('wheel', { bubbles: true }))");
      assert.ok(await js(`(() => {
        const box = document.querySelector(".rich-chart-table-scroll");
        const row = box.querySelector("tbody tr:nth-child(20) td");
        const range = document.createRange();
        range.selectNodeContents(row);
        const view = box.getBoundingClientRect();
        box.scrollTop += (range.getBoundingClientRect().top - view.top - 2) * box.offsetHeight / view.height;
        const hit = range.getBoundingClientRect();
        return row.textContent === "720" && hit.top >= view.top && hit.top < box.querySelector("thead th").getBoundingClientRect().bottom;
      })()`));
      await key("F", ["control"]); await wc.insertText("720");
      await until(() => js(`(() => {
        const box = document.querySelector(".rich-chart-table-scroll");
        const range = [...CSS.highlights.get("chat-find-active")][0];
        const hit = range.getBoundingClientRect();
        return range.toString() === "720" && hit.top >= box.querySelector("thead th").getBoundingClientRect().bottom &&
          hit.bottom <= box.getBoundingClientRect().bottom;
      })()`), "Match clear of sticky header");
    },
    'legacy': async () => {
      await load("light", false);
      assert.equal(await exists('[aria-label="Turn activity"], .pane-tab-list, .git-panel-toggle'), false);
      await key("F", ["control"]);
      await until(() => matches(".scoped-find input"), "Legacy Find opened");
      await tabTo(".add-btn"); await key("Enter");
      assert.equal(await exists('.add-menu[role="menu"]'), false);
      assert.ok(await exists(".composer-add-menu"));
      await key("Escape");
      assert.equal(await exists(".composer-add-menu"), false);
      assert.ok(await exists(".scoped-find"));
    },
  };
  await checks[scenario]();
  assert.deepEqual(rendererErrors, [], "Renderer errors");
  win.destroy();
}
app.whenReady().then(run).then(() => app.quit(), error => { console.error(error.stack || error); app.exit(1); });
