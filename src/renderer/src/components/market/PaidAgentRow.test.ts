import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CODEX_PLAN_PAID_JOBS } from "../../../../shared/paidAgent.js";
import { PaidAgentRow, paidAgentOptions } from "./PaidAgentRow.js";

type Paid = Parameters<typeof paidAgentOptions>[0];
/** The agent list as the menu holds it: the closed menu draws only the chosen agent. */
const options = (state: Paid) => paidAgentOptions(state, (id) => state.images?.some((image) => image.id === id));
const option = (state: Paid, value: string) => options(state).find((each) => each.value === value);
/** The row with its agent menu taken out: its button is the menu, not an action. */
const withoutMenu = (html: string) => html.replace(/<div class="select">.*?<\/button><\/div>/s, "");
const trigger = (html: string) => html.match(/class="select-label"[^>]*>([^<]*)</)?.[1];

it("shows the default, the installed image and the saved login without returning a secret", () => {
  const row = (choice: "core" | "claude-code", available: boolean) =>
    renderToStaticMarkup(createElement(PaidAgentRow, { state: { choice, available }, onSaved: () => {} }));
  expect(trigger(row("core", true))).toBe("AgenC Core (API key)");
  expect(option({ choice: "core", available: false }, "claude-code")?.disabled).toBe(true);
  expect(option({ choice: "core", available: true }, "claude-code")?.disabled).toBe(false);
  const saved = row("claude-code", true);
  expect(trigger(saved)).toBe("Claude Code");
  expect(saved).toContain("Uses your Claude Code login on this computer.");
  expect(saved).not.toContain('type="password"');
});

it("offers Codex on a key with its image and gates ChatGPT on registration", () => {
  const state = (codexAvailable: boolean, chatgptConfigured: boolean): Paid => ({ choice: "core", available: true, codexAvailable, chatgptConfigured });
  expect(option(state(true, false), "codex-api")?.disabled).toBe(false);
  expect(option(state(false, false), "codex-api")?.disabled).toBe(true);
  expect(option(state(true, false), "codex-plan")?.disabled).toBe(true);
  expect(option(state(true, true), "codex-plan")?.disabled).toBe(false);
});

it("lists installed paid profiles and keeps a missing selection visible", () => {
  const state = {
    choice: "grok" as const,
    available: false,
    profiles: [
      { id: "opencode" as const, saved: true },
      { id: "hermes" as const, saved: false },
      { id: "antigravity" as const, saved: true },
    ],
  };
  const labels = options(state).map((each) => each.label);
  expect(labels).toContain("OpenCode (API key)");
  expect(labels).toContain("Hermes Agent");
  expect(labels.join("|")).toContain("Gemini API key");
  expect(option(state, "grok")?.disabled).toBe(true);
  expect(labels.join("|")).not.toContain("Google Cloud business");
  expect(labels.join("|")).not.toContain("Pi (");
  expect(trigger(renderToStaticMarkup(createElement(PaidAgentRow, { state, onSaved: () => {} })))).toBe("Grok Build");
});

it("offers the selected missing image before asking for its login", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice:"codex-api", available:false, codexAvailable:false,
      images:[{id:"codex",name:"Codex",group:"codex",bytes:113774592,have:0,installed:false}] },
    onSaved:() => {},
  }));
  expect(html).toContain("Download Codex&#x27;s room (109 MB)");
  expect(html).not.toContain("Replace login");
});

it("offers a newer Claude Code room beside the one that is in use", () => {
  const row = (newer: boolean) => renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice: "claude-code", available: true,
      images: [{ id: "claude-code", name: "Claude Code", group: "claude-code", bytes: 160608256, have: 0, installed: true, ...(newer && { newer: true as const }) }] },
    onSaved: () => {},
  }));
  expect(row(true)).toContain("In use for paid jobs. The new room takes longer jobs.");
  expect(row(true)).toContain("Download the new room (153 MB)");
  expect(row(true)).toContain("Uses your Claude Code login on this computer.");
  expect(row(false)).not.toContain("new room");
});

