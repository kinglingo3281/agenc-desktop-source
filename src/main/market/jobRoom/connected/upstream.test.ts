import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it } from "vitest";
import { providerFetch, quietFor } from "./upstream.js";

/** A provider that says nothing for a second and a half, before its answer or in the middle of it. */
let server: Server, address = "";
beforeAll(async () => {
  server = createServer((request, response) => {
    request.resume();
    if (request.url === "/middle") response.write("first ");
    setTimeout(() => response.end("whole"), 1_500);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

it.each(["before", "middle"])("waits for a quiet provider (%s) as long as the request says, and no longer", async where => {
  const ask = (ms: number) => providerFetch(`${address}/${where}`, { method: "POST", body: "{}", ...quietFor(ms) }).then(response => response.text());
  expect(await ask(20_000)).toBe(where === "before" ? "whole" : "first whole");
  await expect(ask(300)).rejects.toMatchObject({ cause: { code: where === "before" ? "UND_ERR_HEADERS_TIMEOUT" : "UND_ERR_BODY_TIMEOUT" } });
});
