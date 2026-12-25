import { reviewedModels } from "../../../shared/paidModels.js";
import type { HostRoute } from "./types.js";

/**
 * The only provider routes where a harness's real token may replace the room's
 * placeholder. Anything else from the room is refused before a token is read.
 */
export const CODEX_ROUTES: readonly HostRoute[] = [
  { host: "chatgpt.com", method: "POST", path: /^\/backend-api\/codex\/responses$/ },
  { host: "chatgpt.com", method: "GET", path: /^\/backend-api\/codex\/models$/ },
];
export const CODEX_RESPONSES = "https://chatgpt.com/backend-api/codex/responses";
export const CODEX_MODELS = "https://chatgpt.com/backend-api/codex/models";

/** The models that a seller can choose, by their own addresses: an answer, whole or in pieces, and the free count of a request. */
export const AGY_BUSINESS_ROUTES: readonly HostRoute[] = [
  ...reviewedModels.gemini.map(({ id }) => ({
    host: "aiplatform.googleapis.com",
    method: "POST" as const,
    path: new RegExp("^/v1/projects/[a-z][a-z0-9-]{4,28}[a-z0-9]/locations/global/publishers/google/models/" + id.replaceAll(".", "\\.") +
      ":(?:generateContent|streamGenerateContent|countTokens)$"),
  })),
  { host: "openidconnect.googleapis.com", method: "GET", path: /^\/v1\/userinfo$/ },
];

/** True only for an https URL on an allowed route of that harness. */
export function routeAllowed(routes: readonly HostRoute[], url: string, method: string) {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) return false;
  return routes.some(r => r.host === u.hostname && r.method === method.toUpperCase() && r.path.test(u.pathname));
}

/** Authorization for an allowed route. Throws for any other target, without touching the token. */
export function injectToken(routes: readonly HostRoute[], url: string, method: string, token: () => string,
  extra: Record<string, string> = {}) {
  if (!routeAllowed(routes, url, method)) throw new Error("This route does not take the harness login.");
  return { authorization: "Bearer " + token(), ...extra };
}
