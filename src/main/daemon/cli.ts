/**
 * CLI shell-outs and auth flows for DaemonBridge: the spawn environment and
 * PATH resolution every `agenc` child inherits, `agenc` command discovery,
 * the two command runners, the browser sign-in flows (xAI and OpenAI OAuth,
 * GitHub) and the config, MCP and provider commands.
 *
 * Bodies moved out of src/main/daemon.ts unchanged. A function that reads or
 * writes bridge state takes those fields explicitly as `bridge`
 * (CliBridgeFields); the bridge owns that object and keeps thin methods with
 * the original names for ipc.ts and index.ts.
 */

import { spawn } from "node:child_process";
import { accessSync, constants, mkdirSync, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { app } from "electron";

import { parseKimiChatModelListing } from "../../shared/kimiProvider.js";
import { commandLaunch, mergeSearchPath, resolveWindowsExecutable } from "../../shared/commandLaunch.js";
import { runFileBackedCommand } from "../fileBackedCommand.js";
import { startWithoutInheritedDescriptors } from "../inheritedDescriptors.js";
import { parseConfigValidationOutput, safeConfigError, supportsConfigValidation } from "../configDiagnostics.js";
import { isGitHubSignedOut, isMissingGitHubCli, parseGitHubAuthStatus, safeGitHubStatusError } from "../githubStatus.js";
import { decryptProviderKeys, listProviderKeys } from "../keystore.js";
import { OPENAI_API_KEY_ONLY, providerAuthEnvOverrides } from "../providerAuth.js";

/** Core's own "Sign in with ChatGPT" is not offered; OpenAI runs on its API key. */
const OPENAI_CHATGPT_SIGN_IN_OFF: boolean = true;
import {
  CredentialScopedSingleFlight,
  jsonCliError,
  parseOpenAiAuthStatus,
  parseOpenAiModels,
  safeOpenAiError,
  type OpenAiAuthStatus,
  type OpenAiModels,
} from "../openai-model-discovery.js";
import {
  resolvePrivateCoreRuntime,
  type PrivateCoreLaunchContract,
} from "../privateCoreRuntime.js";
import {
  DISABLED_PACKAGED_WHISPER_ENGINE,
  PACKAGED_WHISPER_ENGINE_REPAIR,
  resolvePackagedWhisperEngine,
} from "../whisperEngine.js";
import {
  PROVIDER_ENDPOINT_ENV_NAMES,
  HIDDEN_KEY_NAMES,
  providerEnvOverrides,
  scrubProviderSecrets,
} from "../providerEnvOverrides.js";
import { resolveAgencHome } from "../../vendor/agenc-sdk/index.js";
import { isRetiredProvider } from "../../shared/retiredProviders.js";
import type {
  GrokOauthProgress,
  ProviderStatusEntry,
} from "../../shared/types.js";

let packagedCoreRuntime: PrivateCoreLaunchContract | undefined;
let packagedCoreRuntimeResolved = false;
let packagedWhisperEngineResolved = false;
let packagedWhisperExecutable: string | undefined;
let packagedWhisperError: string | undefined;

/** Fixed public diagnostic; damaged Whisper resources must not disable chat. */
export function packagedWhisperEngineError(): string | undefined {
  if (app.isPackaged !== true) return undefined;
  if (!packagedWhisperEngineResolved) {
    try { packagedWhisperExecutable = resolvePackagedWhisperEngine().executable; }
    catch { packagedWhisperError = PACKAGED_WHISPER_ENGINE_REPAIR; }
    packagedWhisperEngineResolved = true;
  }
  return packagedWhisperError;
}

function withCoreWhisperEngine(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (app.isPackaged !== true) return env;
  packagedWhisperEngineError();
  // Apply last, after credentials/auth overlays. This is child launch state,
  // not a daemon RPC or a mutation of the Desktop process environment.
  return { ...env, AGENC_WHISPER_CLI: packagedWhisperExecutable ?? DISABLED_PACKAGED_WHISPER_ENGINE };
}

function privateCoreRuntime(): PrivateCoreLaunchContract | undefined {
  if (app.isPackaged !== true) return undefined;
  if (!packagedCoreRuntimeResolved) {
    packagedCoreRuntime = resolvePrivateCoreRuntime();
    packagedCoreRuntimeResolved = true;
  }
  if (packagedCoreRuntime === undefined) {
    throw new Error("Packaged AgenC Core runtime is missing");
  }
  return packagedCoreRuntime;
}

/** The packaged Core runtime, resolved and checked once: the one Core itself runs on. Null in development. */
export function packagedCore(): PrivateCoreLaunchContract | null {
  return privateCoreRuntime() ?? null;
}

/**
 * GUI processes launched from a desktop icon (or a tool-spawned dev server)
 * often carry a minimal env without the login shell's PATH, which breaks
 * the SDK's `agenc daemon start` autostart and our own `agenc` spawns.
 * Merge the usual install locations into PATH and resolve the CLI to an
 * absolute path when possible.
 */
export function spawnPathEnv(): NodeJS.ProcessEnv {
  const runtime = privateCoreRuntime();
  const extras = process.platform === "win32" ? [
    join(homedir(), ".local", "bin"),
    ...(process.env.ProgramFiles ? [join(process.env.ProgramFiles, "nodejs")] : []),
    ...(process.env.SystemRoot ? [join(process.env.SystemRoot, "System32"), join(process.env.SystemRoot, "System32", "OpenSSH")] : []),
  ] : [
    join(homedir(), ".local", "bin"),
    join(homedir(), ".local", "node", "bin"),
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    "/opt/homebrew/bin",
  ];
  const env = mergeSearchPath(process.env, runtime?.pathEntries ?? [], extras);
  // Market's alone (marketRpcVariable.ts), also where this process still has it.
  delete env.AGENC_MARKET_RPC_URL;
  if (runtime?.nodeLibraryPath !== undefined) {
    // Linux release artifacts ship libnode beside the private executable.
    // This is a native loader search path, not Node's JavaScript module path.
    env.LD_LIBRARY_PATH = [runtime.nodeLibraryPath, process.env.LD_LIBRARY_PATH]
      .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      .join(delimiter);
  }
  return env;
}

/**
 * The above plus the BYOK keys saved in-app (encrypted at rest), which the
 * daemon and every CLI call read from the environment via api_key_env.
 * Anything that is not an agenc process should take `spawnPathEnv` instead:
 * the keys are ours to hand the daemon, not to leak into a user's shell.
 */
export function agencSpawnEnv(): NodeJS.ProcessEnv {
  const launch = spawnPathEnv();
  const stored = decryptProviderKeys();
  // The daemon starts with this environment, and Core's routines build their
  // sessions from it, so endpoint settings come only from the same pairing
  // sessions get. That also keeps a key-store slot named like one out.
  const env = {
    ...scrubProviderSecrets({ ...launch, ...stored }, PROVIDER_ENDPOINT_ENV_NAMES),
    ...providerEnvOverrides(launch, stored, listProviderKeys()),
  };
  delete env.OPENAI_AUTH_MODE;
  delete env.GROK_AUTH_MODE;
  return withCoreWhisperEngine({ ...env, ...providerAuthEnvOverrides() });
}

/** Desktop BYOK must not masquerade as a Core-owned OAuth credential. */
function openAiCoreSpawnEnv(): NodeJS.ProcessEnv {
  const env = agencSpawnEnv();
  if (env.OPENAI_AUTH_MODE !== "api-key") delete env.OPENAI_API_KEY;
  return env;
}

/** OAuth subprocesses receive runtime/config context, never provider secrets. */
function authCommandSpawnEnv(): NodeJS.ProcessEnv {
  const env = spawnPathEnv();
  let storedProviderNames: readonly string[] = [];
  try {
    storedProviderNames = listProviderKeys();
  } catch {
    // A missing/unreadable keystore must not prevent browser auth.
  }
  const secretNames = new Set([
    "AGENC_XAI_API_KEY",
    ...HIDDEN_KEY_NAMES,
    ...storedProviderNames,
    ...Object.keys(env).filter(
      (name) =>
        /(?:_API_KEY|_TOKEN|_SECRET|_PASSWORD)$/i.test(name) ||
        /^AWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN)$/i.test(name),
    ),
  ]);
  for (const name of secretNames) {
    delete env[name];
  }
  return withCoreWhisperEngine(env);
}

