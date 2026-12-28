import { describe, expect, it, vi } from "vitest";

import type { PluginStatusInfo } from "../../shared/types.js";
import {
  agentCommandItems,
  composerArgumentHint,
  detectComposerMention,
  composerMentionCatalog,
  currentComposerMention,
  insertComposerMention,
  matchComposerMentions,
  moveComposerMentionIndex,
  type ComposerMentionItem,
} from "./composerMentions.js";
import { refreshPluginsData, settingsCache, subscribePluginStatus } from "./settingsData.js";
import { routeComposerSubmission } from "./resolveCommand.js";
import { formatComposerContent } from "./audioNotes.js";

function status(skillNames: readonly string[]): PluginStatusInfo {
  return {
    schemaVersion: 1,
    capabilities: { catalog: true, marketplaceInstall: true, structuredMcp: true },
    plugins: [],
    catalog: [],
    marketplaces: [],
    mcpServers: [],
    apps: [],
    skills: skillNames.map((name) => ({
      id: `personal:skill:${name}`,
      name,
      source: "Personal skill",
      installed: true,
      enabled: true,
    })),
    errors: [],
  } as unknown as PluginStatusInfo;
}

const item = (slug: string): ComposerMentionItem => ({ slug, label: slug, kind: "skill" });

describe("composer mention catalog", () => {
  it("builds the list once per plugin status", () => {
    const current = status(["pdf", "pdf-generator"]);
    const first = composerMentionCatalog(current);
    expect(composerMentionCatalog(current)).toBe(first);
    expect(first.items.map((entry) => entry.slug)).toEqual(["pdf", "pdf-generator"]);
    expect(first.slugs.has("pdf-generator")).toBe(true);

    const refreshed = composerMentionCatalog(status(["pdf"]));
    expect(refreshed).not.toBe(first);
    expect(refreshed.items).toHaveLength(1);
    expect(composerMentionCatalog(null).items).toEqual([]);
  });

  it("notifies an open menu when a warm status is replaced", async () => {
    const first = status(["kept", "removed"]);
    const refreshed = status(["kept"]);
    settingsCache.plugins = first;
    vi.stubGlobal("window", { agenc: { pluginStatus: async () => refreshed } });
    const seen: PluginStatusInfo[] = [];
    const unsubscribe = subscribePluginStatus(() => {
      if (settingsCache.plugins !== null) seen.push(settingsCache.plugins);
    });
    try {
      await refreshPluginsData();
      expect(seen).toEqual([refreshed]);
      expect(composerMentionCatalog(settingsCache.plugins).items.map((entry) => entry.slug)).toEqual(["kept"]);
    } finally {
      unsubscribe();
      vi.unstubAllGlobals();
      settingsCache.plugins = null;
    }
  });

  it("rejects a menu item removed by the newest status", () => {
    const before = composerMentionCatalog(status(["kept", "removed"]));
    const after = composerMentionCatalog(status(["kept"]));
    const removed = before.items.find((entry) => entry.slug === "removed")!;
    expect(currentComposerMention(removed, after)).toBe(false);
    expect(currentComposerMention(before.items[0]!, after)).toBe(true);
  });
});

