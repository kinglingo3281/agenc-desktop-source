/**
 * A Lite answer compressed on the wire. Codex's HTTP client asks for zstd or gzip and decodes either
 * (codex-rs/http-client/Cargo.toml:16). The room's runtime is the Core's Node 26, whose fetch decodes both, but an
 * allowed Node 22 runtime's fetch leaves zstd as it came, so the room decodes what it gets still compressed itself,
 * as a stream and within the bound of any answer. Here over HTTP on this computer: through the runtime's own fetch,
 * and through a plain HTTP client that decodes nothing, as such a fetch does.
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Readable, Transform } from "node:stream";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { liteAnswerText, planRoute } from "../../../../../../tests/fixtures/codex-room/provider.js";
import { firstTurn, planToken, roomRequest } from "../../../../../../tests/fixtures/codex-room/liteRoom.js";
import { checkCodexPlan, createCodexProxy } from "./responses.js";
import { ZstdFrames } from "./wire.js";

const answer = liteAnswerText("message");
// The answer cut after its first event: one zstd frame for that event, one for the rest, as a server that ends a frame at
// each flush sends it.
const firstEvent = answer.indexOf("\n\n") + 2;
const frames = [zlib.zstdCompressSync(Buffer.from(answer.slice(0, firstEvent))), zlib.zstdCompressSync(Buffer.from(answer.slice(firstEvent)))];
/** A skippable frame (RFC 8878 3.1.2), which a decoder passes over. */
const skippable = Buffer.concat([Buffer.from([0x50, 0x2a, 0x4d, 0x18, 3, 0, 0, 0]), Buffer.from("abc")]);
const megabyte = zlib.zstdCompressSync(Buffer.alloc(1024 * 1024, "\n"));
const bodies: Record<string, { coding?: string; bytes: Buffer; open?: boolean }> = {
  identity: { bytes: Buffer.from(answer) },
  gzip: { coding: "gzip", bytes: zlib.gzipSync(answer) },
  zstd: { coding: "zstd", bytes: zlib.zstdCompressSync(Buffer.from(answer)) },
  // 16 MiB of blank lines in a few hundred bytes: past the 12 MiB the host keeps of any answer, once decoded.
  "zstd-bomb": { coding: "zstd", bytes: zlib.zstdCompressSync(Buffer.alloc(16 * 1024 * 1024, "\n")) },
  "gzip-bomb": { coding: "gzip", bytes: zlib.gzipSync(Buffer.alloc(16 * 1024 * 1024, "\n")) },
  "zstd-broken": { coding: "zstd", bytes: Buffer.concat([Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), Buffer.from("not a zstd frame at all")]) },
  "gzip-broken": { coding: "gzip", bytes: Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from("not a gzip member at all")]) },
  "zstd-frames": { coding: "zstd", bytes: Buffer.concat([frames[0]!, skippable, frames[1]!]) },
  "gzip-members": { coding: "gzip", bytes: Buffer.concat([zlib.gzipSync(answer.slice(0, firstEvent)), zlib.gzipSync(answer.slice(firstEvent))]) },
  // Thirteen frames of 1 MiB each: each within the bound, together past it.
  "zstd-frames-bomb": { coding: "zstd", bytes: Buffer.concat(Array.from({ length: 13 }, () => megabyte)) },
  "zstd-cut": { coding: "zstd", bytes: Buffer.concat([frames[0]!, frames[1]!.subarray(0, frames[1]!.length - 3)]) },
};

/** `text` in a zstd frame flushed and not ended, as a server that flushes each event and keeps its answer open sends it. */
async function flushedFrame(text: string): Promise<Buffer> {
  const compress = zlib.createZstdCompress();
  const out: Buffer[] = [];
  compress.on("data", (chunk: Buffer) => out.push(chunk));
  compress.write(Buffer.from(text));
  await new Promise<void>((resolve) => compress.flush(zlib.constants.ZSTD_e_flush, () => resolve()));
  compress.destroy();
  return Buffer.concat(out);
}