const GROK_OAUTH_PROGRESS_STAGES = new Set<GrokOauthProgress["stage"]>([
  "authorize",
  "callback_received",
  "exchanging_code",
  "device_fallback",
  "device_authorize",
]);

function grokOauthProgressFromJson(
  entry: Record<string, unknown>,
): GrokOauthProgress | null {
  if (
    typeof entry.stage !== "string" ||
    !GROK_OAUTH_PROGRESS_STAGES.has(
      entry.stage as GrokOauthProgress["stage"],
    )
  ) {
    return null;
  }
  const stage = entry.stage as GrokOauthProgress["stage"];
  const flow =
    entry.flow === "browser" || entry.flow === "device"
      ? entry.flow
      : undefined;
  const url =
    typeof entry.url === "string" && /^https?:\/\//i.test(entry.url)
      ? entry.url
      : undefined;
  return {
    stage,
    ...(flow !== undefined ? { flow } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(typeof entry.userCode === "string"
      ? { userCode: entry.userCode }
      : {}),
  };
}

/** CLI environment that cannot inherit stored or launch-time provider secrets. */
function managementSpawnEnv(): NodeJS.ProcessEnv {
  return withCoreWhisperEngine(scrubProviderSecrets(spawnPathEnv(), [
    "AGENC_XAI_API_KEY",
    ...HIDDEN_KEY_NAMES,
    ...listProviderKeys(),
  ]));
}

/** This computer as `resolveAgencCliCwd` looks at it; tests give one of their own. */
interface CliComputer {
  /** Undefined on Windows, where the temporary folder is the person's own. */
  readonly uid: number | undefined;
  readonly temp: string;
  readonly stat: (path: string) => { readonly uid: number; readonly mode: number };
}

/** Whether nobody but this person and the system can put files into a folder or into one above it. */
function isPersonsOwn(folder: string, computer: CliComputer): boolean {
  if (computer.uid === undefined) return true;
  try {
    for (let at = resolve(folder); ; at = dirname(at)) {
      const { uid, mode } = computer.stat(at);
      if ((uid !== computer.uid && uid !== 0) || (mode & 0o022) !== 0) return false;
      if (at === dirname(at)) return true;
    }
  } catch { return false; }
}

/** Stable workspace for every CLI inventory/mutation spawned by the GUI. */
export function resolveAgencCliCwd(
  env: NodeJS.ProcessEnv = process.env,
  computer: CliComputer = { uid: process.getuid?.(), temp: tmpdir(), stat: statSync },
): string {
  const configured = env.AGENC_WORKSPACE?.trim();
  if (configured && configured.length > 0) return resolve(configured);
  // Not the home directory: schema-v2 CLIs discover project config by
  // walking up from the cwd, and from $HOME that walk finds
  // ~/.agenc/config.toml — the USER config — as the project config too,
  // which the authority model rejects as a scope collision. The temp
  // dir has no .agenc above it. Where everyone can write that folder (/tmp
  // on Linux), the person's runtime folder instead, which only they can.
  for (const folder of [computer.temp, env.XDG_RUNTIME_DIR]) {
    if (folder && isPersonsOwn(folder, computer)) return folder;
  }
  const own = join(app.getPath("userData"), "command-line");
  try { mkdirSync(own, { recursive: true, mode: 0o700 }); } catch { return computer.temp; }
  return own;
}

export function resolveAgencCommand(env: NodeJS.ProcessEnv): string {
  const runtime = privateCoreRuntime();
  if (runtime !== undefined) return runtime.agencCommand;
  if (process.platform === "win32") return resolveWindowsExecutable(env.AGENC_BIN || "agenc", env);
  const candidates = [
    process.env.AGENC_BIN,
    ...(env.PATH ?? "")
      .split(delimiter)
      .filter(Boolean)
      .map((dir) => join(dir, "agenc")),
  ].filter((entry): entry is string => entry !== undefined && entry.length > 0);
  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      // keep looking
    }
  }
  return "agenc";
}