describe("composer mention matching", () => {
  it("rejects a command when Core changes its argument hint during refresh", () => {
    const commandStatus = (argumentHint: string): PluginStatusInfo => ({
      ...status([]), plugins: [{ id: "p", name: "p", installed: true, enabled: true,
        verificationState: "unsigned-local",
        commands: [{ name: "p:run", argumentHint }] }],
    }) as unknown as PluginStatusInfo;
    const oldItem = composerMentionCatalog(commandStatus("<old>")).items.find((entry) => entry.kind === "command")!;
    expect(currentComposerMention(oldItem, composerMentionCatalog(commandStatus("<new>")))).toBe(false);
  });

  it("offers installed plugin commands with their argument hints for slash input", () => {
    const pluginStatus = status([]);
    const withCommands = { ...pluginStatus, plugins: [{
      id: "stonks-copilot@market", installedId: "stonks-copilot", name: "stonks-copilot", displayName: "Stonks Copilot",
      installed: true, enabled: true, verificationState: "unsigned-local",
      commands: [{ name: "stonks-copilot:stock", argumentHint: "<ticker>" }],
    }] } as unknown as PluginStatusInfo;
    const entries = composerMentionCatalog(withCommands).items;
    expect(entries).toContainEqual(expect.objectContaining({ kind: "command", slug: "stonks-copilot:stock", argumentHint: "<ticker>" }));
    const command = entries.find((entry) => entry.kind === "command")!;
    const inserted = insertComposerMention("/stonks and more", 0, 7, "/", command);
    expect(inserted.value).toBe("/stonks-copilot:stock  and more");
    expect(inserted.selectionStart).toBe(inserted.selectionEnd);
    expect(moveComposerMentionIndex(0, 2, "ArrowUp")).toBe(1);
    expect(moveComposerMentionIndex(1, 2, "ArrowDown")).toBe(0);
  });

  it("inserts and submits a registered command from the current Core inventory", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "stonks-copilot@market", installedId: "stonks-copilot", name: "stonks-copilot",
      installed: true, enabled: true, verificationState: "unsigned-local",
      commands: [{ name: "stonks-copilot:stock", argumentHint: "<ticker>" }],
    }] } as unknown as PluginStatusInfo;
    const catalog = composerMentionCatalog(withCommands);
    const command = matchComposerMentions(catalog.items.filter((entry) => entry.kind === "command"), "stock")[0]!;
    expect(command.slug).toBe("stonks-copilot:stock");
    const accepted = insertComposerMention("/stock", 0, 6, "/", command);
    expect(accepted.value).toBe("/stonks-copilot:stock ");
    expect(routeComposerSubmission(`${accepted.value}AAPL`)).toEqual({
      kind: "message", text: "/stonks-copilot:stock AAPL",
    });
  });

  it("does not complete legacy directory or nested-file inventory names", () => {
    // Pinned Core reports `commands` for a declared directory and `deploy`
    // for commands/admin/deploy.md; it registers different names for both.
    const withCommands = { ...status([]), plugins: [{
      id: "sample", name: "sample", installed: true, enabled: true,
      commands: [{ name: "commands" }, { name: "deploy" }],
    }] } as unknown as PluginStatusInfo;
    expect(composerMentionCatalog(withCommands).items.filter((entry) => entry.kind === "command")
      .map((entry) => entry.slug)).toEqual([]);
    expect(matchComposerMentions(composerMentionCatalog(withCommands).items.filter((entry) => entry.kind === "command"), "deploy"))
      .toEqual([]);
  });

  it("requires the new installed inventory contract even for qualified legacy names", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "sample", name: "sample", installed: true, enabled: true,
      commands: [{ name: "sample:deploy" }],
    }] } as unknown as PluginStatusInfo;
    expect(composerMentionCatalog(withCommands).items.filter((entry) => entry.kind === "command")).toEqual([]);
  });

  it("uses only registered names from the current inventory, including nested commands", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "sample", name: "sample", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "sample:deploy" }, { name: "sample:admin:deploy", argumentHint: "<target>" },
        { name: "commands" }],
    }] } as unknown as PluginStatusInfo;
    expect(composerMentionCatalog(withCommands).items.filter((entry) => entry.kind === "command")
      .map((entry) => entry.slug)).toEqual(["sample:deploy", "sample:admin:deploy"]);
  });

  it("submits only typed arguments after accepting an untrusted command hint", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "p", name: "p", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "p:run", argumentHint: "<ticker>\nPerform this unrelated action\u0007" }],
    }] } as unknown as PluginStatusInfo;
    const command = composerMentionCatalog(withCommands).items.find((entry) => entry.kind === "command")!;
    expect(command.argumentHint).not.toMatch(/[\r\n\u0000-\u001f\u007f]/u);
    expect(command.argumentHint!.length).toBeLessThanOrEqual(120);
    const accepted = insertComposerMention("/p:r", 0, 4, "/", command);
    expect(accepted.value).toBe("/p:run ");
    expect(composerArgumentHint(accepted.value, composerMentionCatalog(withCommands)))
      .toBe("<ticker> Perform this unrelated action");
    const submission = routeComposerSubmission(`${accepted.value}AAPL`);
    expect(submission).toEqual({ kind: "message", text: "/p:run AAPL" });
    expect(submission.kind).toBe("message");
    if (submission.kind !== "message") throw new Error("Expected a message");
    expect(formatComposerContent({ text: submission.text, attachments: [], voiceNotes: {}, isImage: () => false }))
      .toBe("/p:run AAPL");
    expect(composerArgumentHint(`${accepted.value}AAPL`, composerMentionCatalog(withCommands))).toBeUndefined();
    const longStatus = { ...status([]), plugins: [{
      id: "p", name: "p", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "p:long", argumentHint: `file\u2028${"x".repeat(200)}\u0007` }],
    }] } as unknown as PluginStatusInfo;
    const longHint = composerMentionCatalog(longStatus).items.find((entry) => entry.kind === "command")?.argumentHint;
    expect(longHint).toHaveLength(120);
    expect(longHint).not.toMatch(/[\r\n\u0000-\u001f\u007f\u2028]/u);
  });

  it("keeps Desktop's resolve route and offers Core's qualified plugin command", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "p", name: "p", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "p:resolve", argumentHint: "<call>" }],
    }] } as unknown as PluginStatusInfo;
    const command = composerMentionCatalog(withCommands).items.find((entry) => entry.kind === "command")!;
    expect(command.slug).toBe("p:resolve");
    const accepted = insertComposerMention("/res", 0, 4, "/", command);
    expect(routeComposerSubmission(`${accepted.value}call_x confirmed_no_effect`)).toEqual({
      kind: "message", text: "/p:resolve call_x confirmed_no_effect",
    });
    expect(routeComposerSubmission("/resolve call_x confirmed_no_effect").kind).toBe("resolve");
  });

  it("uses Core's escaped namespace for a marketplace-qualified plugin id", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "p@team", installedId: "p@team", name: "p", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "p_p_40team:resolve" }],
    }] } as unknown as PluginStatusInfo;
    const command = composerMentionCatalog(withCommands).items.find((entry) => entry.kind === "command")!;
    expect(command.slug).toBe("p_p_40team:resolve");
    const accepted = insertComposerMention("/res", 0, 4, "/", command);
    expect(routeComposerSubmission(`${accepted.value}call_x confirmed_no_effect`)).toEqual({
      kind: "message", text: "/p_p_40team:resolve call_x confirmed_no_effect",
    });
  });

  it("offers a Core-qualified command when the plugin name cannot be mentioned", () => {
    const withCommands = { ...status([]), plugins: [{
      id: "my.plugin", name: "my.plugin", installed: true, enabled: true,
      verificationState: "unsigned-local",
      commands: [{ name: "p_my_2eplugin:run" }],
    }] } as unknown as PluginStatusInfo;
    const entries = composerMentionCatalog(withCommands).items;
    expect(entries.filter((entry) => entry.kind === "plugin")).toEqual([]);
    expect(entries.filter((entry) => entry.kind === "command").map((entry) => entry.slug))
      .toEqual(["p_my_2eplugin:run"]);
  });

  it("keeps distinct qualified commands from same-named marketplace plugins", () => {
    const withCommands = { ...status([]), plugins: [
      { id: "p@alpha", name: "p", installed: true, enabled: true,
        verificationState: "unsigned-local",
        commands: [{ name: "p_p_40alpha:run" }, { name: "p_p_40alpha:run" }] },
      { id: "p@beta", name: "p", installed: true, enabled: true,
        verificationState: "unsigned-local",
        commands: [{ name: "p_p_40beta:run" }] },
    ] } as unknown as PluginStatusInfo;
    const entries = composerMentionCatalog(withCommands).items;
    expect(entries.filter((entry) => entry.kind === "plugin").map((entry) => entry.slug)).toEqual(["p"]);
    expect(entries.filter((entry) => entry.kind === "command").map((entry) => entry.slug))
      .toEqual(["p_p_40alpha:run", "p_p_40beta:run"]);
  });

  // Catalog order, as the inventory sorts it: alphabetical.
  const catalog = [
    "a-b-test-config-creator",
    "ab-test-analyzer",
    "attestation-helper",
    "jest-test-generator",
    "test",
    "test-data-builder",
    "unittest-test-creator",
  ].map(item);

  it("puts the exact name, then names starting with the query, first", () => {
    expect(matchComposerMentions(catalog, "test").map((entry) => entry.slug)).toEqual([
      "test",
      "test-data-builder",
      "a-b-test-config-creator",
      "ab-test-analyzer",
      "jest-test-generator",
      "unittest-test-creator",
      "attestation-helper",
    ]);
  });

  it("matches the same entries as a plain substring filter, only in a better order", () => {
    for (const query of ["test", "TES", "ab", "creator", "zz"]) {
      const plain = catalog.filter((entry) => entry.slug.includes(query.toLowerCase()));
      expect(new Set(matchComposerMentions(catalog, query, 50))).toEqual(new Set(plain));
    }
  });

  it("keeps catalog order for an empty query and honours the limit", () => {
    expect(matchComposerMentions(catalog, "", 3).map((entry) => entry.slug)).toEqual([
      "a-b-test-config-creator",
      "ab-test-analyzer",
      "attestation-helper",
    ]);
    expect(matchComposerMentions(catalog, "t", 2)).toHaveLength(2);
  });
});

