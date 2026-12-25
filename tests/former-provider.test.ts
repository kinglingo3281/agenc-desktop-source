/** Amazon Bedrock is gone from AgenC. What a person who still has it in a chat, a setting or their environment meets. */
import { describe, expect, it, vi } from "vitest";
import { HIDDEN_KEY_NAMES, PROVIDER_ENDPOINT_ENV_NAMES, PROVIDER_ENV_GROUPS, PROVIDER_KEY_SLOTS, providerEnvOverrides, scrubProviderSecrets, withoutAiKeys } from "../src/main/providerEnvOverrides.js";
import { CROSS_PROVIDER_SLUGS, crossProviderChoices, saveCrossProviderSettings } from "../src/renderer/src/crossProviderSettings.js";
import { isModelUnavailable, MODEL_CATALOG } from "../src/renderer/src/modelCatalog.js";
import { PROVIDER_CATALOG } from "../src/renderer/src/providerCatalog.js";
import { unofferedModel } from "../src/renderer/src/unofferedModel.js";
import { failedText } from "../src/renderer/src/components/timeline/TurnEndNotice.js";
import { describeCoreRefusal } from "../src/renderer/src/coreRefusal.js";
import { cleanTurnError } from "../src/renderer/src/sessionNotice.js";
import { formerProvider } from "../src/shared/formerProviders.js";

const GONE = "amazon-bedrock";
const KEYS = ["AWS_BEDROCK_ACCESS_KEY_ID", "AWS_BEDROCK_SECRET_ACCESS_KEY", "AWS_BEDROCK_SESSION_TOKEN"];

describe("a provider AgenC no longer has", () => {
  it("is offered nowhere", () => {
    expect(PROVIDER_CATALOG.map((meta) => meta.id)).not.toContain(GONE);
    expect(Object.keys(MODEL_CATALOG)).not.toContain(GONE);
    expect(PROVIDER_ENV_GROUPS.map((group) => group.provider)).not.toContain(GONE);
    expect(CROSS_PROVIDER_SLUGS.has(GONE)).toBe(false);
  });

  it("is named in a chat that still runs on it, and no other one is chosen for the person", () => {
    const line = unofferedModel("anthropic.claude-sonnet-4-6", GONE, () => "claude-opus-5-6");
    expect(line).toEqual({ text: "AgenC no longer works with Amazon Bedrock." });
    expect(isModelUnavailable("a-profile-of-their-own", GONE)).toBe(true);
    // The same words for no other id, known or not.
    expect(formerProvider("anthropic")).toBeUndefined();
    expect(formerProvider("constructor")).toBeUndefined();
    expect(unofferedModel("claude-opus-5-6", "anthropic", () => "")).toBeNull();
  });

  it("says so without a command that only the CLI has, when Core refuses a chat on it", () => {
    const words = "AgenC no longer supports Amazon Bedrock. Choose another provider with /providers.";
    expect(describeCoreRefusal(new Error(`Error invoking remote method 'agenc:createSession': AgencRpcError: ${words}`), "Could not start the chat."))
      .toEqual({ text: "AgenC no longer supports Amazon Bedrock. Choose another provider." });
    expect(cleanTurnError(`AgencRpcError: ${words}`)).toBe("AgenC no longer supports Amazon Bedrock.");
    expect(failedText(words).shown).toBe("AgenC no longer supports Amazon Bedrock. Choose another provider.");
  });

  it("can be unchecked for sub-agents, and leaves the list with the next change of it", async () => {
    expect(crossProviderChoices([], [GONE, "openai"], ["openai"])).toContain(GONE);
    const configSet = vi.fn(async () => {});
    const config = { configGet: vi.fn(async () => ""), configSet } as unknown as Parameters<typeof saveCrossProviderSettings>[0];
    await saveCrossProviderSettings(config, { enabled: true, allowed: [GONE, "openai"] }, { enabled: true, allowed: [GONE, "openai", "deepseek"] });
    expect(configSet.mock.calls).toEqual([["agents.allowed_providers", JSON.stringify(["openai", "deepseek"])]]);
  });

  it("gives its keys to no chat, and keeps them away from other programs as before", () => {
    const environment = { PATH: "/usr/bin", ...Object.fromEntries([...KEYS, "AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY", "AWS_BEDROCK_BASE_URL"].map((name) => [name, `invented-${name}`])) };
    expect(providerEnvOverrides(environment, {}, [])).toEqual({});
    for (const name of KEYS) {
      expect(HIDDEN_KEY_NAMES.has(name), name).toBe(true);
      expect(PROVIDER_KEY_SLOTS.has(name), name).toBe(false);
      expect(withoutAiKeys(environment)).not.toHaveProperty(name);
    }
    expect(Object.keys(scrubProviderSecrets(environment))).toEqual(["PATH", "AWS_BEDROCK_BASE_URL"]);
    expect(PROVIDER_ENDPOINT_ENV_NAMES).not.toContain("AWS_BEDROCK_BASE_URL");
    // Amazon's own tools sign in with the general names, as before.
    expect(withoutAiKeys(environment)).toMatchObject({ AWS_ACCESS_KEY_ID: "invented-AWS_ACCESS_KEY_ID", AWS_SECRET_ACCESS_KEY: "invented-AWS_SECRET_ACCESS_KEY" });
  });
});