it("shows one shared download and keeps its removal away from the active login", () => {
  const images = [
    {id:"grok" as const, name:"Grok Build", group:"acp" as const, installed:true, bytes:336232448, have:0},
    {id:"opencode" as const, name:"OpenCode", group:"acp" as const, installed:true, bytes:336232448, have:0},
  ];
  const row = (choice:"core" | "opencode-go") => renderToStaticMarkup(createElement(PaidAgentRow,{
    state:{choice,available:false,images},onSaved:()=>{},
  }));
  expect(row("core").match(/market-agent-image/g)).toHaveLength(1);
  expect(row("core")).toContain("Remove Grok Build");
  expect(row("opencode-go")).toContain("In use for paid jobs.");
  expect(row("opencode-go")).not.toContain("Remove OpenCode");
});

it("offers to finish checking when all download bytes are already saved", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice:"codex-api", available:false, codexAvailable:false,
      images:[{id:"codex",name:"Codex",group:"codex",bytes:113774592,have:113774592,installed:false}] },
    onSaved:() => {},
  }));
  expect(html).toContain("Finish installing Codex&#x27;s room");
  expect(html).not.toContain("MB left");
});

it("offers to resume a cut base without offering to discard another room's files", () => {
  const image = {
    id: "codex" as const, name: "Codex", group: "codex" as const,
    bytes: 120 * 1024 ** 2, have: 0, partialBase: true, installed: false,
  };
  const html = renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice: "codex-api", available: false, images: [image] }, onSaved: () => {},
  }));
  expect(html).toContain("Resume Codex&#x27;s room (120 MB left)");
  expect(html).not.toContain("Discard");
});

it("offers the Pi room download before asking for a Pi key", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice: "pi-openai", available: false,
      profiles: [{ id: "pi-openai", saved: false }],
      images: [{ id: "pi", name: "Pi", group: "pi", bytes: 52576256, have: 0, installed: false }] },
    onSaved: () => {},
  }));
  expect(html).toContain("Download Pi&#x27;s room (50 MB)");
  expect(html).not.toContain("Replace login");
});

it("says which own login a connected Claude Code or Codex row uses, with no token field", () => {
  const html = (choice: "claude-code" | "codex-plan") => renderToStaticMarkup(createElement(PaidAgentRow,
    { state:{choice, available:true, codexAvailable:true, chatgptConfigured:true}, onSaved:() => {} }));
  expect(html("claude-code")).toContain("Uses your Claude Code login on this computer.");
  // While the plan takes no paid jobs its row says why instead (codexPlanOff.test.ts).
  if (CODEX_PLAN_PAID_JOBS) expect(html("codex-plan")).toContain("Uses your Codex login on this computer (ChatGPT plan).");
  else expect(html("codex-plan")).not.toContain("Uses your Codex login");
  for (const choice of ["claude-code", "codex-plan"] as const) {
    expect(html(choice)).not.toMatch(/setup-token|setup token|<input|Replace login/);
    expect(html(choice)).not.toContain("—");
  }
});

it("a Grok Build row with its own key on this computer shows no paste field", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow, { state:{choice:"grok", available:true,
    profiles:[{id:"grok", saved:true, own:"Uses your Grok Build key on this computer (xAI)."}]}, onSaved:() => {} }));
  expect(html).toContain("Uses your Grok Build key on this computer (xAI).");
  expect(html).not.toMatch(/<input|Replace login/);
});

it("says in plain words how to fix a refused own login, with no sign-in of its own (0.1.25)", () => {
  const html = (refused: boolean) => renderToStaticMarkup(createElement(PaidAgentRow,
    { state:{choice:"claude-code", available:true, refused}, onSaved:() => {} }));
  expect(html(true)).toContain("Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in. If Claude Code is not installed, install it first. Then pick another agent here, then Claude Code again.");
  expect(withoutMenu(html(true))).not.toContain("<button");
  expect(html(false)).not.toContain("could not use your saved Claude Code login");
  expect(html(false)).not.toContain("Check again");
  expect(html(false)).toContain("Uses your Claude Code login on this computer.");
});

it("a refused login that signing in cannot help shows its own line and no sign-in button", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow,
    { state:{choice:"claude-code", available:true, refused:true, refusedLine:"Claude Code keeps its login in overflow items, which Desktop does not read. Choose another agent for paid jobs."}, onSaved:() => {} }));
  expect(html).toContain("Claude Code keeps its login in overflow items");
  expect(html).not.toContain("Check again");
  expect(html).not.toContain("Sign in to Claude Code");
});