const KIMI_MODELS_UNSUPPORTED =
  "This AgenC Core does not support Kimi model discovery yet. Update AgenC Core and try again.";

/**
 * Parse Core's secret-free Kimi discovery contract. Core already filters the
 * remote account listing to its closed catalog; Desktop validates that exact
 * contract again so malformed, reordered, duplicate, or newly-unknown ids do
 * not cross into renderer state by accident. A valid empty list is meaningful:
 * the credential currently has no supported Kimi models and must stay empty.
 */
export function parseKimiModels(output: string): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim()) as unknown;
  } catch {
    throw new Error("AgenC Core returned an invalid Kimi models response.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("AgenC Core returned an invalid Kimi models response.");
  }
  const record = parsed as Record<string, unknown>;
  if (record.ok !== true) {
    throw new Error(
      record.ok === false && typeof record.error === "string"
        ? record.error
        : "AgenC Core could not list Kimi models.",
    );
  }
  if (
    !Array.isArray(record.models) ||
    !record.models.every((model) => typeof model === "string") ||
    Object.keys(record).some((key) => key !== "ok" && key !== "models")
  ) {
    throw new Error("AgenC Core returned an invalid Kimi models response.");
  }
  const models = record.models as string[];
  const canonical = parseKimiChatModelListing({
    data: models.map((id) => ({ id })),
  });
  if (
    canonical.length !== models.length ||
    canonical.some((model, index) => model !== models[index])
  ) {
    throw new Error("AgenC Core returned an invalid Kimi models response.");
  }
  return canonical;
}

