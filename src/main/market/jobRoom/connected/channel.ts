import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

export const MODEL_DISK = "model.raw";
const BLOCK = 4096,
  SLOT = 1024 * 1024;
/** The longest message each way, in bytes. */
export const MODEL_SLOT = SLOT;
/** From image version 6 on Claude Code's room reads it from the disk's size: a request with a million tokens fits. */
export const LARGE_SLOT = 8 * SLOT;

/**
 * Why the channel ended on an error of its own, in words that name no address, no path of the person's folders and no key, and
 * repeat nothing the room sent: one of this program's own plain sentences, the system's code for a refused file or connection,
 * or the kind of error.
 */
export function channelProblem(error: unknown): string {
  const { name, code, message } = (error ?? {}) as { name?: unknown; code?: unknown; message?: unknown };
  // What it says quotes the text that could not be read.
  if (error instanceof SyntaxError) return "the room sent something AgenC cannot read";
  if (typeof code === "string" && /^E[A-Z0-9]{2,20}$/.test(code)) return `this computer refused a file or a connection (${code})`;
  if (typeof message === "string" && /^[A-Z][a-z]*(?: [A-Za-z]{1,20}){1,14}\.$/.test(message)) return message[0]!.toLowerCase() + message.slice(1, -1);
  return `AgenC's side of the room failed${typeof name === "string" && /^[A-Z][A-Za-z]{2,30}$/.test(name) ? ` (${name})` : ""}`;
}

// Two fixed raw slots. The guest supplies neither host paths nor disk offsets.
export async function openModelChannel(
  dir: string,
  handle: (value: unknown) => Promise<unknown>,
  stop: AbortController,
  slot = MODEL_SLOT,
  /** Told why it ended by itself (`channelProblem`), before `stop`. Never for an end from outside, such as the job's deadline. */
  ended?: (why: string) => void,
) {
  const REPLY = BLOCK + slot;
  const path = join(dir, MODEL_DISK);
  const file = await open(path, "wx+", 0o600);
  try {
    await file.truncate(2 * REPLY);
  } catch (error) {
    await file.close();
    throw error;
  }
  const poll = async () => {
    const header = Buffer.alloc(8);
    let next = 1;
    while (!stop.signal.aborted) {
      if ((await file.read(header, 0, 8, 0)).bytesRead !== 8) throw new Error("Short room header.");
      if (header.readUInt32LE(0) !== next) {
        await delay(20, undefined, { signal: stop.signal });
        continue;
      }
      const length = header.readUInt32LE(4);
      if (length < 2 || length > slot) throw new Error("Invalid room request.");
      const data = Buffer.alloc(length);
      if ((await file.read(data, 0, length, BLOCK)).bytesRead !== length)
        throw new Error("Short room request.");
      const result = Buffer.from(JSON.stringify(await handle(JSON.parse(data.toString("utf8")))));
      if (stop.signal.aborted) return;
      if (result.length > slot) throw new Error("Room reply too large.");
      if ((await file.write(result, 0, result.length, REPLY + BLOCK)).bytesWritten !== result.length)
        throw new Error("Short room reply.");
      header.writeUInt32LE(next++, 0);
      header.writeUInt32LE(result.length, 4);
      if ((await file.write(header, 0, 8, REPLY)).bytesWritten !== 8) throw new Error("Short room header.");
    }
  };
  const done = poll().catch((error: unknown) => {
    if (!stop.signal.aborted) ended?.(channelProblem(error));
    stop.abort();
  });
  return async () => {
    stop.abort();
    await done;
    await file.close();
    await rm(path, { force: true });
  };
}
