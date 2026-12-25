import { randomUUID } from "node:crypto";
import { isPiRoomAgent } from "../../../../shared/piRoomAgents.js";
import type { PaidModelChoice } from "../../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { readReply } from "../connected/provider.js";
import { providerFetch } from "../connected/upstream.js";
import { readBusinessGrant, vertexModelUrl } from "./businessGrant.js";
import { DEEPSEEK_LIST, decodeHermesCredential } from "./hermesJob.js";
import { messagesRoute } from "./messagesApi.js";
import { providerApi } from "./providerApi.js";
import { acpProfiles, isGoogleAgent, jobChoice, object, roomProfile } from "./profiles.js";

const CATALOG_BYTES = 2 * 1024 * 1024;

/**
 * Whether an answer refuses the login. A 401 does. A 403 can also be about the text that was sent, and in a job that is
 * a stranger's: there `refusesLogin` asks the provider's own check first.
 */
export async function providerRefused(response: Response, google = false, refusesLogin = async () => true) {
  if (response.status === 401 || (response.status === 403 && (await refusesLogin()))) {
    await response.body?.cancel();
    return true;
  }
  if (google && response.status === 400) {
    try {
      const { error } = await readReply(new Response(response.body));
      return (
        object(error) &&
        Array.isArray(error.details) &&
        error.details.some(
          (item) => object(item) && item.reason === "API_KEY_INVALID" && item.domain === "googleapis.com",
        )
      );
    } catch {
      return false;
    }
  }
  return false;
}

