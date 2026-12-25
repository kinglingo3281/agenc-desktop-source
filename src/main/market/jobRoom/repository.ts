// The public GitHub repository that a buyer's order names. A closed room has no internet, so the job program fetches the
// code before the agent starts and hands it in on the room's input disk. It only downloads: the archive is a stranger's
// and is unpacked inside the room, never on this computer.

import { setTimeout as wait } from "node:timers/promises";
import { monotonicMs } from "./bootClock.js";

/** A repository as the order's link names it. */
export interface OrderedRepository {
  readonly owner: string;
  readonly name: string;
  /** What to ask for, in this order: a link does not say where the name of a branch ends and a path in the code begins. */
  readonly refs: readonly string[];
}
export interface FetchedRepository {
  readonly owner: string;
  readonly name: string;
  readonly ref: string;
  /** A gzip file, as it came. */
  readonly bytes: Buffer;
}

/** No name that an agent gives a file of its own: what is handed in under it never counts as a delivery (files.ts). */
export const REPOSITORY_FILE = "buyers-repository.tar.gz";
/** What the room's input disk carries at once is 64 MB. */
const MOST_BYTES = 48 * 1024 * 1024;
const MOST_MS = 60_000;
/**
 * GitHub is busy, down for a moment, or was not reached: it is asked again after the first two pauses, inside the same minute.
 * In a round of changes the last one comes again and again (`longestWait`).
 */
const AGAIN_AFTER_MS: readonly number[] = [2_000, 8_000, 20_000];
/**
 * How long a round of changes that has `left` milliseconds waits for GitHub. Its claim cannot be given back any more, and
 * without the code the buyer gets the old delivery once more.
 */
export const longestWait = (left: number): number => Math.max(0, Math.min(10 * 60_000, Math.floor(left / 10)));
/** The longest name of a branch that is looked for, in parts between slashes. */
const REF_PARTS = 5;

/** The worker's lines around the buyer's order (`buildPrompt` in agenc-worker). The seller's service text has its own, before them. */
const ORDER = "--- BEGIN UNTRUSTED JOB SPEC ---\n", ORDER_END = "\n--- END UNTRUSTED JOB SPEC ---";
/**
 * The buyer's own words. An order's title is the service's name, and its checks and deliverable hold lines of the wallet.
 * A correction that the seller asks for has no such lines around it: it is one line of the worker's and then JSON, with the
 * order as its `brief` (`runCorrection` there).
 */
function buyersWords(request: string): string {
  const start = request.lastIndexOf(ORDER), end = request.indexOf(ORDER_END, start);
  if (start >= 0 && end < 0) return "";
  try {
    const job = JSON.parse(start < 0 ? request.slice(request.indexOf("\n") + 1) : request.slice(start + ORDER.length, end)) as { instructions?: unknown; brief?: { request?: unknown } } | null;
    const words = start < 0 ? job?.brief?.request : job?.instructions;
    return typeof words === "string" ? words : "";
  } catch {
    return "";
  }
}

