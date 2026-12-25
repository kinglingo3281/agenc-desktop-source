import { expect, it, vi } from "vitest";
import { startingModels } from "../../../../shared/paidModels.js";
import { acpProfiles } from "./profiles.js";
import { piProfiles } from "../pi/profiles.js";
import { verifyAcpLogin } from "./verification.js";

it("reads a bounded Nous catalog larger than a model reply", async () => {
  let padding = 576 * 1024;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models"))
      return Response.json({ data: [{ id: startingModels.hermes.model.id, description: "x".repeat(padding) }] });
    const denied = new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid";
    return denied
      ? Response.json({}, { status: 401 })
      : Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  expect(await verifyAcpLogin("hermes", "fake-nous-stand-in", send)).toBe("ok");
  padding = 2 * 1024 * 1024;
  expect(await verifyAcpLogin("hermes", "fake-nous-stand-in", send)).toBe("unavailable");
});

it("uses a single host session for the two OpenCode Go access checks", async () => {
  const sessions: (string | null)[] = [];
  const model = startingModels["opencode-go"].model.id;
  const send: typeof fetch = async (url, init) => {
    if (String(url).endsWith("/models"))
      return Response.json({ "opencode-go": { models: { [model]: { id: model } } } });
    expect(String(url)).toBe(acpProfiles["opencode-go"].url);
    expect(init?.body).toBe("{}");
    const headers = new Headers(init?.headers);
    sessions.push(headers.get("x-opencode-session"));
    if (headers.get("user-agent") !== "AgenC-Desktop/1") return Response.json({}, { status: 403 });
    return sessions.length === 1
      ? Response.json({}, { status: 401 })
      : Response.json({ error: { type: "invalid_request_error", param: "messages" } }, { status: 400 });
  };
  expect(await verifyAcpLogin("opencode-go", "fake-go-model-key", send)).toBe("ok");
  expect(sessions[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(sessions[1]).toBe(sessions[0]);
});

it.each(["grok", "opencode", "opencode-go", "hermes", "antigravity"] as const)(
  "parks a refused %s login before signing",
  async (id) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
    expect(await verifyAcpLogin(id, "fake-example-model-key", send)).toBe("refused");
    expect(
      send.mock.calls.every(
        ([_, init]) => init?.redirect === "error" && init?.signal && init.credentials === "omit",
      ),
    ).toBe(true);
  },
);
it.each(["read only", "unknown model", "public validator", "unexpected success", "allowed"])(
  "checks OpenCode inference access and model membership for %s",
  async (mode) => {
    const id = "opencode",
      model = startingModels[id].model.id;
    const send = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith("/models"))
        return Response.json({
          opencode: { models: mode === "unknown model" ? {} : { [model]: { id: model } } },
        });
      expect(String(url)).toBe(acpProfiles[id].url);
      expect(init?.body).toBe("{}");
      const check = new Headers(init?.headers).get("authorization") === "Bearer room-verification-invalid";
      if (check && mode !== "public validator") return Response.json({}, { status: 401 });
      if (mode === "read only") return Response.json({}, { status: 403 });
      if (mode === "unexpected success") return Response.json({});
      return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
    });
    expect(await verifyAcpLogin(id, "fake-example-model-key", send)).toBe(
      mode === "allowed" ? "ok" : mode === "read only" ? "refused" : "unavailable",
    );
  },
);

const control = (init?: RequestInit) => {
  const headers = new Headers(init?.headers);
  return headers.get("authorization") === "Bearer room-verification-invalid" || headers.get("x-api-key") === "room-verification-invalid";
};

it.each(["pi-openai", "pi-anthropic", "pi-opencode", "pi-opencode-go"] as const)(
  "parks a refused %s login before signing",
  async (id) => {
    const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 401 }));
    expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("refused");
    expect(send.mock.calls.every(([, init]) => init?.redirect === "error" && init?.credentials === "omit")).toBe(true);
  },
);

it.each(["pi-openai", "pi-anthropic"] as const)("checks the %s model before any inference call", async (id) => {
  const model = startingModels[id].model.id;
  const urls: string[] = [];
  const send = vi.fn<typeof fetch>(async (url, init) => {
    urls.push(String(url));
    if (String(url).endsWith("/models/" + model)) return Response.json({ id: model });
    if (control(init)) return Response.json({}, { status: 401 });
    return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  });
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("ok");
  // Only the model route is read; an inference route sees an empty body and never a prompt.
  expect(send.mock.calls.every(([, init]) => init?.body === undefined || init.body === "{}")).toBe(true);
  expect(urls[0]).toContain("/models/" + model);
});

it.each(["pi-openai", "pi-anthropic"] as const)("parks a %s key without the model as missing entitlement", async (id) => {
  const send = vi.fn<typeof fetch>(async () => Response.json({}, { status: 404 }));
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("missing-entitlement");
});

it("rejects a Pi OpenAI route that answers a control key", async () => {
  const model = startingModels["pi-openai"].model.id;
  const send = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/models/" + model) ? Response.json({ id: model }) : Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 }));
  expect(await verifyAcpLogin("pi-openai", "fake-pi-model-key", send)).toBe("unavailable");
});

it.each(["pi-opencode", "pi-opencode-go"] as const)("checks %s against the OpenCode catalog and chat route", async (id) => {
  const model = startingModels[id].model.id;
  const key = id === "pi-opencode" ? "opencode" : "opencode-go";
  const send = vi.fn<typeof fetch>(async (url, init) => {
    if (String(url).endsWith("/models")) return Response.json({ [key]: { models: { [model]: { id: model } } } });
    expect(String(url)).toBe(piProfiles[id].url);
    if (control(init)) return Response.json({}, { status: 401 });
    return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  });
  expect(await verifyAcpLogin(id, "fake-pi-model-key", send)).toBe("ok");
});