// The same for the ChatGPT plan, while it takes paid jobs: every release from 0.1.25 (off in 0.1.22 to 0.1.24 and in a
// throwaway test build with AGENC_CODEX_PLAN_PAID_JOBS=0, when its row says why not, codexPlanOff.test.ts).
it.runIf(CODEX_PLAN_PAID_JOBS)("a refused ChatGPT plan login that signing in cannot help shows its own line and no sign-in button", () => {
  const html = renderToStaticMarkup(createElement(PaidAgentRow,
    { state:{choice:"codex-plan", available:true, codexAvailable:true, chatgptConfigured:true, refused:true, refusedLine:"Codex keeps its login in the OS keyring, which Desktop does not read. Choose another agent for paid jobs."}, onSaved:() => {} }));
  expect(html).toContain("Codex keeps its login in the OS keyring");
  expect(html).not.toContain("Check again");
  expect(html).not.toContain("Sign in to Codex");
});

import { roomMissing, usesOwnCredential } from "./paidAgentChoice.js";
describe("choosing an agent before its room is downloaded", () => {
  const image = (id: string, installed: boolean) => ({ id, name: id, group: id, bytes: 100_000_000, have: 0, installed }) as never;
  const state = (installed: boolean, extra = {}) => ({ choice: "core", available: true, codexAvailable: installed, chatgptConfigured: true,
    images: [image("claude-code", installed), image("codex", installed), image("grok", installed)], profiles: [{ id: "grok", saved: false, own: "Uses your Grok Build key on this computer (xAI)." }], ...extra }) as never;
  it("shows the room's download first for Claude Code, ChatGPT plan and an own key, and saves nothing", () => {
    for (const agent of ["claude-code", "codex-plan", "grok"] as const) {
      expect(usesOwnCredential(state(false), agent)).toBe(true);
      expect(roomMissing(state(false), agent)).toBe(true);
      expect(roomMissing(state(true), agent)).toBe(false);
    }
  });
  it("Antigravity business is an own-credential agent: chosen with its room missing it waits for the download", () => {
    const st = { ...(state(false) as object), images: [image("antigravity", false)] } as never;
    expect(usesOwnCredential(st, "antigravity-business")).toBe(true);
  });
  it("the picker row shows the download, no paste field and no save error, for an own-login agent whose room is missing", () => {
    const html = renderToStaticMarkup(createElement(PaidAgentRow, { state: { ...(state(false) as object), choice: "claude-code" } as never, onSaved: () => {} }));
    expect(html).toMatch(/Download .*room/);
    expect(html).not.toMatch(/<input|could not be saved|not signed in/);
  });
});

it("Antigravity business: the row names the project agy's login holds and shows no project field; it asks only when there is none", () => {
  const row = (own?: string) => renderToStaticMarkup(createElement(PaidAgentRow, { state: { choice: "antigravity-business", available: true,
    profiles: [{ id: "antigravity-business", saved: false, ...(own && { own }) }] } as never, onSaved: () => {} }));
  const withProject = row("Uses your Antigravity login on this computer (Google Cloud project my-project-123).");
  expect(withProject).toContain("Google Cloud project my-project-123");
  expect(withProject).not.toMatch(/<input|Enter your Google Cloud project ID/);
});

import { businessRefusalView, NEEDS_PROJECT_LINE } from "./paidAgentChoice.js";
import { AGY_NEEDS_PROJECT } from "../../../../main/market/hostLogin/agy.js";
describe("Antigravity business: what the row shows after a refusal (R16-3)", () => {
  it("the project form only for exactly the project line, which is the main process's own line", () => {
    expect(NEEDS_PROJECT_LINE).toBe(AGY_NEEDS_PROJECT);
    expect(businessRefusalView(NEEDS_PROJECT_LINE, { signIn: false })).toBe("project-form");
  });
  it("no login: the line with the sign-in button; a consumer login or a missing tool: the line alone", () => {
    expect(businessRefusalView("Sign in to Antigravity again.", { signIn: true })).toBe("line-with-sign-in");
    expect(businessRefusalView("Use a Google business account. Consumer Google plans are not accepted.", { signIn: false })).toBe("line");
    expect(businessRefusalView("Install the libsecret-tools package so Desktop can read your Antigravity login.", { signIn: false })).toBe("line");
    expect(businessRefusalView("Something else", null)).toBe("line");
  });
});

