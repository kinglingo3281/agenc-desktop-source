import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProviderKeyNotice } from "../src/renderer/src/components/ProviderKeyNotice.js";
import type { WithheldProviderKey } from "../src/shared/withheldProviderKey.js";

const pane = readFileSync(new URL("../src/renderer/src/components/ProvidersPane.tsx", import.meta.url), "utf8");
const settings = readFileSync(new URL("../src/renderer/src/settingsData.ts", import.meta.url), "utf8");
const settingsView = readFileSync(new URL("../src/renderer/src/components/SettingsView.tsx", import.meta.url), "utf8");

function notice(entry: WithheldProviderKey): string {
  return renderToStaticMarkup(createElement(ProviderKeyNotice, { entry }));
}
function expectNotice(html: string, line: string, detail: string): void {
  expect(html).toBe(`<div class="prov-line prov-error prov-key-notice" role="status" title="${detail}" aria-label="${detail}">${line}</div>`);
  expect(html).not.toContain(String.fromCodePoint(0x2014));
}

describe("a provider key new sessions do not get", () => {
  it("says a saved key is not used while a base URL is set, with the fix in full", () => {
    expectNotice(
      notice({ key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"], reason: "saved", variable: "OPENAI_BASE_URL" }),
      "Saved OPENAI_API_KEY is not used while OPENAI_BASE_URL is set.",
      "OPENAI_BASE_URL points this provider to another server, and keys saved in AgenC are not sent there. Unset OPENAI_BASE_URL and restart AgenC to use this key.",
    );
  });

  it("says an alias key is not sent to a base URL set for another key", () => {
    expectNotice(
      notice({ key: "XAI_API_KEY", providers: ["grok"], reason: "alias", variable: "GROK_BASE_URL", partnerKey: "GROK_API_KEY" }),
      "XAI_API_KEY is not used: GROK_BASE_URL is set for GROK_API_KEY.",
      "AgenC Core would send XAI_API_KEY to GROK_BASE_URL, the server set for GROK_API_KEY, so XAI_API_KEY is not sent.",
    );
    expectNotice(
      notice({ key: "GROK_API_KEY", providers: ["grok"], reason: "alias", variable: "XAI_BASE_URL", partnerKey: "XAI_API_KEY", ownUrl: "GROK_BASE_URL" }),
      "GROK_API_KEY is not used: XAI_BASE_URL comes before GROK_BASE_URL.",
      "AgenC Core would send GROK_API_KEY to XAI_BASE_URL instead of GROK_BASE_URL, so GROK_API_KEY is not sent. Set XAI_API_KEY for XAI_BASE_URL, or unset XAI_BASE_URL, and restart AgenC.",
    );
  });

  it("says a shared key belongs to the base URL set for it", () => {
    expectNotice(
      notice({ key: "OPENAI_API_KEY", providers: ["openai", "openai-compatible"], reason: "shared", variable: "OPENAI_COMPATIBLE_BASE_URL", partnerKey: "OPENAI_COMPATIBLE_API_KEY" }),
      "OPENAI_API_KEY is not used: it belongs to OPENAI_COMPATIBLE_BASE_URL.",
      "OPENAI_COMPATIBLE_BASE_URL is set, so OPENAI_API_KEY belongs to that server, but another provider would send it to its public endpoint. Put the key in OPENAI_COMPATIBLE_API_KEY instead and restart AgenC.",
    );
  });

  it("is shown on every card whose provider reads the key", () => {
    expect(pane).toContain("api.withheldKeys?.filter(entry => entry.providers.includes(meta.id))");
    expect(pane).toContain("<ProviderKeyNotice key={`${entry.key}:${entry.reason}`} entry={entry} />");
    expect(pane.indexOf("<ProviderKeyNotice")).toBeGreaterThan(pane.indexOf('className="prov-line prov-key-line"'));
    expect(settings).toContain("settingsCache.withheldKeys = await window.agenc.withheldProviderKeys();");
    expect(settingsView).toContain("withheldKeys: settingsCache.withheldKeys,");
  });
});