let server: Server;
let base = "";
beforeAll(async () => {
  bodies["zstd-open"] = { coding: "zstd", bytes: await flushedFrame(answer), open: true };
  server = createServer((req, res) => {
    req.resume();
    const body = bodies[(req.url ?? "/").slice(1)];
    if (!body) return void res.writeHead(404).end();
    // No content type, as the plan's Lite route answered on mainnet.
    res.writeHead(200, { ...(body.coding && { "content-encoding": body.coding }), "openai-model": "gpt-6-luna" });
    if (body.open) res.write(body.bytes);
    else res.end(body.bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/";
});
afterAll(() => new Promise<void>((resolve) => {
  server.closeAllConnections();
  server.close(() => resolve());
}));

/** The runtime's own fetch, sent to this computer's server instead of the route. */
const throughFetch = (name: string) => (_url: string | URL | Request, init?: RequestInit) => fetch(base + name, init);
/** A plain HTTP client that decodes nothing, as a fetch without zstd leaves it: the body as it came, with its headers. */
const undecoded = (name: string) => (_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
  const req = httpRequest(base + name, { method: init?.method ?? "POST", signal: init?.signal ?? undefined }, (res) => {
    const headers = new Headers();
    for (const [key, value] of Object.entries(res.headers)) if (typeof value === "string") headers.set(key, value);
    resolve(new Response(Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>, { status: res.statusCode, headers }));
  });
  req.on("error", reject);
  req.end(typeof init?.body === "string" ? init.body : undefined);
});

// GPT-6 Luna: 0.10 and 0.50 dollars for a million tokens, and a tenth more for a region.
const cost = (input: number, output: number) => Math.ceil((input * 1_000 + output * 5_000) * 1.1) / 1e10;
/** A plan job's proxy on gpt-6-luna whose model requests `send` carries. */
const job = (send: (url: string | URL | Request, init?: RequestInit) => Promise<Response>) =>
  ({ proxy: createCodexProxy("codex-plan", planToken, 23, new AbortController().signal, send as typeof fetch, { model: "gpt-6-luna" }) });

describe("a Lite answer compressed on the wire", () => {
  it.each(["identity", "gzip", "zstd"])("is read through the runtime's own fetch over HTTP (%s)", async (name) => {
    const { proxy } = job(throughFetch(name));
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"text":"ready"');
    expect(proxy.costUsd()).toBeCloseTo(cost(1210, 18), 12);
  });

  it.each(["gzip", "zstd"])("is decoded by the room when the runtime's fetch leaves it compressed (%s)", async (name) => {
    const { proxy } = job(undecoded(name));
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"text":"ready"');
    expect(proxy.finished()).toBe(true);
  });

  it.each([["zstd-bomb", undecoded], ["gzip-bomb", undecoded], ["zstd-bomb", throughFetch]] as const)(
    "is read no further than any answer once decoded (%s)", async (name, send) => {
      const { proxy } = job(send(name));
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer was larger than the room reads");
    });

  it.each(["zstd-broken", "gzip-broken"])("says it could not be read when its bytes are not what its coding says (%s)", async (name) => {
    const { proxy } = job(undecoded(name));
    expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
    expect(proxy.problem()).toBe("ChatGPT's answer could not be read");
  });

  it("says so when this computer's Node has no zstd decoder at all", async () => {
    const saved = ["createZstdDecompress", "zstdDecompressSync"].map((name) => [name, Object.getOwnPropertyDescriptor(zlib, name)!] as const);
    for (const [name, descriptor] of saved) Object.defineProperty(zlib, name, { ...descriptor, value: undefined });
    try {
      const { proxy } = job(undecoded("zstd"));
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe("ChatGPT's answer came compressed with zstd, which this computer's Node cannot read");
    } finally {
      for (const [name, descriptor] of saved) Object.defineProperty(zlib, name, descriptor);
    }
  });

  it.each(["zstd-frames", "gzip-members"])("reads every frame or member of an answer the runtime's fetch leaves compressed (%s)", async (name) => {
    const { proxy } = job(undecoded(name));
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"text":"ready"');
    expect(proxy.finished()).toBe(true);
  });

  it("reads every frame where this computer's Node decodes only a body's first, as Node 24.20 does", async () => {
    // Node 24.20's zstd decoders, stream and whole, stop after a body's first frame (24.22 and 26 read on).
    const zstd = { stream: zlib.createZstdDecompress, whole: zlib.zstdDecompressSync };
    const firstOnly = (bytes: Buffer, options?: zlib.ZstdOptions) =>
      zstd.whole(bytes.length > frames[0]!.length && bytes.subarray(0, frames[0]!.length).equals(frames[0]!) ? frames[0]! : bytes, options);
    const saved = ["createZstdDecompress", "zstdDecompressSync"].map((name) => [name, Object.getOwnPropertyDescriptor(zlib, name)!] as const);
    Object.defineProperty(zlib, "zstdDecompressSync", { ...saved[1]![1], value: firstOnly });
    Object.defineProperty(zlib, "createZstdDecompress", { ...saved[0]![1], value: () => {
      const parts: Buffer[] = [];
      return new Transform({ transform(chunk, _, done) { parts.push(chunk); done(); }, flush(done) { done(null, firstOnly(Buffer.concat(parts))); } });
    } });
    try {
      const { proxy } = job(undecoded("zstd-frames"));
      const reply = await proxy.request(roomRequest(firstTurn));
      expect(reply.status, String(proxy.problem())).toBe(200);
      expect(proxy.finished()).toBe(true);
    } finally {
      for (const [name, descriptor] of saved) Object.defineProperty(zlib, name, descriptor);
    }
  });

  it.each([["zstd-frames-bomb", "ChatGPT's answer was larger than the room reads"], ["zstd-cut", "ChatGPT's answer could not be read"]])(
    "reads no further than any answer across frames, and not a frame cut short (%s)", async (name, problem) => {
      const { proxy } = job(undecoded(name));
      expect((await proxy.request(roomRequest(firstTurn))).status).toBe(502);
      expect(proxy.problem()).toBe(problem);
    });

  it("reads an answer whose zstd frame is flushed and not ended, and stops at the event that ends it", { timeout: 10_000 }, async () => {
    const { proxy } = job(undecoded("zstd-open"));
    const reply = await proxy.request(roomRequest(firstTurn));
    expect(reply.status, String(proxy.problem())).toBe(200);
    expect(reply.body).toContain('"text":"ready"');
    expect(proxy.finished()).toBe(true);
  });

  it("cuts a zstd body where each frame ends however its bytes come: run-length, raw and compressed blocks, checksums, skippable frames", () => {
    const checked = zlib.zstdCompressSync(Buffer.from(answer), { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } });
    const raw = zlib.zstdCompressSync(Buffer.from(Array.from({ length: 300_000 }, (_, i) => (i * 7919) % 251)));
    const runs = zlib.zstdCompressSync(Buffer.alloc(200_000, "a"));
    const parts = [frames[0]!, checked, skippable, raw, runs, frames[1]!];
    const body = Buffer.concat(parts);
    const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
    for (const size of [1, 3, 7, 4096, body.length]) {
      const cut = new ZstdFrames();
      const whole: Buffer[] = [];
      let open: Uint8Array[] = [];
      for (let at = 0; at < body.length; at += size) {
        for (const piece of cut.push(body.subarray(at, at + size))) {
          open.push(piece.bytes);
          if (!piece.end) continue;
          whole.push(Buffer.concat(open));
          open = [];
        }
      }
      expect(whole.map(base64), String(size)).toEqual(parts.filter((part) => part !== skippable).map(base64));
      expect(open).toEqual([]);
      expect(cut.between).toBe(true);
      expect(cut.skipped).toBe(3);
    }
    // A body cut inside a frame has not ended between frames; bytes that are not zstd frames throw.
    const cut = new ZstdFrames();
    cut.push(raw.subarray(0, raw.length - 2));
    expect(cut.between).toBe(false);
    expect(() => new ZstdFrames().push(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x08, 0]))).toThrow();
    expect(() => new ZstdFrames().push(Buffer.from("not a zstd frame"))).toThrow();
  });

  it("passes the room's check before a claim when the route compresses its answer", async () => {
    for (const name of ["gzip", "zstd"]) {
      const route = planRoute({ models: [{ slug: "gpt-6-luna", visibility: "list" }] }, () => { throw new Error("unused"); });
      const send = vi.fn<typeof fetch>(async (url, init) => String(url).includes("/codex/models") ? route(url, init) : undecoded(name)(url, init));
      await expect(checkCodexPlan(planToken, new AbortController().signal, vi.fn(), send), name).resolves.toBe("gpt-6-luna");
    }
  });
});