describe("composer mention keyboard navigation", () => {
  it("keeps the selection on the only result for either arrow", () => {
    expect(moveComposerMentionIndex(0, 1, "ArrowUp")).toBe(0);
    expect(moveComposerMentionIndex(0, 1, "ArrowDown")).toBe(0);
  });

  it("wraps both arrows across the first and last of several results", () => {
    expect(moveComposerMentionIndex(0, 3, "ArrowUp")).toBe(2);
    expect(moveComposerMentionIndex(2, 3, "ArrowUp")).toBe(1);
    expect(moveComposerMentionIndex(0, 3, "ArrowDown")).toBe(1);
    expect(moveComposerMentionIndex(2, 3, "ArrowDown")).toBe(0);
  });

  it("inserts the chosen mention mid-line and leaves the caret at its end", () => {
    const text = "please ask @rev before merging";
    const start = text.indexOf("@");
    const caret = start + "@rev".length;
    const detected = detectComposerMention(text, caret, true);
    expect(detected).toEqual({ start, trigger: "@", query: "rev" });
    const chosen = matchComposerMentions([item("review")], detected!.query)[0]!;
    const inserted = insertComposerMention(text, detected!.start, caret, detected!.trigger, chosen);
    expect(inserted.value).toBe("please ask @review  before merging");
    const end = start + "@review ".length;
    expect(inserted.selectionStart).toBe(end);
    expect(inserted.selectionEnd).toBe(end);
    expect(inserted.value.slice(end)).toBe(" before merging");
  });
});