it.each([
  ["opencode", "https://opencode.ai/zen/v1/models"], ["pi-opencode", "https://opencode.ai/zen/v1/models"],
  ["opencode-go", "https://opencode.ai/zen/go/v1/models"], ["pi-opencode-go", "https://opencode.ai/zen/go/v1/models"],
] as const)("asks the public list, without the key, when the Console's list has another form: %s", async (id, list) => {
  const model = startingModels[id].model.id;
  const run = async (own: () => Response, offered = model) => {
    const asked: string[] = [];
    const send = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      if (String(url).endsWith("/console/api/v1/models")) return own();
      if (String(url).endsWith("/models")) {
        asked.push(String(url));
        expect([...headers.keys()]).toEqual(["user-agent"]);
        return Response.json({ object: "list", data: [{ id: "other" }, { id: offered }] });
      }
      if (control(init)) return Response.json({}, { status: 401 });
      return Response.json({ error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
    });
    return [await verifyAcpLogin(id, "fake-open-code-key", send), asked];
  };
  expect(await run(() => Response.json({}, { status: 404 }))).toEqual(["ok", [list]]);
  expect(await run(() => Response.json({}, { status: 401 }))).toEqual(["ok", [list]]);
  expect(await run(() => Response.json({ object: "list", data: [] }))).toEqual(["ok", [list]]);
  expect(await run(() => new Response("<html>"), "gone")).toEqual(["unavailable", [list]]);
  // The workspace's own list counts wherever it answers as it always did: no model, or no such door, is a no.
  const other = id.endsWith("-go") ? "opencode" : "opencode-go", door = id.endsWith("-go") ? "opencode-go" : "opencode";
  expect(await run(() => Response.json({ [door]: { models: {} } }))).toEqual(["unavailable", []]);
  expect(await run(() => Response.json({ [other]: { models: { [model]: { id: model } } } }))).toEqual(["unavailable", []]);
  expect(await run(() => Response.json({ [door]: { models: { [model]: { id: model } } } }))).toEqual(["ok", []]);
});

it("checks the model that the seller chose, at the provider's own addresses", async () => {
  const urls: string[] = [];
  const models = ["grok-4.3", "deepseek-v4-pro", "glm-5.4", "mistralai/codestral-2508", "gpt-6.2-sol"];
  const send: typeof fetch = async (url, init) => {
    const u = String(url);
    urls.push(u);
    if (u === "https://api.x.ai/v1/api-key") return Response.json({ api_key_disabled: false, api_key_blocked: false, team_blocked: false, acls: ["api-key:model:grok-4.3", "api-key:endpoint:*"] });
    const single = /^https:\/\/api\.(?:x\.ai|openai\.com)\/v1\/models\/(.+)$/.exec(u);
    if (single) return models.includes(single[1]!) ? Response.json({ id: single[1] }) : Response.json({}, { status: 404 });
    if (u.endsWith("/console/api/v1/models")) return Response.json(Object.fromEntries(["opencode", "opencode-go"].map(door => [door, { models: Object.fromEntries(models.map(id => [id, { id }])) }])));
    if (u.endsWith("/models")) return Response.json({ data: models.map(id => ({ id })) });
    if (control(init) || new Headers(init?.headers).get("x-goog-api-key") === "room-verification-invalid") return Response.json({}, { status: 401 });
    expect(init?.body).toBe("{}");
    return Response.json(u.includes("google") ? { error: { status: "INVALID_ARGUMENT", message: "contents are required" } } : { error: { type: "invalid_request_error", param: "model" } }, { status: 400 });
  };
  const model = (id: string, more = {}) => ({ model: { id, name: id, context: 1_000_000, output: 65_536, rates: { input: 1, cached: 1, write: 1, output: 1 }, efforts: [], ...more } });
  const check = (id: Parameters<typeof verifyAcpLogin>[0], choice: ReturnType<typeof model>) => verifyAcpLogin(id, "fake-only-for-this-test", send, undefined, choice);
  for (const [id, chosen] of [["grok", "grok-4.3"], ["dsh", "deepseek-v4-pro"], ["opencode", "glm-5.4"], ["opencode-go", "glm-5.4"], ["pi-opencode", "glm-5.4"], ["pi-opencode-go", "glm-5.4"], ["hermes", "mistralai/codestral-2508"], ["pi-openai", "gpt-6.2-sol"]] as const) {
    expect(await check(id, model(chosen)), id).toBe("ok");
    expect(await check(id, model("gone")), id).toBe(id === "grok" || id === "pi-openai" ? "missing-entitlement" : "unavailable");
  }
  urls.length = 0;
  expect(await check("antigravity", model("gemini-4-neon"))).toBe("ok");
  expect(new Set(urls)).toEqual(new Set(["https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent"]));
  urls.length = 0;
  const vertex = "vertex." + Buffer.from(JSON.stringify({ project: "test-project", access: "fake-only-for-this-test", expires: Date.now() + 600_000 })).toString("base64url");
  expect(await verifyAcpLogin("antigravity-business", vertex, send, undefined, model("gemini-4-carbon"))).toBe("ok");
  expect(new Set(urls)).toEqual(new Set(["https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-4-carbon:generateContent"]));
  // The key is the same one, whichever API the model speaks.
  for (const id of ["opencode", "opencode-go"] as const) expect(await check(id, model("glm-5.4", { api: "messages" })), id).toBe("ok");
});
