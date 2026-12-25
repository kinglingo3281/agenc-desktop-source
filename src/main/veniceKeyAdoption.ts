import {
  CUSTOM_ENDPOINT_API_KEY_ENV,
  isVeniceEndpoint,
  VENICE_API_KEY_ENV,
  VENICE_PROVIDER_NAME,
  type VeniceKeyAdoption,
} from "../shared/veniceProvider.js";
import { configured, publicEndpointHold, withheldProviderKeys } from "./providerEnvOverrides.js";

export interface VeniceKeyAdoptionDependencies {
  readonly environment: Readonly<Record<string, string | undefined>>;
  /** Names of the keys saved in the app, never their values. */
  readonly savedKeyNames: () => readonly string[];
  /** One saved key; throws when secure storage cannot read it. */
  readonly readKey: (name: string) => string | undefined;
  readonly writeKey: (name: string, value: string) => void;
  /** Core's setting for the Custom endpoint's server. */
  readonly customBaseUrl: () => Promise<unknown>;
}

const refuse = (error: string): VeniceKeyAdoption => ({ ok: false, error });

/**
 * The old Venice preset rode the Custom endpoint: its key sits in
 * OPENAI_COMPATIBLE_API_KEY while the Custom endpoint points to Venice. That
 * key goes to Venice already, so the person may copy it to VENICE_API_KEY
 * with one click. Main checks everything again here and copies only when the
 * key really goes to Venice today: the Custom endpoint's server is exactly
 * Venice's, nothing in the launch environment sends the Custom endpoint
 * elsewhere, and the copy would reach Venice's own endpoint too. Venice AI
 * must not have a key yet. The key is read and written here and never reaches
 * the renderer. The Custom endpoint keeps its key and its server, so chats on
 * it go on working; the default provider stays as it is.
 */
export async function adoptVeniceCustomEndpointKey(dependencies: VeniceKeyAdoptionDependencies): Promise<VeniceKeyAdoption> {
  const { environment } = dependencies;
  const names = dependencies.savedKeyNames();
  if (names.includes(VENICE_API_KEY_ENV) || configured(environment[VENICE_API_KEY_ENV])) {
    return refuse(`${VENICE_PROVIDER_NAME} already has a key.`);
  }
  if (!names.includes(CUSTOM_ENDPOINT_API_KEY_ENV)) return refuse("The Custom endpoint has no saved key.");
  // A launch variable that moves the Custom endpoint holds its saved key back
  // from sessions, so that key does not go to Venice now.
  if (withheldProviderKeys(environment, names).some(entry => entry.key === CUSTOM_ENDPOINT_API_KEY_ENV)) {
    return refuse("The Custom endpoint's key is not used while another server is set for it in the environment.");
  }
  // And a copy that sessions would not send to Venice's own endpoint is no use.
  if (publicEndpointHold(VENICE_API_KEY_ENV, environment, [...names, VENICE_API_KEY_ENV]) !== undefined) {
    return refuse(`${VENICE_PROVIDER_NAME} is set to another server in the environment, so the key is not copied.`);
  }
  let server: unknown;
  try {
    server = await dependencies.customBaseUrl();
  } catch {
    return refuse("Could not read the Custom endpoint setting.");
  }
  if (typeof server !== "string") return refuse("Could not read the Custom endpoint setting.");
  if (!isVeniceEndpoint(server)) return refuse("The Custom endpoint does not point to Venice, so its key is not copied.");
  let key: string | undefined;
  try {
    key = dependencies.readKey(CUSTOM_ENDPOINT_API_KEY_ENV);
  } catch {
    return refuse("The saved Custom endpoint key could not be read from secure storage.");
  }
  if (key === undefined || key.trim().length === 0) return refuse("The Custom endpoint has no saved key.");
  // A key saved meanwhile in Settings wins: never replace it.
  if (dependencies.savedKeyNames().includes(VENICE_API_KEY_ENV)) return refuse(`${VENICE_PROVIDER_NAME} already has a key.`);
  try {
    dependencies.writeKey(VENICE_API_KEY_ENV, key);
  } catch {
    return refuse(`The key could not be saved for ${VENICE_PROVIDER_NAME}. Try again.`);
  }
  return { ok: true };
}
