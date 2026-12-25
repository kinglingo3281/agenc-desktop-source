/**
 * Bug J (0.1.22 real-money test on the Linux PC): with "ChatGPT plan (Codex login)" every claim was refused, because
 * the room's check required gpt-5.4-mini-2026-03-17, which the plan no longer lists, and read at most 256 KiB of a
 * catalog that is about 650 KB. The catalog below is the one the PC's own Codex CLI cached (slugs and visibility
 * only). The plan now runs the seller's model where its catalog lists it, carried from the check to the job
 * (paidModelChoice.test.ts).
 */
import { describe, expect, it, vi } from "vitest";
import { reviewedModels, startingModels, type PaidModelChoice } from "../../../../../shared/paidModels.js";
import { PC_PLAN_CATALOG_2026_12_02, planCatalog } from "../../../../../../tests/fixtures/codex-room/planCatalog.js";
import { liteStreamReply, planRoute, streamReply } from "../../../../../../tests/fixtures/codex-room/provider.js";
import { checkCodexPlan, codexCheckFailure, createCodexProxy, MODEL, NO_PLAN_EFFORT, NO_PLAN_MODEL, PLAN_MODELS } from "./responses.js";
import { GUEST_MODEL, liteModel, planRefusal, servedBy } from "./wire.js";

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");
// A stand-in ChatGPT login: only the account claim the host sends as chatgpt-account-id.
const token = b64({ alg: "none", kid: "practice-only" }) + "." +
  b64({ exp: 4102444800, "https://api.openai.com/auth": { chatgpt_account_id: "acct-practice" } }) + ".practice-only-host-credential-77";
const signal = new AbortController().signal;
const message = (text: string) => ({ type: "message", role: "assistant", content: [{ type: "output_text", text }] });
const input = {
  method: "POST", host: "127.0.0.1:18321", path: "/v1/responses", authorization: "Bearer room-placeholder",
  body: { model: GUEST_MODEL, stream: true, store: false, input: [{ role: "user", content: [{ type: "input_text", text: "Hello" }] }] },
};
const chosen = (id: string, effort: PaidModelChoice["effort"] = "low"): PaidModelChoice => ({ model: reviewedModels.openai.find((row) => row.id === id)!, ...(effort && { effort }) });
const without = (...slugs: string[]) => PC_PLAN_CATALOG_2026_12_02.filter(([slug]) => !slugs.includes(slug));

