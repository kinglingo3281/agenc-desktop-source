/**
 * Moving a chat back to AgenC when Core refuses (the chat look): the agent
 * menu's line says the real reason in plain words, with Settings' way to fix
 * it, instead of "Could not continue this conversation.". Core's own words
 * stay when they are already plain.
 */
import { createElement, isValidElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { agentSwitchFailure, continueInAgencFailure, describeCoreRefusal, PlainWords, refusalWords } from "../src/renderer/src/coreRefusal.js";
import { AgentPickError } from "../src/renderer/src/components/AgentPicker.js";

/**
 * What the renderer received when Core's default provider had no key
 * evidence/basic-core-unconfigured/e2e-main.log): Electron's wrapper around the
 * main process's AgencRpcError from agent.create.
 */
const noKey = new Error("Error invoking remote method 'agenc:createSession': AgencRpcError: grok authentication failed (HTTP 401): grok provider requires credentials. Set XAI_API_KEY or GROK_API_KEY.");
const generic = "Could not continue this conversation.";

describe("the reason, in plain words", () => {
  it("a provider with no key reads '<provider> needs a key', with no helper sentence", () => {
    expect(describeCoreRefusal(noKey, generic)).toEqual({ text: "xAI Grok needs a key", provider: { id: "grok", takesKey: true } });
  });

  it("keeps Core's own words when they are already plain, without Electron's and the SDK's wrappers", () => {
    const plain = "The daemon is at its session limit. Close a chat, then try again.";
    expect(refusalWords(new Error(`Error invoking remote method 'agenc:createSession': AgencRpcError: ${plain}`))).toBe(plain);
    expect(describeCoreRefusal(new Error(`Error invoking remote method 'agenc:createSession': AgencRpcError: ${plain}`), generic)).toEqual({ text: plain });
    expect(describeCoreRefusal(new Error(`Error invoking remote method 'agenc:createSession': Error: ${plain}`), generic)).toEqual({ text: plain });
  });

  it("says the generic sentence only for words a person cannot read", () => {
    for (const words of [
      "unknown daemon method: agent.create",
      "AgencRpcError: Request failed {\"code\":-32603}",
      "Provider error (HTTP 500): upstream timeout",
      "Set XAI_API_KEY to continue",
      "Error\n    at createSession (index.js:14892:19)",
      "",
    ]) {
      expect(describeCoreRefusal(new Error(`Error invoking remote method 'agenc:createSession': AgencRpcError: ${words}`), generic)).toEqual({ text: generic });
    }
    expect(describeCoreRefusal(undefined, generic)).toEqual({ text: generic });
  });

  it("keeps the app's own words as they are (a folder that is gone)", () => {
    const gone = "The folder /home/ada/my.project no longer exists. Pick another folder to start in.";
    expect(describeCoreRefusal(new PlainWords(gone), generic)).toEqual({ text: gone });
  });

  it("a provider Settings sets up without a key field reads as not set up", () => {
    expect(describeCoreRefusal(new Error("AgencRpcError: ollama provider requires credentials."), generic))
      .toEqual({ text: "Ollama is not set up", provider: { id: "ollama", takesKey: false } });
  });
});

describe("the agent menu's line", () => {
  it("offers Settings' Add key beside the reason, and nothing else", () => {
    const openProviders = vi.fn();
    const failure = continueInAgencFailure(noKey, openProviders);
    expect(failure.text).toBe("xAI Grok needs a key");
    const html = renderToStaticMarkup(createElement(AgentPickError, { failure, onDone: () => {} }));
    expect(html).toBe('<div class="agent-menu-error" role="alert">xAI Grok needs a key<button type="button" class="agent-menu-error-action">Add key</button></div>');
    expect(html).not.toMatch(/XAI_API_KEY|HTTP 401|Could not continue/);
  });

  it("Add key closes the menu and opens Settings > Providers", () => {
    const openProviders = vi.fn();
    const onDone = vi.fn();
    const line = AgentPickError({ failure: continueInAgencFailure(noKey, openProviders), onDone }) as ReactElement<{ children: unknown[] }>;
    const button = line.props.children.find((child): child is ReactElement<{ onClick: () => void }> => isValidElement(child))!;
    button.props.onClick();
    expect(onDone).toHaveBeenCalledOnce();
    expect(openProviders).toHaveBeenCalledOnce();
  });

  it("moving to another agent keeps that agent's words, without Electron's wrapper", () => {
    expect(agentSwitchFailure(new Error("Error invoking remote method 'agenc:continueChat': Error: The full, idle conversation is needed to switch agents.")))
      .toBe("The full, idle conversation is needed to switch agents.");
    expect(agentSwitchFailure(new Error("Codex is not signed in. Run codex login."))).toBe("Codex is not signed in. Run codex login.");
    expect(agentSwitchFailure(undefined)).toBe(generic);
  });

  it("a plain reason has no action; a string from the other agents reads as before", () => {
    expect(continueInAgencFailure(new Error("AgencRpcError: The daemon is at its session limit."), vi.fn()))
      .toEqual({ text: "The daemon is at its session limit." });
    expect(renderToStaticMarkup(createElement(AgentPickError, { failure: "Finish this turn before switching agents.", onDone: () => {} })))
      .toBe('<div class="agent-menu-error" role="alert">Finish this turn before switching agents.</div>');
  });
});
