// The room process uses this transport only after it has checked the request.
export const providerFetch: typeof fetch = (...args) => fetch(...args);

type Sender = NonNullable<RequestInit["dispatcher"]>;
/**
 * What a request takes along so that its provider may say nothing for `ms`, before its answer and in the middle of it. Node's fetch
 * gives up after five minutes and has no setting for it. What sends for it inside Node (undici) takes the two limits with each
 * request, and fetch takes another sender: this one hands on to Node's own and adds them.
 */
export function quietFor(ms: number): { dispatcher?: Sender } {
  // Node loads its fetch, and with it the sender, when a part of it is first used.
  void Response;
  const all = globalThis as unknown as Record<symbol, Sender | undefined>;
  const sender = all[Symbol.for("undici.globalDispatcher.2")] ?? all[Symbol.for("undici.globalDispatcher.1")];
  return sender ? { dispatcher: { dispatch: (request, handler) => sender.dispatch({ ...request, headersTimeout: ms, bodyTimeout: ms }, handler) } as Sender } : {};
}
