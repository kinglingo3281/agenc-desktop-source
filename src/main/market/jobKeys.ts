// The provider key door: how a paid job's Core session gets the key of the
// one AI provider it runs on (`paidJobModel.ts`), from the keys a chat of the
// person gets. Never every key: only the chosen provider's key, base URL and
// companions. A stranger's job gets an API key only, with that provider's
// sign-in choice set to the key ("api-key"); only the person's own job
// (`source: "own"`) gets the person's sign-in choice for that provider.
//
// Readiness returns metadata. To receive a login, the socket peer must be the
// wallet's room process with a live job deadline and the matching executor.
// The per-start token alone never authorizes credential delivery.
// A job whose model call was refused for its key tells this door which
// provider, so Market says which key the seller's jobs need (`onKeyFailure`).

import { paidLoginCurrent, paidTokenMatches, providerAdmissionMatches } from "./paidAgent.js";
import { AROUND_JOB_MS, checkedChoice, LONGEST_JOB_MS, storedChoice } from "./paidModelChoice.js";
import type { ReadRoomLaunch } from "./roomLaunch.js";
import { monotonicMs } from "./jobRoom/bootClock.js";
import { isPiRoomAgent } from "../../shared/piRoomAgents.js";
import { isCodexChoice } from "../../shared/paidAgent.js";
import type { PaidModelChoice } from "../../shared/paidModels.js";
import { randomBytes } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { PROVIDER_ENV_GROUPS } from "../providerEnvOverrides.js";
import { roomLoginWords } from "../../shared/paidAgent.js";
import {
  JOB_KEYS_MAX_LINE,
  JOB_KEYS_SOCKET,
  JOB_KEYS_TOKEN,
  keysForProvider,
  onlyKeyNames,
  sameToken,
} from "./jobRoom/jobKeysClient.js";

export interface JobKeysDoor {
  readonly socketPath: string;
  readonly tokenPath: string;
  /** The provider a paid job last found without a working key, until a key for it is there. */
  missing(): string | null;
  close(): Promise<void>;
}

export interface JobKeysOptions {
  readonly readLaunch?: ReadRoomLaunch;
  readonly verifyProvider?: (id: import("../../shared/paidRoomAgents.js").PaidRoomAgent, version: string, token: string, stop: AbortSignal, held?: PaidModelChoice) => Promise<string | null>;
  readonly lease?: (socket: Socket, version: string) => void;
  /** The chosen agent's login for a room; `check`: the room's check before a claim asks, which is answered within its wait. */
  readonly roomAgent?: (lifetimeMs?: number, check?: boolean) => import("./jobRoom/jobKeysClient.js").JobKeysAnswer["roomAgent"] | Promise<import("./jobRoom/jobKeysClient.js").JobKeysAnswer["roomAgent"]>;
  /** `<userData>/market-jobs`: made 0700 if it is not there, refused if it is not this user's own. */
  readonly folder: string;
  /** The provider environment a chat's session gets now (keys, their endpoints, the sign-in choices). */
  readonly sessionEnv: () => Record<string, string>;
  /** The provider and model paid jobs run on now, from that environment (`paidJobModel.ts`). Absent: Core's default. */
  readonly jobModel?: (env: Readonly<Record<string, string>>, own: boolean) => import("./jobRoom/jobKeysClient.js").PaidJobModel | null;
  /** A paid job's model call was refused for this provider's key. */
  readonly onKeyFailure?: (provider: string) => void;
  /** A key for the provider a paid job found missing is there now. */
  readonly onKeyFound?: (provider: string) => void;
  readonly log?: (line: string) => void;
}

/** True when the environment holds a key Core reads for this provider. */
export function hasKeyFor(provider: string, env: Readonly<Record<string, string>>): boolean {
  const group = PROVIDER_ENV_GROUPS.find((entry) => entry.provider === provider);
  return group !== undefined && group.keys.some((name) => (env[name]?.trim().length ?? 0) > 0);
}

/** Providers' names as Settings > Providers shows them; any other is named by its id. */
const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  grok: "xAI Grok", openai: "OpenAI", "openai-compatible": "OpenAI compatible", anthropic: "Anthropic",
  deepseek: "DeepSeek", gemini: "Google Gemini", mistral: "Mistral", openrouter: "OpenRouter", groq: "Groq",
  "ollama-cloud": "Ollama Cloud", kimi: "Kimi (Moonshot)", qwen: "Qwen", minimax: "MiniMax", zai: "Z.AI",
  "nvidia-nim": "NVIDIA NIM", cerebras: "Cerebras", venice: "Venice AI", abliteration: "abliteration.ai",
};