describe("the plan's model, from the plan's own catalog", () => {
  it("is the seller's own choice, where the PC's plan lists it", () => {
    expect(PLAN_MODELS).toEqual(["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna", "gpt-5.4-mini-2026-03-17"]);
    for (const [id, refusal] of [["gpt-6.2-sol", null], ["gpt-6.1-terra", null], ["gpt-6-luna", null], ["gpt-6.3-astra", "model"], [MODEL, "model"]] as const)
      expect(planRefusal(planCatalog(), chosen(id)), id).toBe(refusal);
    expect(planRefusal(planCatalog([...PC_PLAN_CATALOG_2026_12_02, [MODEL, "list"]]), chosen(MODEL, "none"))).toBeNull();
  });

  it("is refused at an effort that the catalog leaves out, and taken where the catalog says nothing about efforts", () => {
    const row = (levels?: unknown) => ({ models: [{ slug: "gpt-6.3-astra", visibility: "list", ...(levels !== undefined && { supported_reasoning_levels: levels }) }] });
    const levels = ["low", "medium", "high"].map((effort) => ({ effort, description: "x" }));
    expect(planRefusal(row(levels), chosen("gpt-6.3-astra", "high"))).toBeNull();
    expect(planRefusal(row(levels), chosen("gpt-6.3-astra", "max"))).toBe("effort");
    expect(planRefusal(row(), chosen("gpt-6.3-astra", "max"))).toBeNull();
  });

  it("is no model the plan hides, and nothing from a catalog it cannot read", () => {
    expect(planRefusal(planCatalog([["gpt-6-luna", "hide"], ["gpt-6.2-sol", "list"]]), chosen("gpt-6-luna"))).toBe("model");
    expect(planRefusal({ models: ["gpt-6-luna", null, { slug: "gpt-6-luna" }] }, chosen("gpt-6-luna"))).toBe("model");
    for (const catalog of [null, [], {}, { models: {} }]) expect(planRefusal(catalog, chosen("gpt-6-luna"))).toBe("unreadable");
  });

  it("reads the whole catalog the plan's route sends, at its real size, and names the model", async () => {
    const body = JSON.stringify(planCatalog());
    expect(Buffer.byteLength(body)).toBeGreaterThan(512 * 1024);
    const refused = vi.fn();
    const route = planRoute(JSON.parse(body));
    const send = vi.fn<typeof fetch>(route);
    await expect(checkCodexPlan(token, signal, refused, send)).resolves.toBe("gpt-6-luna");
    // The catalog, then the check's one test request to the model it names (liteRoute.test.ts).
    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[0]![0])).toMatch(/^https:\/\/chatgpt\.com\/backend-api\/codex\/models\?/);
    expect(String(send.mock.calls[1]![0])).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(JSON.parse(String(send.mock.calls[1]![1]!.body)).model).toBe("gpt-6-luna");
    // The seller's own choice, and a test request at the model's least effort.
    await expect(checkCodexPlan(token, signal, refused, send, chosen("gpt-6.2-sol", "max"))).resolves.toBe("gpt-6.2-sol");
    expect(JSON.parse(String(send.mock.calls[3]![1]!.body))).toMatchObject({ model: "gpt-6.2-sol", reasoning: { effort: "low" } });
    expect(refused).not.toHaveBeenCalled();
  });

  it("says plainly that the plan does not have the chosen model or effort, takes no other one, and keeps the login", async () => {
    const refused = vi.fn();
    const send = vi.fn<typeof fetch>(async () => Response.json(planCatalog(without("gpt-6-luna"))));
    await expect(checkCodexPlan(token, signal, refused, send)).rejects.toThrow(NO_PLAN_MODEL);
    await expect(checkCodexPlan(token, signal, refused, send, chosen("gpt-6.3-astra", "max"))).rejects.toThrow(NO_PLAN_MODEL);
    const levels = { models: [{ slug: "gpt-6.2-sol", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] }] };
    await expect(checkCodexPlan(token, signal, refused, async () => Response.json(levels), chosen("gpt-6.2-sol", "max"))).rejects.toThrow(NO_PLAN_EFFORT);
    expect(send).toHaveBeenCalledTimes(2);
    for (const line of [NO_PLAN_MODEL, NO_PLAN_EFFORT]) {
      expect(line).toMatch(/^The ChatGPT plan does not offer .* Choose another .* in Settings > Market\.$/);
      expect(line).not.toMatch(/—/);
      expect(codexCheckFailure(line)).toBe(true);
    }
    expect(refused).not.toHaveBeenCalled();
  });

  it("still says only that it could not verify a refused login, an unreadable answer or one past its bound", async () => {
    const refused = vi.fn();
    for (const reply of [new Response(token, { status: 401 }), new Response("{not json"), Response.json(planCatalog(undefined, 400_000))]) {
      const send = vi.fn<typeof fetch>(async () => reply);
      const error = await checkCodexPlan(token, signal, refused, send).catch((e: Error) => e);
      expect(String(error)).toBe("Error: Codex could not verify access to the plan model.");
    }
    expect(refused).toHaveBeenCalledOnce();
  });
});