import { notSignedInLine } from "./PaidAgentRow.js";
import { startingModels } from "../../../../shared/paidModels.js";
describe("a refused own login in Settings > Market (0.1.25: the sign-in from here moved to 0.1.26)", () => {
  it("names the program to sign in with, and what happens then, for the saved choice and for one not saved", () => {
    expect(notSignedInLine("codex-plan", true)).toBe("Paid jobs could not use your saved Codex login. Open Codex and sign in. If Codex is not installed, install it first. Then pick another agent here, then the ChatGPT plan again.");
    expect(notSignedInLine("claude-code", true)).toBe("Paid jobs could not use your saved Claude Code login. Open Claude Code and sign in. If Claude Code is not installed, install it first. Then pick another agent here, then Claude Code again.");
    expect(notSignedInLine("codex-plan", false)).toBe("Codex is not signed in on this computer. Open Codex and sign in. After you sign in, click Check again.");
    expect(notSignedInLine("claude-code", false)).toBe("Claude Code is not signed in on this computer. Open Claude Code and sign in. After you sign in, click Check again.");
    for (const agent of ["codex-plan", "claude-code"] as const) for (const saved of [true, false])
      expect(notSignedInLine(agent, saved)).not.toMatch(/[–—]|\breal\b/);
  });

  it.runIf(CODEX_PLAN_PAID_JOBS)("shows the plan's refused login as plain text, with no button", () => {
    const html = renderToStaticMarkup(createElement(PaidAgentRow,
      { state: { choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true, refused: true }, onSaved: () => {} }));
    expect(html).toContain("Paid jobs could not use your saved Codex login. Open Codex and sign in. If Codex is not installed, install it first. Then pick another agent here, then the ChatGPT plan again.");
    expect(withoutMenu(html)).not.toContain("<button");
  });

  it("opens no sign-in and listens for none: the row has no code for it", () => {
    const row = readFileSync(join(__dirname, "PaidAgentRow.tsx"), "utf8");
    expect(row).not.toMatch(/outsideAgentSignIn|onOutsideSignInChanged|outsideAgentsSignIn|Sign in to \{/);
  });

  it("says what a job has to leave for the plan's chosen model, as the wallet admits it", () => {
    const row = renderToStaticMarkup(createElement(PaidAgentRow, { onSaved: () => {},
      state: { choice: "codex-plan", available: true, codexAvailable: true, chatgptConfigured: true, model: startingModels["codex-plan"] } }));
    if (!CODEX_PLAN_PAID_JOBS) return expect(row).not.toContain("USDC");
    expect(row).toContain("A job has to leave at least 0.01 USDC for the model. A job may take up to 13 minutes.");
  });
});

it("offers the dsh room and its existing login without a second sign-in", () => {
  const row = (installed: boolean, unavailable?: string) => renderToStaticMarkup(createElement(PaidAgentRow, {
    state: { choice: "dsh", available: false, model: startingModels.dsh,
      profiles: [{ id: "dsh", saved: false, ...(unavailable ? { unavailable } : { own: "Uses your dsh login." }) }],
      images: [{ id: "dsh", name: "DeepSeek Harness", group: "dsh", installed, bytes: 146255872, have: 0 }] },
    onSaved: () => {},
  }));
  expect(row(false)).toContain("DeepSeek Harness room");
  expect(row(false)).toContain("Download room (139 MB)");
  expect(row(false)).toContain("Paid jobs use your dsh login on this computer.");
  expect(row(true)).toContain("Uses your dsh login.");
  expect(row(true)).toContain("DeepSeek V4.1 Flash");
  expect(row(true)).toContain("A job has to leave at least 0.10 USDC for the model.");
  expect(row(false)).not.toContain("USDC");
  const missing = row(true, "Check dsh.");
  expect(missing).toContain("Check dsh.");
  for (const html of [row(true), missing]) expect(html).not.toMatch(/password|Replace login|Save login|Check again/);
});
