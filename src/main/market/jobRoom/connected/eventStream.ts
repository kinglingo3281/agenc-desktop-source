// An answer that comes as server-sent events, read while it comes. A long answer takes its time, so only silence ends it.
import { LostConnection } from "../modelCall.js";

/** How long a provider may say nothing. Node's own fetch gives up after five minutes too. */
export const SILENCE_MS = 5 * 60_000;
// Far more than the longest answer of any model. They only keep a broken provider from filling the memory.
const STREAM_BYTES = 512 * 1024 * 1024;
const EVENT_CHARS = 32 * 1024 * 1024;

/** The `data` of each event, in order. The last one may lack its blank line: whether it is whole shows when it is read. */
export async function* eventData(response: Response, silenceMs = SILENCE_MS): AsyncGenerator<string, void, undefined> {
  if (!response.body) throw new Error("The answer had no body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let rest = "", size = 0, held = 0, data: string[] = [];
  try {
    while (true) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new LostConnection("The answer stopped arriving.")), silenceMs); });
      const { done, value } = await Promise.race([reader.read(), silence]).finally(() => clearTimeout(timer));
      size += value?.length ?? 0;
      rest += done ? decoder.decode() : decoder.decode(value, { stream: true });
      if (size > STREAM_BYTES || rest.length + held > EVENT_CHARS) throw new Error("The answer was too large.");
      // A CR at the end may be the first half of a CRLF.
      const open = !done && rest.endsWith("\r");
      const lines = (open ? rest.slice(0, -1) : rest).split(/\r\n|\n|\r/);
      rest = done ? "" : lines.pop()! + (open ? "\r" : "");
      if (done) lines.push("");
      for (const line of lines) {
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
          held = 0;
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line[5] === " " ? 6 : 5));
          held += line.length;
        }
      }
      if (done) return;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