// The host checks the seller's model and its permission routes without sending model input.
export async function verifyAcpLogin(
  id: ModelRoomAgent,
  credential: string,
  send = providerFetch,
  lease?: { signal: AbortSignal; current: () => boolean },
  chosen?: PaidModelChoice,
): Promise<"ok" | "refused" | "unavailable" | "missing-entitlement"> {
  const timeout = AbortSignal.timeout(5000);
  const signal = lease ? AbortSignal.any([lease.signal, timeout]) : timeout;
  const pi = isPiRoomAgent(id);
  // Hermes: the credential names the provider and model the person's Hermes uses (hermesJob.ts) and holds the key.
  const hermes = id === "hermes" ? decodeHermesCredential(credential) : null;
  if (id === "hermes" && !hermes) return "unavailable";
  if (hermes) credential = hermes.key;
  const choice = jobChoice(id, chosen, hermes?.profile), model = choice.model.id;
  const chatUrl = hermes ? hermes.profile.url : roomProfile(id).url;
  // Pi's OpenCode profiles use the same catalog entries and chat routes as the ACP ones.
  const catalog = id === "pi-opencode" ? "opencode" : id === "pi-opencode-go" ? "opencode-go" : id;
  const goSession = id === "opencode-go" || id === "pi-opencode-go" ? randomUUID() : undefined;
  const grant = id === "antigravity-business" ? readBusinessGrant(credential) : null;
  // A model that this version cannot ask at all is never claimed for.
  if (!messagesRoute(id, choice, credential) && !providerApi(id, choice, { hermes: hermes?.profile ?? null, ...(grant && { project: grant.project }) })) return "unavailable";
  const auth: Record<string, string> =
    id === "antigravity"
      ? { "x-goog-api-key": credential }
      : id === "pi-anthropic"
        ? { "x-api-key": credential, "anthropic-version": "2023-06-01" }
        : { authorization: "Bearer " + (grant?.access ?? credential) };
  const refused = new Error();
  async function request(url: string, data?: object, control = false) {
    const headers = new Headers({ "user-agent": "AgenC-Desktop/1" });
    if (goSession && data) headers.set("x-opencode-session", goSession);
    for (const [key, value] of Object.entries(auth))
      headers.set(
        key,
        control
          ? key === "anthropic-version" ? value : (key === "authorization" ? "Bearer " : "") + "room-verification-invalid"
          : value,
      );
    if (data) headers.set("content-type", "application/json");
    signal.throwIfAborted();
    if (lease?.current() === false) throw new Error("The selected login changed.");
    return send(url, {
      method: data ? "POST" : "GET",
      headers,
      credentials: "omit",
      redirect: "error",
      signal,
      ...(data && { body: JSON.stringify(data) }),
    });
  }
  async function probe(url: string, data?: object, maxBytes?: number) {
    const response = await request(url, data);
    if (await providerRefused(response, !pi && isGoogleAgent(id))) throw refused;
    return readReply(response, maxBytes);
  }
  // The two chat routes require a model and messages. Send neither. Accept only a
  // provider that checks authentication before returning a structured validation error.
  // A catalog read alone would also accept an OpenCode key with read-only access.
  async function checksInferenceAccess() {
    const url = chatUrl;
    const control = await request(url, {}, true);
    if (control.status !== 401 && control.status !== 403) {
      await control.body?.cancel();
      return false;
    }
    await control.body?.cancel();
    const authorized = await request(url, {});
    if (await providerRefused(authorized)) throw refused;
    if (authorized.status !== 400 && authorized.status !== 422) {
      await authorized.body?.cancel();
      return false;
    }
    const data = await readReply(new Response(authorized.body));
    const missing = (v: unknown) => v === "model" || v === "messages";
    if (object(data.error)) {
      const e = data.error;
      return (
        e.type === "invalid_request_error" &&
        (missing(e.param) ||
          (typeof e.message === "string" &&
            /(?:model|messages).{0,25}(?:required|missing)|(?:required|missing).{0,25}(?:model|messages)/i.test(
              e.message,
            )))
      );
    }
    return (
      Array.isArray(data.detail) &&
      data.detail.some(
        (e) =>
          object(e) &&
          (e.type === "missing" || e.type === "value_error.missing") &&
          Array.isArray(e.loc) &&
          e.loc[0] === "body" &&
          missing(e.loc[1]),
      )
    );
  }
  // The Console's list says what this key's workspace may use. Where it does not answer in the form known here, the public
  // list of the same door says whether OpenCode offers the model at all. That one is asked without the key.
  async function openCodeOffers(door: "opencode" | "opencode-go") {
    const own = await readReply(await request("https://opencode.ai/console/api/v1/models"), CATALOG_BYTES).catch(() => null);
    if (object(own?.opencode) || object(own?.["opencode-go"])) {
      const list = own[door];
      return object(list) && object(list.models) && object(list.models[model]) && list.models[model].id === model;
    }
    signal.throwIfAborted();
    const answer = await send(`https://opencode.ai/zen/${door === "opencode-go" ? "go/" : ""}v1/models`, {
      headers: { "user-agent": "AgenC-Desktop/1" }, credentials: "omit", redirect: "error", signal });
    const { data } = await readReply(answer, CATALOG_BYTES);
    return Array.isArray(data) && data.some((entry) => object(entry) && entry.id === model);
  }
  try {
    if (id === "grok") {
      const info = await probe("https://api.x.ai/v1/api-key");
      if (info.api_key_disabled === true || info.api_key_blocked === true || info.team_blocked === true)
        return "refused";
      if (
        info.api_key_disabled !== false ||
        info.api_key_blocked !== false ||
        info.team_blocked !== false ||
        !Array.isArray(info.acls) ||
        !info.acls.every((x) => typeof x === "string")
      )
        return "unavailable";
      const acls = info.acls;
      if (
        !["api-key:model:*", "api-key:model:" + model].some((x) => acls.includes(x)) ||
        !["api-key:endpoint:*", "api-key:endpoint:chat"].some((x) => acls.includes(x))
      )
        return "missing-entitlement";
      const response = await request("https://api.x.ai/v1/models/" + model);
      if (response.status === 403 || response.status === 404) {
        await response.body?.cancel();
        return "missing-entitlement";
      }
      if (await providerRefused(response)) return "refused";
      return (await readReply(response)).id === model ? "ok" : "unavailable";
    }
    if (id === "pi-openai" || id === "pi-anthropic") {
      const base = id === "pi-openai" ? "https://api.openai.com/v1/models/" : "https://api.anthropic.com/v1/models/";
      const response = await request(base + model);
      if (response.status === 403 || response.status === 404) {
        await response.body?.cancel();
        return response.status === 404 ? "missing-entitlement" : "refused";
      }
      if (await providerRefused(response)) return "refused";
      if ((await readReply(response)).id !== model) return "unavailable";
      // OpenAI checks the key before it validates an empty body on its Responses route.
      return id === "pi-anthropic" || (await checksInferenceAccess()) ? "ok" : "unavailable";
    }
    // The chat route says first whether the key is good.
    if (catalog === "opencode" || catalog === "opencode-go")
      return (await checksInferenceAccess()) && (await openCodeOffers(catalog)) ? "ok" : "unavailable";
    if (id === "hermes" || id === "dsh") {
      const url = id === "dsh" ? DEEPSEEK_LIST : hermes!.profile.modelsUrl;
      if (hermes?.profile.inferenceCheck && !(await checksInferenceAccess())) return "unavailable";
      const { data } = await probe(url, undefined, CATALOG_BYTES);
      return Array.isArray(data) && data.some((entry) => object(entry) && entry.id === model)
        ? "ok"
        : "unavailable";
    }
    if (pi || !(id === "antigravity" || id === "antigravity-business")) return "unavailable";
    if (id === "antigravity-business" && !grant) return "unavailable";
    const generation = (grant ? vertexModelUrl(grant.project, model) : acpProfiles.antigravity.url + model) + ":generateContent";
    // An empty body cannot generate output. Require authentication before validation on this model route.
    const control = await request(generation, {}, true);
    if (!(await providerRefused(control, true))) {
      await control.body?.cancel().catch(() => {});
      return "unavailable";
    }
    const answer = await request(generation, {});
    if (answer.status !== 400) {
      if (await providerRefused(answer, true)) return "refused";
      await answer.body?.cancel();
      return "unavailable";
    }
    const { error } = await readReply(new Response(answer.body));
    if (!object(error)) return "unavailable";
    if (
      Array.isArray(error.details) &&
      error.details.some((d) => object(d) && d.reason === "API_KEY_INVALID" && d.domain === "googleapis.com")
    )
      return "refused";
    const missingContents =
      typeof error.message === "string" &&
      /(?:contents.{0,55}(?:required|missing|empty|not specified)|(?:required|missing|empty).{0,35}contents)/i.test(
        error.message,
      );
    return error.status === "INVALID_ARGUMENT" && missingContents && (!grant || !!readBusinessGrant(credential))
      ? "ok"
      : "unavailable";
  } catch (error) {
    return error === refused ? "refused" : "unavailable";
  }
}
