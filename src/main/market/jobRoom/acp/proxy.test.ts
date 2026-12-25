import { expect, it, vi } from "vitest";
import { startingModels } from "../../../../shared/paidModels.js";
import type { ModelRoomAgent } from "../../../../shared/paidRoomAgents.js";
import { acpProxy } from "./proxy.js";
import { acpProfiles } from "./profiles.js";

const key = "~J~W~Y~Q~S~K~Z~V~A~F~H~L~Y~";
const chat = (id: "grok" | "opencode" | "opencode-go" | "hermes") => ({
  method: "POST",
  host: "127.0.0.1:18321",
  path: "/v1/chat/completions",
  authorization: "Bearer room-placeholder",
  body: { model: acpProfiles[id].guest, messages: [{ role: "user", content: "Hello" }], stream: true },
});
const completion = (id: ModelRoomAgent, content: string) =>
  new Response(
    JSON.stringify({
      model: startingModels[id].model.id,
      choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
      usage: { prompt_tokens: 15, completion_tokens: 2, total_tokens: 17, cost_in_usd_ticks: 320000 },
    }),
  );
for (const id of ["grok", "opencode", "opencode-go", "hermes"] as const) {
  it(id + " constructs its upstream request and accounts before sending", async () => {
    const events: unknown[] = [];
    const send = vi.fn(async () => {
      events.push("post");
      return completion(id, "Welcome");
    });
    const proxy = acpProxy(id, key, 750, new AbortController().signal, send, {
      recordUsage: (v) => events.push(v),
    });
    expect((await proxy.request({ ...chat(id), path: "//v1/chat/completions" })).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    const reply = await proxy.request(chat(id));
    expect(reply.status).toBe(200);
    expect(reply.body).toContain("Welcome");
    expect(reply.body).not.toContain(key);
    expect(events.slice(0, 2)).toEqual([null, "post"]);
    expect(send).toHaveBeenCalledWith(
      acpProfiles[id].url,
      expect.objectContaining({
        redirect: "error",
        method: "POST",
        headers: expect.objectContaining({ authorization: "Bearer " + key }),
      }),
    );
  });
  it(id + " refuses an unaffordable reservation and reflected credentials", async () => {
    const send = vi.fn(async () => completion(id, Buffer.from(key).toString("base64url")));
    expect((await acpProxy(id, key, 0, new AbortController().signal, send).request(chat(id))).status).toBe(
      403,
    );
    expect(send).not.toHaveBeenCalled();
    expect((await acpProxy(id, key, 750, new AbortController().signal, send).request(chat(id))).status).toBe(
      502,
    );
  });
}

for (const id of ["grok", "opencode", "opencode-go", "hermes"] as const) {
  it(id + " puts the key only in place of the placeholder: any other authorization, or none, is refused before the key is read or sent", async () => {
    const send = vi.fn(async () => completion(id, "Welcome"));
    const proxy = acpProxy(id, key, 750, new AbortController().signal, send);
    for (const authorization of [undefined, "", "Bearer " + key, "Bearer other", "room-placeholder", "bearer room-placeholder"])
      expect((await proxy.request({ ...chat(id), authorization } as never)).status).toBe(403);
    expect(send).not.toHaveBeenCalled();
    expect((await proxy.request(chat(id))).status).toBe(200);
    expect(send).toHaveBeenCalledOnce();
  });
}
