import type { ProviderStatusEntry } from "../../shared/types.js";
import {
  CUSTOM_ENDPOINT_API_KEY_ENV,
  isVeniceEndpoint,
  VENICE_API_KEY_ENV,
  VENICE_PROVIDER_ID,
} from "../../shared/veniceProvider.js";
import type { WithheldProviderKey } from "../../shared/withheldProviderKey.js";

/**
 * Whether the Venice AI card offers the old preset's key: Venice AI has no key
 * yet, the Custom endpoint has a saved one, and the Custom endpoint points
 * exactly to Venice with nothing in the environment moving it, so that key
 * goes to Venice today. A hint only: main checks all of it again before it
 * copies anything (veniceKeyAdoption.ts).
 */
export function veniceKeyOffer(options: {
  readonly providerId: string;
  readonly entry: ProviderStatusEntry | undefined;
  readonly storedKeys: readonly string[];
  readonly withheldKeys?: readonly WithheldProviderKey[];
  readonly compatBaseUrl: string | null;
}): boolean {
  return options.providerId === VENICE_PROVIDER_ID &&
    options.entry?.usable !== true &&
    !options.storedKeys.includes(VENICE_API_KEY_ENV) &&
    options.storedKeys.includes(CUSTOM_ENDPOINT_API_KEY_ENV) &&
    !(options.withheldKeys ?? []).some((entry) => entry.key === CUSTOM_ENDPOINT_API_KEY_ENV) &&
    isVeniceEndpoint(options.compatBaseUrl);
}