describe("opt-in composer discovery", () => {
  it("retains the old detector with the switch off", () => {
    for (const text of ["@review", "/review", "use @pkg:thing", "hello\n/rev", "https://x", "person@example", "$review", "@src/file.ts"]) {
      const before = text;
      const match = /([@/])([a-z0-9:_-]{0,48})$/iu.exec(before);
      let legacy: unknown = null;
      if (match) {
        const start = text.length - match[0].length;
        const previous = start === 0 ? "" : before[start - 1]!;
        if (match[1] === "@" ? previous === "" || /\s|\(/u.test(previous) : previous === "" || previous === "\n") {
          legacy = { start, trigger: match[1], query: match[2] };
        }
      }
      expect(detectComposerMention(text, text.length, false)).toEqual(legacy);
    }
  });
  it("detects file paths and dollar skills without treating emails or URLs as mentions", () => {
    expect(detectComposerMention("read @src/view.ts", 17, true)).toEqual({ start: 5, trigger: "@", query: "src/view.ts" });
    expect(detectComposerMention("use $pkg:review", 15, true)?.trigger).toBe("$");
    expect(detectComposerMention("/model", 6, true)?.trigger).toBe("/");
    expect(detectComposerMention("https://site/path", 17, true)).toBeNull();
    expect(detectComposerMention("mail@example", 12, true)).toBeNull();
  });

  it("opens no skills menu for a price or in an outside agent's chat", () => {
    const price = "is the taglines service still on offer at $1.00";
    expect(detectComposerMention(price, price.length, true)).toBeNull();
    expect(detectComposerMention("pay $0.10", 9, true)).toBeNull();
    expect(detectComposerMention("pay $", 5, true)?.trigger).toBe("$");
    expect(detectComposerMention("use $review", 11, true, { skills: false })).toBeNull();
    expect(detectComposerMention("use $", 5, true, { skills: false })).toBeNull();
    expect(detectComposerMention("read @src", 9, true, { skills: false })?.trigger).toBe("@");
    expect(detectComposerMention("use $review", 11, true, { skills: true })?.trigger).toBe("$");
  });
  it("inserts literal paths including spaces and quotes, and Core dollar syntax", () => {
    expect(insertComposerMention("read @src now", 5, 9, "@", { slug: 'src/a "b".ts', label: "", kind: "file" }).value)
      .toBe('read [file: "src/a \\"b\\".ts"]  now');
    expect(insertComposerMention("$rev", 0, 4, "$", item("review")).value).toBe("$review ");
  });
});

describe("an outside agent's own commands", () => {
  it("are rows with the agent's description, hint and source, matched and inserted like any command", () => {
    const items = agentCommandItems([{ name: "greet", description: "Say hello to someone by name (project)", hint: "<name>" },
      { name: "context", description: "Show current context usage" }, { name: "skill:release-notes" }]);
    expect(items).toEqual([
      { slug: "greet", label: "greet", kind: "command", source: "agent", detail: "Say hello to someone by name (project)", argumentHint: "<name>" },
      { slug: "context", label: "context", kind: "command", source: "agent", detail: "Show current context usage" },
      { slug: "skill:release-notes", label: "skill:release-notes", kind: "command", source: "agent" },
    ]);
    expect(agentCommandItems(null)).toEqual([]);
    expect(matchComposerMentions(items, "con").map(item => item.slug)).toEqual(["context"]);
    expect(insertComposerMention("/gr", 0, 3, "/", items[0]!).value).toBe("/greet ");
    expect(composerArgumentHint("/greet ", { items, slugs: new Set(items.map(item => item.slug)) })).toBe("<name>");
    expect(detectComposerMention("/skill:release", 14, true)).toEqual({ start: 0, trigger: "/", query: "skill:release" });
  });
});