describe("a plan job on the model its check chose", () => {
  // A plan model's answer on that model's own route: on a Lite model's each item comes in its own done event (and only
  // those count, as in Codex), on the old snapshot's the standard stream. `named` is what the answer's responses name,
  // `served` the route's own header.
  const SMALL = { input_tokens: 120, input_tokens_details: { cached_tokens: 20 }, output_tokens: 12, total_tokens: 132 };
  const answer = (model: string, named: string, served?: string) => liteModel(model)
    ? liteStreamReply([message("Welcome")], named, served ?? null, SMALL) : streamReply([message("Welcome")], named, served);
  function plan(model: string | undefined, reply: () => Response, cents = 78, choice = startingModels["codex-plan"]) {
    const send = vi.fn<typeof fetch>(async () => reply());
    return { proxy: createCodexProxy("codex-plan", token, cents, signal, send, { choice, ...(model !== undefined && { model }) }), send };
  }

  it("sends that model, and only on the official ChatGPT route", async () => {
    const { proxy, send } = plan("gpt-6-luna", () => answer("gpt-6-luna", "gpt-6-luna", "gpt-6-luna"));
    const reply = await proxy.request(input);
    expect(reply.status).toBe(200);
    expect(String(send.mock.calls[0]![0])).toBe("https://chatgpt.com/backend-api/codex/responses");
    expect(JSON.parse(String(send.mock.calls[0]![1]!.body)).model).toBe("gpt-6-luna");
    // The room still sees only its own name for the model.
    expect(reply.body).toContain('"model":"' + GUEST_MODEL + '"');
    expect(reply.body).not.toContain("gpt-6-luna");
    expect(proxy.finished()).toBe(true);
  });

  it("takes an answer only when every model it declares is the checked one or its dated snapshot", async () => {
    for (const [named, served] of [["gpt-6-luna", "gpt-6-luna"], ["gpt-6-luna", "GPT-6-Luna"], ["gpt-6-luna-2026-11-20", undefined],
      ["gpt-6-luna", undefined], ["gpt-6-luna-2026-11-20", "gpt-6-luna"]] as const) {
      const { proxy } = plan("gpt-6-luna", () => answer("gpt-6-luna", named, served));
      expect((await proxy.request(input)).status, named + " " + served).toBe(200);
    }
  });

  it("refuses an answer from any other model: a reroute, the old snapshot, another tier, or a field the header contradicts", async () => {
    for (const [named, served] of [["gpt-6-luna", "gpt-5.2"], [MODEL, undefined], ["gpt-6-luna-900k", undefined], ["gpt-5.6-luna", undefined],
      ["gpt-6-luna", "gpt-6-luna-pro"], ["gpt-6-luna-internal", "GPT-6-Luna"]] as const) {
      const { proxy } = plan("gpt-6-luna", () => answer("gpt-6-luna", named, served));
      const reply = await proxy.request(input);
      expect(reply.status, named + " " + served).toBe(502);
      expect(proxy.problem(), named + " " + served).toMatch(/^ChatGPT's answer came from another model(?: \((?:gpt-5\.2|gpt-5\.4-mini-2026-03-17|gpt-5\.6-luna)\))?$/);
      expect(reply.body).not.toContain("Welcome");
      expect(proxy.finished()).toBe(false);
    }
  });

  it("sends nothing at all when the check was for no model or for another one than the job's, or for a room that names one", async () => {
    for (const model of [undefined, "gpt-6.2-sol", "gpt-5.4-mini"] as const) {
      const { proxy, send } = plan(model, () => streamReply([message("Welcome")], "gpt-6-luna", "gpt-6-luna"));
      expect((await proxy.request(input)).status).toBe(403);
      expect(proxy.problem()).toBe("no ChatGPT plan model was checked for the job");
      expect(send).not.toHaveBeenCalled();
    }
    const { proxy, send } = plan("gpt-6-luna", () => streamReply([message("Welcome")], "gpt-6-luna", "gpt-6-luna"));
    for (const named of ["gpt-6-luna", MODEL, "gpt-6.2-sol"])
      expect((await proxy.request({ ...input, body: { ...input.body, model: named } })).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
  });

  // T8 (0.1.22 mainnet): a $1.00 request was refused before the claim, because a plan call held a whole context window
  // and a whole answer, 78 cents. A plan call is priced from the request the room sends (0.1.23), at the chosen model's price.
  it("prices a plan call from what it sends, for every model of the table at its own price", async () => {
    for (const [model, enough] of [["gpt-6.3-astra", 40], ["gpt-6.2-sol", 10], ["gpt-6.1-terra", 5], ["gpt-6-luna", 1], [MODEL, 5]] as const) {
      const choice = chosen(model), { rates } = choice.model;
      const short = plan(model, () => answer(model, model, model), Math.floor(enough / 2), choice);
      expect((await short.proxy.request(input)).status, model).not.toBe(200);
      expect(short.send).not.toHaveBeenCalled();
      const pays = plan(model, () => answer(model, model, model), enough, choice);
      expect((await pays.proxy.request(input)).status, model).toBe(200);
      expect(pays.proxy.costUsd()).toBeCloseTo((100 * rates.input + 20 * rates.cached + 12 * rates.output) * 1.1 / 1e10, 9);
    }
  });

  it("runs the API key's job on its own choice, whatever plan model is around", async () => {
    const send = vi.fn<typeof fetch>(async (url) =>
      String(url).endsWith("/input_tokens") ? Response.json({ input_tokens: 30 }) : streamReply([message("Welcome")]));
    const proxy = createCodexProxy("codex-api", "stand-in-api-key-0123456789", 100, signal, send, { model: "gpt-6-luna" });
    expect((await proxy.request(input)).status).toBe(200);
    expect(send.mock.calls.map(call => JSON.parse(String(call[1]!.body)).model)).toEqual([MODEL]);
  });
});

describe("the provider's word for the model it ran", () => {
  it("is the model asked for, or that model's dated snapshot, never another", () => {
    expect(servedBy("gpt-6-luna", "gpt-6-luna")).toBe(true);
    expect(servedBy("GPT-6-Luna", "gpt-6-luna")).toBe(true);
    expect(servedBy("gpt-6-luna-2026-11-20", "gpt-6-luna")).toBe(true);
    expect(servedBy(MODEL, MODEL)).toBe(true);
    for (const other of ["gpt-6-luna-900k", "gpt-6-luna-pro", "gpt-6-lunar", "gpt-6-luna-2026-11", "gpt-5.4-mini", "", null, 7])
      expect(servedBy(other, other === "gpt-5.4-mini" ? MODEL : "gpt-6-luna")).toBe(false);
  });
});