/** Preserve useful Core diagnostics while ensuring a token cannot reach UI. */
export function safeKimiModelsError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  if (
    /(?:unknown|unrecognized) (?:command|subcommand).*kimi-models|kimi-models.*(?:unknown|unrecognized|not found)|unexpected argument ['"]kimi-models/i.test(
      detail,
    )
  ) {
    return KIMI_MODELS_UNSUPPORTED;
  }
  return detail
    .replace(/Bearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\bsk-[^\s,;'"\\]+/gi, "[redacted]")
    .trim();
}

/** Bridge fields the CLI and auth flows read and write. */
export interface CliBridgeFields {
  /** Browser auth children; the bridge SIGTERMs them on app shutdown. */
  readonly authChildren: Set<ReturnType<typeof spawn>>;
  grokLoginRun: Promise<string> | null;
  grokJsonAuthCommands: Promise<ReadonlySet<string>> | null;
  kimiModelsCommandCheck: Promise<void> | null;
  openaiLoginRun: Promise<string> | null;
  readonly openaiAuthStatusFlight: CredentialScopedSingleFlight<OpenAiAuthStatus>;
  readonly openaiModelsFlight: CredentialScopedSingleFlight<OpenAiModels>;
}

export function createCliBridgeFields(
  authChildren: Set<ReturnType<typeof spawn>>,
): CliBridgeFields {
  return {
    authChildren,
    grokLoginRun: null,
    grokJsonAuthCommands: null,
    kimiModelsCommandCheck: null,
    openaiLoginRun: null,
    openaiAuthStatusFlight: new CredentialScopedSingleFlight<OpenAiAuthStatus>(),
    openaiModelsFlight: new CredentialScopedSingleFlight<OpenAiModels>(),
  };
}

export function trackAuthChild(
  bridge: CliBridgeFields,
  child: ReturnType<typeof spawn>,
): void {
  bridge.authChildren.add(child);
  const forget = (): void => {
    bridge.authChildren.delete(child);
  };
  child.once("exit", forget);
  child.once("close", forget);
  child.once("error", forget);
}

/** Run an `agenc <args>` command and return its stdout. */
export async function runAgencCli(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly stdin?: string;
    readonly timeoutMs?: number;
    readonly includeProviderKeys?: boolean;
    readonly fileBackedOutput?: boolean;
    readonly structuredJsonError?: boolean;
    readonly signal?: AbortSignal;
    /** The command starts the daemon (`daemon restart`); see runCommand. */
    readonly startsDaemon?: boolean;
  } = {},
): Promise<string> {
  const spawnEnv = options.includeProviderKeys === true
    ? agencSpawnEnv()
    : managementSpawnEnv();
  return runCommand(
    resolveAgencCommand(spawnEnv),
    args,
    spawnEnv,
    options.stdin,
    options.cwd !== undefined || options.timeoutMs !== undefined ||
      options.fileBackedOutput === true ||
      options.structuredJsonError === true || options.signal !== undefined ||
      options.startsDaemon === true
      ? {
          ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
          ...(options.timeoutMs !== undefined
            ? { timeoutMs: options.timeoutMs }
            : {}),
          ...(options.fileBackedOutput === true
            ? { fileBackedOutput: true }
            : {}),
          ...(options.structuredJsonError === true
            ? { structuredJsonError: true }
            : {}),
          ...(options.signal !== undefined ? { signal: options.signal } : {}),
          ...(options.startsDaemon === true ? { startsDaemon: true } : {}),
        }
      : undefined,
  );
}

export async function runCommand(
  command: string,
  args: readonly string[],
  spawnEnv: NodeJS.ProcessEnv,
  stdin?: string,
  options?: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly structuredJsonError?: boolean;
    readonly fileBackedOutput?: boolean;
    readonly signal?: AbortSignal;
    /**
     * The command starts a daemon that outlives it, so it starts holding
     * none of the app's descriptors (inheritedDescriptors.ts).
     */
    readonly startsDaemon?: boolean;
  },
): Promise<string> {
  options?.signal?.throwIfAborted();
  const launch = commandLaunch(command, args, spawnEnv);
  const start = options?.startsDaemon === true
    ? startWithoutInheritedDescriptors(launch.command, launch.args, launch.env)
    : launch;
  if (options?.fileBackedOutput === true) {
    const maxOutputBytes = 4 * 1024 * 1024;
    const result = await runFileBackedCommand({
      command: start.command,
      args: start.args,
      cwd: options?.cwd ?? resolveAgencCliCwd(spawnEnv),
      env: launch.env,
      ...(stdin !== undefined ? { stdin } : {}),
      timeoutMs: options.timeoutMs ?? 30_000,
      maxOutputBytes,
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
    });
    options.signal?.throwIfAborted();
    const commandLabel = `${command.split("/").pop()} ${args[0] ?? ""}`.trim();
    if (result.timedOut) throw new Error(`${commandLabel} timed out`);
    if (result.outputExceeded) {
      throw new Error(`${commandLabel} exceeded the 4 MiB output limit`);
    }
    if (result.code === 0) {
      return result.stdout.length > 0 ? result.stdout : result.stderr;
    }
    throw new Error(
      (options.structuredJsonError === true
        ? jsonCliError(result.stdout)
        : null) ||
        result.stderr.trim() ||
        `${commandLabel} exited ${result.code ?? "null"}`,
    );
  }
  return new Promise<string>((resolve, reject) => {
    const maxOutputBytes = 4 * 1024 * 1024;
    const child = spawn(start.command, start.args, {
      windowsHide: true,
      cwd: options?.cwd ?? resolveAgencCliCwd(spawnEnv),
      env: launch.env,
      stdio: [stdin !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });
    if (stdin !== undefined && child.stdin !== null) {
      child.stdin.write(stdin);
      child.stdin.end();
    }
    const stdoutDecoder = new StringDecoder("utf8");
    const stderrDecoder = new StringDecoder("utf8");
    let stdout = "";
    let stderr = "";
    let outputBytes = 0;
    let settled = false;
    let timedOut = false;
    let outputExceeded = false;
    let forceKillTimer: NodeJS.Timeout | undefined;
    let stopRequested = false;
    const requestStop = (): void => {
      if (stopRequested || child.exitCode !== null || child.signalCode !== null) return;
      stopRequested = true;
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => child.kill("SIGKILL"), 2_000);
      forceKillTimer.unref?.();
    };
    const cancel = (): void => requestStop();
    options?.signal?.addEventListener("abort", cancel, { once: true });
    if (options?.signal?.aborted) cancel();
    const append = (
      chunk: Buffer,
      decoder: StringDecoder,
      stream: "stdout" | "stderr",
    ): void => {
      outputBytes += chunk.byteLength;
      if (outputBytes > maxOutputBytes) {
        outputExceeded = true;
        requestStop();
        return;
      }
      if (stream === "stdout") stdout += decoder.write(chunk);
      else stderr += decoder.write(chunk);
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      append(chunk, stdoutDecoder, "stdout");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      append(chunk, stderrDecoder, "stderr");
    });
    const timer = setTimeout(() => {
      timedOut = true;
      requestStop();
    }, options?.timeoutMs ?? 30_000);
    timer.unref?.();
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", cancel);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      reject(error);
    });
    child.once("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options?.signal?.removeEventListener("abort", cancel);
      if (forceKillTimer !== undefined) clearTimeout(forceKillTimer);
      stdout += stdoutDecoder.end();
      stderr += stderrDecoder.end();
      const commandLabel = `${command.split("/").pop()} ${args[0] ?? ""}`.trim();
      if (options?.signal?.aborted) {
        reject(new Error("Command cancelled"));
        return;
      }
      if (timedOut) {
        reject(new Error(`${commandLabel} timed out`));
        return;
      }
      if (outputExceeded) {
        reject(new Error(`${commandLabel} exceeded the 4 MiB output limit`));
        return;
      }
      if (code === 0) resolve(stdout.length > 0 ? stdout : stderr);
      else
        reject(
          new Error(
            // A JSON-mode CLI reports its real reason in the payload on
            // stdout and leaves stderr empty; without this the caller only
            // ever sees "exited 1".
            (options?.structuredJsonError === true
              ? jsonCliError(stdout)
              : null) ||
              stderr.trim() ||
              `${commandLabel} exited ${code ?? "null"}`,
          ),
        );
    });
  });
}