/** A provider's name as Settings > Providers shows it. */
export function providerName(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider;
}

/** Market's sentence for a paid job whose model call was refused for its key. */
export function jobKeyLine(provider: string): string {
  const name = providerName(provider);
  return `Paid jobs need a ${name} API key. A job could not reach the AI model without one. Add it in Settings > Providers.`;
}

/** The folder must be a real directory of this user's, closed to everyone else. */
function privateFolder(folder: string): void {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const found = lstatSync(folder);
  const uid = process.getuid?.();
  if (!found.isDirectory() || (uid !== undefined && found.uid !== uid)) {
    throw new Error("The jobs' folder is not this user's own folder.");
  }
  if ((found.mode & 0o077) !== 0) chmodSync(folder, 0o700);
  if ((lstatSync(folder).mode & 0o077) !== 0) throw new Error("The jobs' folder could not be closed to others.");
}

/** Open the door for this start. A new token every time; the last start's socket and token go. */
export async function serveJobKeys(options: JobKeysOptions): Promise<JobKeysDoor> {
  privateFolder(options.folder);
  const socketPath = join(options.folder, JOB_KEYS_SOCKET);
  const tokenPath = join(options.folder, JOB_KEYS_TOKEN);
  rmSync(socketPath, { force: true });
  rmSync(tokenPath, { force: true });
  const token = randomBytes(32).toString("hex");
  let missing: string | null = null;
  // The last reason the door gave a room no login, so the log says each one once (a room asks before every claim).
  let said: string | null = null;
  const sockets = new Set<Socket>();

  const issued = new Map<string, number>();
  const answer = async (socket: Socket, message: { token?: unknown; method?: unknown; version?: unknown; provider?: unknown; lifetimeMs?: unknown; check?: unknown; held?: unknown }): Promise<object> => {
    if (typeof message.token !== "string" || !sameToken(message.token, token)) {
      throw new Error("refused");
    }
    const check = message.method === "keys" && message.check === true;
    const launch = check ? null : await options.readLaunch?.(socket);
    if (message.method === "verify") {
      if (!launch || !("check" in launch) || !options.verifyProvider || typeof message.version !== "string") throw new Error("refused");
      const login = await options.roomAgent?.(0, false);
      if (socket.destroyed || !login?.token || login.version !== message.version) throw new Error("refused");
      const held = message.held === undefined ? undefined : storedChoice(login.id, message.held);
      if (held === null) throw new Error("refused");
      socket.setTimeout(55_000);
      const stop = new AbortController();
      socket.once("close", () => stop.abort());
      // A selection change writes "stop" on this socket. The room closes it,
      // which also cancels the in-flight provider request.
      options.lease?.(socket, message.version);
      return { ok: true, problem: await options.verifyProvider(login.id, message.version, login.token, stop.signal, held) };
    }
    const job = launch && !("check" in launch) ? launch : null;
    if (!check && (!job || job.deadline <= monotonicMs())) throw new Error("refused");
    if (message.method === "keys") {
      const lifetime = message.lifetimeMs;
      if (lifetime !== undefined && (typeof lifetime !== "number" || !Number.isSafeInteger(lifetime) || lifetime < 0 || lifetime > LONGEST_JOB_MS + AROUND_JOB_MS)) throw new Error("Invalid job lifetime.");
      if (job) {
        const now = monotonicMs();
        for (const [key, deadline] of issued) if (deadline <= now) issued.delete(key);
        const key = [job.pid, job.agent, job.task, job.deadline].join("/");
        if (issued.has(key)) throw new Error("refused");
        issued.set(key, job.deadline);
      }
      const roomAgent = await options.roomAgent?.(lifetime as number | undefined, message.check === true);
      if (socket.destroyed || (job && job.deadline <= monotonicMs())) throw new Error("refused");
      if (roomAgent) {
        // No login now: the room is told why as a code of the closed set (`reason`), and the app log says the words made
        // here from it, once each time it changes.
        const why = roomAgent.token || !roomAgent.reason ? null : roomLoginWords(roomAgent.reason);
        if (why !== said && why !== null) options.log?.(`paid jobs: the job room got no ${roomAgent.id} login: ${why}`);
        said = why;
        if (check) {
          const { id, version, reason } = roomAgent;
          return { ok: true, roomAgent: { id, version, reason, ready: roomAgent.ready === true || Boolean(roomAgent.token), token: null } };
        }
        const executor = roomAgent.id === "claude-code" || isCodexChoice(roomAgent.id) ? roomAgent.id :
          (isPiRoomAgent(roomAgent.id) ? "pi:" : "acp:") + roomAgent.id + ":" + roomAgent.version;
        if (executor !== job?.executor) throw new Error("refused");
        const { id, version, token } = roomAgent;
        if (token && (id === "claude-code" || isCodexChoice(id))) {
          const admitted = version && (id === "codex-plan"
            ? paidLoginCurrent(options.folder, version, undefined, token) && paidTokenMatches(options.folder, version, token) &&
              checkedChoice(options.folder, version, id, token)
            : providerAdmissionMatches(options.folder, version, token));
          if (!admitted) return { ok: true, roomAgent: { id: roomAgent.id, version: roomAgent.version, token: null } };
        }
        return { ok: true, roomAgent };
      }
      if (!check && job?.executor !== "core") throw new Error("refused");
      const all = onlyKeyNames(options.sessionEnv());
      if (missing !== null && hasKeyFor(missing, all)) {
        const found = missing;
        missing = null;
        options.onKeyFound?.(found);
      }
      // Only the person's own job may run on a sign-in; anything else is a stranger's.
      const own = job?.own === true;
      const model = options.jobModel?.(all, own) ?? null;
      // One provider's key, never every key: the one the job runs on, with
      // its base URL and companions, on the key (own job: the person's choice).
      return { ok: true, env: check ? {} : keysForProvider(all, model?.provider ?? null, own), missing, model };
    }
    if (message.method === "keyFailed" && typeof message.provider === "string" && /^[a-z0-9-]{1,40}$/.test(message.provider) &&
        // Only the provider paid jobs run on now can be the key they need.
        (options.jobModel === undefined || options.jobModel(onlyKeyNames(options.sessionEnv()), job?.own === true)?.provider === message.provider)) {
      missing = message.provider;
      options.log?.(`a paid job's model call was refused for its ${message.provider} key`);
      options.onKeyFailure?.(message.provider);
      return { ok: true };
    }
    return { ok: false, error: "unknown request" };
  };

  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.setEncoding("utf8");
    socket.setTimeout(15_000, () => socket.destroy());
    let buffered = "";
    socket.on("data", async (chunk: string) => {
      buffered += chunk;
      if (buffered.length > JOB_KEYS_MAX_LINE) return void socket.destroy();
      const end = buffered.indexOf("\n");
      if (end === -1) return;
      const line = buffered.slice(0, end);
      buffered = "";
      socket.removeAllListeners("data");
      let reply: object;
      try {
        const message = JSON.parse(line);
        if (message?.method === "lease" && options.lease && typeof message.token === "string" &&
            sameToken(message.token, token) && typeof message.version === "string") {
          const peer = await options.readLaunch?.(socket);
          if (!peer || socket.destroyed || (!("check" in peer) && peer.deadline <= monotonicMs())) throw new Error("refused");
          options.lease(socket, message.version);
          socket.setTimeout(0);
          socket.removeAllListeners("data");
          socket.write("ready\n");
          return;
        }
        reply = await answer(socket, message);
      } catch {
        // No token, a wrong one, or not a request: nothing is said about why.
        reply = { ok: false, error: "refused" };
      }
      socket.end(JSON.stringify(reply) + "\n");
    });
    socket.on("error", () => socket.destroy());
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    // Made closed where this process may set its umask (not in a worker
    // thread); the folder is 0700 either way, and the socket is closed below.
    let umask: number | null = null;
    try { umask = process.umask(0o177); } catch { umask = null; }
    try {
      server.listen(socketPath, () => {
        server.off("error", reject);
        resolve();
      });
    } finally {
      if (umask !== null) process.umask(umask);
    }
  });
  chmodSync(socketPath, 0o600);
  // Written only once the socket is there, so a token always names a live door.
  writeFileSync(tokenPath, token + "\n", { mode: 0o600, flag: "wx" });

  return {
    socketPath,
    tokenPath,
    missing: () => missing,
    close: () =>
      new Promise<void>((resolve) => {
        rmSync(tokenPath, { force: true });
        for (const socket of sockets) socket.destroy();
        server.close(() => {
          rmSync(socketPath, { force: true });
          resolve();
        });
      }),
  };
}
