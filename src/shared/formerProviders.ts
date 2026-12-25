import { ownValue } from "./ownValue.js";

/** Providers AgenC no longer has, by the id a saved chat or setting can still name. */
const FORMER_PROVIDERS: Readonly<Record<string, string>> = { "amazon-bedrock": "Amazon Bedrock" };

/** The name of a provider AgenC no longer has, or undefined for every other id. */
export function formerProvider(id: string | null | undefined): string | undefined {
  return typeof id === "string" ? ownValue(FORMER_PROVIDERS, id.trim().toLowerCase()) ?? undefined : undefined;
}

/** Core's sentence about such a provider ends with a command of its CLI. In the app, the menu beside the message has a line "Provider". */
export function withoutCliCommand(words: string): string {
  return words.replace(/ Choose another provider with \/providers\./gu, " Choose another provider.");
}