/**
 * xAI OAuth ("Sign in with X / Grok") through Core's headless JSON
 * command. Core owns the browser/device flow and credential storage;
 * Desktop only waits for its final verdict and surfaces its exact error.
 */
export async function grokOauthLogin(
  bridge: CliBridgeFields,
  onProgress?: (progress: GrokOauthProgress) => void,
): Promise<string> {
  if (bridge.grokLoginRun !== null) return bridge.grokLoginRun;
  bridge.grokLoginRun = (async () => {
    await requireGrokJsonAuthCommand(bridge, "grok-login");
    try {
      return await runJsonAuthCommand(
        bridge,
        ["grok-login", "--json"],
        6 * 60 * 1000,
        (entry) => {
          const progress = grokOauthProgressFromJson(entry);
          if (progress !== null) onProgress?.(progress);
        },
      );
    } catch (error) {
      // Check Core's commands again next time; Core may have changed.
      bridge.grokJsonAuthCommands = null;
      throw error;
    }
  })().finally(() => {
    bridge.grokLoginRun = null;
  });
  return bridge.grokLoginRun;
}

/**
 * True when Core's help lists `command` as a command: as the first word after
 * `agenc` on a line (`agenc grok-logout [--json]`, or inside a group such as
 * `agenc <grok-login|grok-logout>`), or in the names column of a row under
 * `Commands:` (`  grok-login | grok-logout    Manage ...`, the column ends at
 * two spaces). Descriptions, notes and `agenc help grok-logout` do not count.
 * Reads each line once, so long output stays linear.
 */
export function helpListsCommand(help: string, command: string): boolean {
  let inCommands = false;
  for (const raw of help.split("\n")) {
    const line = raw.trimEnd();
    if (/^\S[^:]*:$/.test(line)) {
      inCommands = line.toLowerCase() === "commands:";
      continue;
    }
    const usage = /^\s*(?:usage:\s*)?agenc\s+(\S+)/i.exec(line);
    if (usage !== null) {
      const head = usage[1];
      const names = head.startsWith("<") && head.endsWith(">") ? head.slice(1, -1).split("|") : [head];
      if (names.includes(command)) return true;
      continue;
    }
    if (!inCommands) continue;
    const column = /^\s+([^\s|]+(?: ?\| ?[^\s|]+)*)(?: {2,}|\t|$)/.exec(line);
    if (column !== null && column[1].split(/ ?\| ?/).includes(command)) return true;
  }
  return false;
}

export async function requireGrokJsonAuthCommand(
  bridge: CliBridgeFields,
  command: "grok-login" | "grok-logout",
): Promise<void> {
  if (bridge.grokJsonAuthCommands === null) {
    bridge.grokJsonAuthCommands = (async () => {
      try {
        const spawnEnv = authCommandSpawnEnv();
        const output = await runCommand(
          resolveAgencCommand(spawnEnv),
          ["--help"],
          spawnEnv,
          undefined,
          { timeoutMs: 10_000 },
        );
        return new Set(
          (["grok-login", "grok-logout"] as const).filter((candidate) =>
            helpListsCommand(output, candidate),
          ),
        );
      } catch (error) {
        bridge.grokJsonAuthCommands = null;
        throw error;
      }
    })();
  }
  const commands = await bridge.grokJsonAuthCommands;
  if (!commands.has(command)) {
    bridge.grokJsonAuthCommands = null;
    throw new Error(
      "This AgenC Core does not support Grok OAuth from Desktop yet. Update AgenC Core and try again.",
    );
  }
}

