// The paid-job model right now, from Core's own config file and the
// provider environment a chat's session gets (`paidJobModel.ts`).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { configuredEndpoint } from "../configuredEndpoints.js";
import { choosePaidJobModel, coreModelDefaults, type PaidJobModel } from "./paidJobModel.js";

/** `signIns`: the person's own work (chats, own jobs), where a chosen sign-in counts. Absent: a stranger's paid job, API keys only. */
export function paidJobModelNow(env: Readonly<Record<string, string>>, agencHome: string, signIns = false): PaidJobModel | null {
  let text = "";
  try {
    text = readFileSync(join(agencHome, "config.toml"), "utf8");
  } catch {
    // No config: Core has no default of its own here, so the first key decides.
  }
  return choosePaidJobModel({ env, ...coreModelDefaults(text), signIns, endpoint: (provider) => configuredEndpoint(provider, agencHome) });
}