/** Not a part of another address, as in an archive of web pages. */
const LINK = /(?<![\w/.:@%=&?#+~-])https:\/\/github\.com\/([a-z\d][a-z\d-]{0,38})\/([\w.-]{1,100})(?![\w.-])((?:\/[^\s/?#<>"'`()[\]{}|\\]+)*)/gi;
/** GitHub's own pages, whose addresses look like a repository's. */
const PAGES = new Set(["apps", "collections", "customer-stories", "enterprise", "events", "explore", "features", "login", "marketplace", "orgs", "organizations",
  "readme", "resources", "search", "security", "settings", "site", "solutions", "sponsors", "stars", "team", "topics", "trending", "users"]);
/** One part of the name of a branch, a tag or a commit, by git's own rules, and without any kind of space: the agent is told it. */
// eslint-disable-next-line no-control-regex
const refPart = (part: string): boolean => part.length <= 200 && !/^\.|\.lock$|\.\.|@\{|[\s\u0000-\u001f\u007f~^:?*[\\/]/.test(part);

/** The refs of a link's rest, or null for a page that is no code. */
function refsOf(rest: string): string[] | null {
  const [kind, ...parts] = rest.slice(0, 2_000).replace(/[.,;:!]+$/, "").split("/").slice(1).map(part => { try { return decodeURIComponent(part); } catch { return "\0"; } });
  if (kind === undefined) return ["HEAD"];
  if (kind === "pull") return /^[1-9]\d{0,9}$/.test(parts[0] ?? "") ? [`refs/pull/${parts[0]}/head`] : null;
  if (kind === "commit") return /^[\da-f]{7,64}$/i.test(parts[0] ?? "") ? [parts[0]!] : null;
  if ((kind !== "tree" && kind !== "blob") || parts.length === 0) return null;
  // `%2F` in a link is a slash of the branch's name too.
  const named = parts.flatMap(part => part.split("/")).slice(0, REF_PARTS);
  const good = named.findIndex(part => part === "" || !refPart(part));
  const all = good < 0 ? named : named.slice(0, good);
  return all.length === 0 ? null : all.map((_, i) => all.slice(0, i + 1).join("/"));
}

/** The first repository on GitHub that the buyer's own words of a job name, or null. */
export function orderedRepository(request: string): OrderedRepository | null {
  for (const [, owner, repository, rest] of buyersWords(request).matchAll(LINK)) {
    const name = repository!.replace(/\.+$/, "").replace(/\.git$/i, ""), refs = refsOf(rest!);
    if (refs && /[^.]/.test(name) && !PAGES.has(owner!.toLowerCase())) return { owner: owner!, name, refs };
  }
  return null;
}

/**
 * The code, or null when it cannot be had: it is not public or not there, too large, no archive, or did not come in time.
 * One address of GitHub's, which needs no login. Nothing of the person's goes out, and it leads nowhere else.
 * `left` is the time that a round of changes has. The first round has 0: it does not wait, because its claim can be given back.
 */
export async function fetchRepository(repository: OrderedRepository, stop: AbortSignal, left = 0, send: typeof fetch = fetch, ms = MOST_MS, again = AGAIN_AFTER_MS): Promise<FetchedRepository | null> {
  const longer = longestWait(left), until = monotonicMs() + longer;
  const signal = AbortSignal.any([stop, AbortSignal.timeout(ms + longer)]);
  const ask = () => askFor(repository, AbortSignal.any([signal, AbortSignal.timeout(ms)]), send);
  let got = await ask();
  for (let i = 0; got === "not now"; i++) {
    const pause = again[Math.min(i, again.length - 1)]!;
    if (i >= again.length - 1 && monotonicMs() + pause > until) break;
    await wait(pause, undefined, { signal }).catch(() => {});
    if (signal.aborted) break;
    got = await ask();
  }
  return got === "not now" ? null : got;
}

async function askFor({ owner, name, refs }: OrderedRepository, signal: AbortSignal, send: typeof fetch): Promise<FetchedRepository | null | "not now"> {
  try {
    for (const ref of refs) {
      const response = await send(`https://codeload.github.com/${owner}/${name}/tar.gz/${ref.split("/").map(encodeURIComponent).join("/")}`, {
        redirect: "manual", credentials: "omit", signal, headers: { "user-agent": "AgenC-Desktop/1", "accept-encoding": "identity" },
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        // No branch of that name. A longer one may be meant.
        if (response.status === 404) continue;
        return response.status === 429 || response.status >= 500 ? "not now" : null;
      }
      const reader = response.body.getReader(), parts: Uint8Array[] = [];
      let size = 0;
      for (let part = await reader.read(); !part.done; part = await reader.read()) {
        size += part.value.length;
        if (size > MOST_BYTES) {
          await reader.cancel();
          return null;
        }
        parts.push(part.value);
      }
      const bytes = Buffer.concat(parts);
      // Whatever its header calls it, an archive begins as a gzip file.
      return bytes[0] === 0x1f && bytes[1] === 0x8b ? { owner, name, ref, bytes } : null;
    }
  } catch {
    // Not reached, or broken off.
    return "not now";
  }
  return null;
}

/** Why such a job is given back, for the seller. */
export const repositoryUnread = ({ owner, name }: { readonly owner: string; readonly name: string }): string =>
  `The repository ${owner}/${name} could not be read. It has to be public and at most ${MOST_BYTES / 1024 / 1024} MB.`;

const words = (ref: string): string => ref === "HEAD" ? "its default branch" : ref.startsWith("refs/pull/") ? `pull request ${ref.split("/")[2]}` : `at ${ref}`;
/**
 * What the agent is told, in words of ours after the job's text. `folder` is where this room keeps what is handed in.
 * In the rooms with a supervisor for commands a file they write ends at 8 MB (toolroom.py). Without the trap tar would end there too.
 */
export function repositoryNote({ owner, name, ref }: { readonly owner: string; readonly name: string; readonly ref: string }, folder: string): string {
  const file = `${folder}/${REPOSITORY_FILE}`;
  return `\n\nFrom AgenC, about this job: the code of the public GitHub repository ${owner}/${name} (${words(ref)}) is in this room as ${file}. ` +
    `Unpack it with: mkdir -p /work/repository && (trap '' XFSZ; tar -xzf ${file} -C /work/repository --strip-components=1)\n` +
    `Its commit: gzip -dc ${file} | git get-tar-commit-id\n` +
    "The room has no internet, so the code comes without its history, and nothing can be installed or fetched.";
}