/**
 * True when grok resolves a credential with the env API keys stripped —
 * which means the stored xAI OAuth bearer (or a config key) is present.
 * This is the reliable signed-in signal; env keys would mask it in the
 * normal providers listing.
 */
export async function grokOauthStatus(): Promise<boolean> {
  try {
    const spawnEnv = agencSpawnEnv();
    delete spawnEnv.XAI_API_KEY;
    delete spawnEnv.GROK_API_KEY;
    delete spawnEnv.AGENC_XAI_API_KEY;
    // This legacy method asks only whether OAuth exists, not which mode the
    // next agent will use. The auth-selection service reports actual intent.
    delete spawnEnv.GROK_AUTH_MODE;
    const output = await runCommand(
      resolveAgencCommand(spawnEnv),
      ["providers", "--json"],
      spawnEnv,
    );
    const parsed = JSON.parse(output) as {
      entries?: { provider?: string; usable?: boolean }[];
    };
    return (
      parsed.entries?.some(
        (entry) => entry.provider === "grok" && entry.usable === true,
      ) ?? false
    );
  } catch {
    return false;
  }
}

/** Sign out of the xAI account (clears stored Grok OAuth tokens). */
export async function grokOauthLogout(bridge: CliBridgeFields): Promise<void> {
  await requireGrokJsonAuthCommand(bridge, "grok-logout");
  try {
    await runJsonAuthCommand(bridge, ["grok-logout", "--json"], 60 * 1000);
  } catch (error) {
    // Check Core's commands again next time; Core may have changed.
    bridge.grokJsonAuthCommands = null;
    throw error;
  }
}

/**
 * Guard old Core builds before invoking a command they could otherwise
 * interpret as an agent prompt. The capability check is keyless and retries
 * after failure so updating Core does not leave a stale negative cache.
 */
export async function requireKimiModelsCommand(
  bridge: CliBridgeFields,
): Promise<void> {
  if (bridge.kimiModelsCommandCheck === null) {
    bridge.kimiModelsCommandCheck = (async () => {
      const output = await runAgencCli(["--help"], {
        timeoutMs: 10_000,
        fileBackedOutput: true,
      });
      if (!helpListsCommand(output, "kimi-models")) {
        throw new Error(KIMI_MODELS_UNSUPPORTED);
      }
    })().catch((error) => {
      bridge.kimiModelsCommandCheck = null;
      throw error;
    });
  }
  await bridge.kimiModelsCommandCheck;
}

/**
 * List the Kimi models authorized for the stored Moonshot credential using
 * Core's bundled Node transport. The key is inherited only by the trusted
 * Core child and is never placed in argv or returned to Desktop.
 */
export async function kimiModels(
  bridge: CliBridgeFields,
): Promise<readonly string[]> {
  try {
    await requireKimiModelsCommand(bridge);
    const output = await runAgencCli(["kimi-models", "--json"], {
      includeProviderKeys: true,
      fileBackedOutput: true,
      structuredJsonError: true,
      timeoutMs: 45_000,
    });
    return parseKimiModels(output);
  } catch (error) {
    throw new Error(safeKimiModelsError(error));
  }
}

/**
 * OpenAI OAuth ("Sign in with ChatGPT") via the runtime's headless
 * `openai-login --json`. This used to drive the TUI slash command in a
 * hidden PTY and scrape the screen for a verdict, which silently ate the
 * real rejection (OpenAI refuses to mint an API key for a ChatGPT
 * account with no platform organization) and left the UI waiting out a
 * six-minute timeout. The CLI prints one JSON line per stage and a final
 * verdict, so the reason reaches the user verbatim.
 */
export async function openaiOauthLogin(
  bridge: CliBridgeFields,
): Promise<string> {
  // Core's ChatGPT sign-in is off in AgenC Desktop for now (providerAuth.ts):
  // never start `openai-login`, whatever asks for it.
  if (OPENAI_CHATGPT_SIGN_IN_OFF) throw new Error(OPENAI_API_KEY_ONLY);
  if (bridge.openaiLoginRun !== null) return bridge.openaiLoginRun;
  bridge.openaiLoginRun = runJsonAuthCommand(
    bridge,
    ["openai-login", "--json"],
    6 * 60 * 1000,
  )
    .then((account) => {
      invalidateOpenAiCredentialFlights(bridge);
      return account;
    })
    .finally(() => {
      bridge.openaiLoginRun = null;
    });
  return bridge.openaiLoginRun;
}

export function invalidateOpenAiCredentialFlights(
  bridge: CliBridgeFields,
): void {
  bridge.openaiAuthStatusFlight.invalidate();
  bridge.openaiModelsFlight.invalidate();
}

/** Core is the sole owner of OpenAI credential storage and auth mode. */
export async function openaiAuthStatus(
  bridge: CliBridgeFields,
): Promise<OpenAiAuthStatus> {
  return bridge.openaiAuthStatusFlight.run(async () => {
    const spawnEnv = openAiCoreSpawnEnv();
    try {
      const output = await runCommand(
        resolveAgencCommand(spawnEnv),
        ["openai-auth-status", "--json"],
        spawnEnv,
      );
      return parseOpenAiAuthStatus(output);
    } catch (error) {
      throw new Error(safeOpenAiError(error));
    }
  });
}

