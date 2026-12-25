import { expect, it } from "vitest";
import { eventData } from "./eventStream.js";

const body = (pieces: readonly (string | Uint8Array)[], end = true) => new Response(new ReadableStream<Uint8Array>({
  start(controller) {
    for (const piece of pieces) controller.enqueue(typeof piece === "string" ? new TextEncoder().encode(piece) : piece);
    if (end) controller.close();
  },
}));
const all = async (response: Response, silence?: number) => {
  const read: string[] = [];
  for await (const data of eventData(response, silence)) read.push(data);
  return read;
};

it("reads events however the bytes are cut", async () => {
  const text = ": a comment\n\nevent: x\ndata: {\"a\":\"é\"}\r\n\r\ndata:two\r\ndata: lines\r\n\r\nid: 7\n\ndata: last\r\r";
  const bytes = new TextEncoder().encode(text), wanted = ['{"a":"é"}', "two\nlines", "last"];
  expect(await all(body([bytes]))).toEqual(wanted);
  for (const size of [1, 2, 3, 7]) expect(await all(body(Array.from({ length: Math.ceil(bytes.length / size) }, (_, i) => bytes.subarray(i * size, (i + 1) * size))))).toEqual(wanted);
  // The end of a stream ends its last event too. Whoever reads it sees whether it is whole.
  expect(await all(body(["data: one\n\ndata: {\"cut"]))).toEqual(["one", '{"cut']);
  expect(await all(body([]))).toEqual([]);
});

it("ends an answer that stopped arriving, and not one that takes its time", async () => {
  let more!: ReadableStreamDefaultController<Uint8Array>, stopped = false;
  const response = new Response(new ReadableStream<Uint8Array>({ start(controller) { more = controller; }, cancel() { stopped = true; } }));
  const read: string[] = [];
  const reading = (async () => { for await (const data of eventData(response, 120)) read.push(data); })();
  for (let i = 0; i < 5; i++) {
    await new Promise(resolve => setTimeout(resolve, 60));
    more.enqueue(new TextEncoder().encode(i % 2 ? ": still here\n\n" : `data: ${i}\n\n`));
  }
  await expect(reading).rejects.toThrow("stopped arriving");
  expect(read).toEqual(["0", "2", "4"]);
  expect(stopped).toBe(true);
});

it("takes a long answer in thousands of pieces without holding it", async () => {
  const count = 200_000, piece = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"word "}}]}\n\n'.repeat(100));
  let sent = 0, seen = 0;
  const response = new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (sent >= count) controller.close(); else { controller.enqueue(piece); sent += 100; } } }));
  for await (const data of eventData(response)) seen += data.length > 0 ? 1 : 0;
  expect(seen).toBe(count);
});