/** True when an OpenAI sign-in is stored, preserving the preload API. */
export async function openaiOauthStatus(
  bridge: CliBridgeFields,
): Promise<boolean> {
  try {
    return (await openaiAuthStatus(bridge)).signedIn;
  } catch {
    return false;
  }
}

/**
 * List the models authorized by Core's stored OpenAI credential. Tokens and
 * account IDs never cross this process boundary.
 */
export async function openaiModels(
  bridge: CliBridgeFields,
): Promise<OpenAiModels> {
  return bridge.openaiModelsFlight.run(async () => {
    const spawnEnv = openAiCoreSpawnEnv();
    try {
      const output = await runCommand(
        resolveAgencCommand(spawnEnv),
        ["openai-models", "--json"],
        spawnEnv,
        undefined,
        { timeoutMs: 45_000, structuredJsonError: true },
      );
      return parseOpenAiModels(output);
    } catch (error) {
      throw new Error(safeOpenAiError(error));
    }
  });
}

/** Sign out of the ChatGPT account (clears the stored key). */
export async function openaiOauthLogout(
  bridge: CliBridgeFields,
): Promise<void> {
  await runJsonAuthCommand(bridge, ["openai-logout", "--json"], 60 * 1000);
  invalidateOpenAiCredentialFlights(bridge);
}

/**
 * Run an `agenc … --json` auth command that streams JSON lines and ends
 * with a verdict object. Resolves with the account label, or rejects
 * carrying the runtime's own error text — which a bare non-zero exit
 * would have thrown away.
 */
export async function runJsonAuthCommand(
  bridge: CliBridgeFields,
  args: readonly string[],
  timeoutMs: number,
  onJsonLine?: (entry: Record<string, unknown>) => void,
): Promise<string> {
  const spawnEnv = authCommandSpawnEnv();
  const agencBin = resolveAgencCommand(spawnEnv);
  const launch = commandLaunch(agencBin, args, spawnEnv);
  return new Promise<string>((resolve, reject) => {
    const child = spawn(launch.command, launch.args, {
      windowsHide: true,
      cwd: resolveAgencCliCwd(spawnEnv),
      env: launch.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    trackAuthChild(bridge, child);
    let stdout = "";
    let pendingJsonLine = "";
    let stderr = "";
    let settled = false;
    const finish = (error: Error | null, account?: string): void => {
      if (settled) return;
      settled = true;
      if (error !== null) reject(error);
      else resolve(account ?? "");
    };
    const consumeJsonLines = (chunk: string, flush = false): void => {
      pendingJsonLine += chunk;
      const lines = pendingJsonLine.split("\n");
      pendingJsonLine = flush ? "" : (lines.pop() ?? "");
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith("{")) continue;
        try {
          const parsed: unknown = JSON.parse(line);
          if (
            typeof parsed === "object" &&
            parsed !== null &&
            !Array.isArray(parsed)
          ) {
            try {
              onJsonLine?.(parsed as Record<string, unknown>);
            } catch {
              // Renderer progress is advisory and cannot fail authentication.
            }
          }
        } catch {
          // Ignore non-contract output; the final verdict remains strict.
        }
      }
    };
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      consumeJsonLines(text);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => finish(error));
    // Core writes the terminal JSON verdict immediately before exiting;
    // wait for `close` so its stdout pipe is fully drained before parsing.
    child.once("close", () => {
      consumeJsonLines("", true);
      const verdict = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.startsWith("{"))
        .map((line) => {
          try {
            return JSON.parse(line) as Record<string, unknown>;
          } catch {
            return null;
          }
        })
        .filter((entry): entry is Record<string, unknown> => entry !== null)
        .reverse()
        .find((entry) => "ok" in entry);
      if (verdict === undefined) {
        finish(
          new Error(
            stderr.trim() || "The sign-in ended without reporting a result",
          ),
        );
        return;
      }
      if (verdict.ok === true) {
        finish(
          null,
          typeof verdict.account === "string" ? verdict.account : "",
        );
        return;
      }
      finish(
        new Error(
          typeof verdict.error === "string"
            ? verdict.error
            : "The sign-in failed",
        ),
      );
    });
    setTimeout(() => {
      if (settled) return;
      child.kill("SIGTERM");
      finish(new Error("Timed out waiting for the browser sign-in"));
    }, timeoutMs).unref?.();
  });
}

/** GitHub CLI status: installed, and the signed-in account if any. */
export async function githubStatus(): Promise<{
  readonly installed: boolean;
  readonly account?: string;
  readonly detail?: string;
}> {
  try {
    const output = await runCommand(
      "gh",
      ["auth", "status", "--hostname", "github.com", "--active", "--json", "hosts"],
      managementSpawnEnv(),
    );
    return parseGitHubAuthStatus(output);
  } catch (error) {
    if (isMissingGitHubCli(error)) {
      return { installed: false, detail: "GitHub CLI (gh) is not installed" };
    }
    if (isGitHubSignedOut(error)) return { installed: true, detail: "Not signed in to GitHub" };
    throw new Error(safeGitHubStatusError(error));
  }
}

/** Sign in to GitHub with a personal access token via `gh auth login`. */
export async function githubLogin(token: string): Promise<void> {
  if (token.trim().length === 0) throw new Error("The token is empty");
  const spawnEnv = managementSpawnEnv();
  await runCommand(
    "gh",
    ["auth", "login", "--hostname", "github.com", "--with-token"],
    spawnEnv,
    `${token.trim()}\n`,
  );
}

/**
 * `agenc config get` answers a missing key with `not set: <key>` on stdout
 * and exit 0. That line is the absence of a value, not a value: passed on
 * as text it became the Ollama server URL in Settings and a stored
 * "reasoning effort".
 */
export function parseConfigGetOutput(output: string): string {
  const value = output.trim();
  return value.startsWith("not set:") ? "" : value;
}

export async function configGet(key: string): Promise<string> {
  return parseConfigGetOutput(await runAgencCli(["config", "get", key]));
}

/** Explicit, keyless validation. Never interpret a command as an agent prompt. */
export async function configValidate(): Promise<{ readonly valid: boolean; readonly errors: readonly string[] }> {
  try {
    const configPath = join(resolveAgencHome(process.env), "config.toml");
    if (!(await stat(configPath)).isFile()) {
      return { valid: false, errors: ["config.toml is not a file"] };
    }
    const options = { timeoutMs: 15_000, fileBackedOutput: true } as const;
    const help = await runAgencCli(["--help"], options);
    if (!supportsConfigValidation(help)) {
      return { valid: false, errors: ["This Core version does not support configuration validation"] };
    }
    const output = await runAgencCli(["config", "validate"], options);
    if (!parseConfigValidationOutput(output)) {
      return { valid: false, errors: ["Core did not confirm configuration validation"] };
    }
    return { valid: true, errors: [] };
  } catch (error) {
    return { valid: false, errors: [safeConfigError(error)] };
  }
}

export async function configSet(key: string, value: string): Promise<void> {
  await runAgencCli(["config", "set", key, value]);
}

/** Remove a config key so the daemon default applies (for example `service_tier`). */
export async function configUnset(key: string): Promise<void> {
  await runAgencCli(["config", "unset", key]);
}

/**
 * The daemon default is a pair, so it moves as a pair.
 *
 * `model_provider` used to be written on its own whenever the profile had
 * no explicit model of its own — which is the common case, since an empty
 * default means "whatever this provider serves". That left the previous
 * provider's model sitting under the new provider: an OpenAI model named
 * beneath `model_provider = "grok"`, which fails every turn until somebody
 * opens config.toml and sees why.
 *
 * An empty model resolves to the provider's own default here rather than
 * leaving the stale one in place, and if nothing can be resolved the
 * provider is not written either — a config left alone is recoverable, a
 * mismatched one is not.
 */
export async function setDefaultModel(
  provider: string,
  model: string,
): Promise<void> {
  const wantedProvider = provider.trim();
  if (wantedProvider.length === 0) return;
  let wantedModel = model.trim();
  if (wantedModel.length === 0) {
    wantedModel = await configGet(
      `providers.${wantedProvider}.default_model`,
    ).catch(() => "");
    wantedModel = wantedModel.trim();
  }
  if (wantedModel.length === 0) return;
  // Model first: a tear between the two writes then leaves the old
  // provider with a model it may not serve, which the next launch
  // corrects, rather than a new provider that never had one.
  await runAgencCli(["config", "set", "model", wantedModel]);
  await runAgencCli([
    "config",
    "set",
    "model_provider",
    wantedProvider,
  ]);
}

export async function mcpAdd(
  name: string,
  target: string,
  transport: "http" | "sse" | "stdio",
): Promise<void> {
  await runAgencCli(["mcp", "add", "-t", transport, name, target]);
}

export async function mcpRemove(name: string): Promise<void> {
  await runAgencCli(["mcp", "remove", name]);
}

/**
 * Core 0.17.0 on Windows decrypts its DPAPI credential record through one
 * PowerShell launch per provider (about a second each), so `providers --json`
 * takes 30 to 50 s there until a runtime with the per-process read cache
 * ships. The default 30 s budget left first-run hydration timing out.
 */
const PROVIDER_STATUS_TIMEOUT_MS = process.platform === "win32" ? 120_000 : 30_000;

/** Live provider table via `agenc providers --json` (readonly). */
export async function providerStatus(): Promise<readonly ProviderStatusEntry[]> {
  const output = await runAgencCli(["providers", "--json"], {
    includeProviderKeys: true,
    timeoutMs: PROVIDER_STATUS_TIMEOUT_MS,
    // The provider catalog is larger than one macOS pipe buffer. Core's
    // JSON CLI can exit immediately after writing it, so pipe capture may
    // observe only the first 8 KiB and leave first-run hydration stuck.
    fileBackedOutput: true,
  });
  const parsed: unknown = JSON.parse(output);
  const entries = (parsed as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return [];
  return entries.filter(
    (entry): entry is ProviderStatusEntry =>
      typeof entry === "object" &&
      entry !== null &&
      typeof (entry as { provider?: unknown }).provider === "string" &&
      !isRetiredProvider((entry as { provider: string }).provider),
  );
}
