import type { PrivateCoreLaunchContract } from "../privateCoreRuntime.js";
import { spawnSync } from "node:child_process";
import { accessSync, constants, mkdirSync, lstatSync, realpathSync, statfsSync, statSync } from "node:fs";
import { createServer, connect } from "node:net";
import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { hostName, secret } from "./access.js";
import { configured, providerEnvOverrides, HIDDEN_KEY_NAMES, PROVIDER_ENV_GROUPS } from "../providerEnvOverrides.js";
import { modelsForProvider } from "../../renderer/src/modelCatalog.js";
import { NO_MODEL, type Model } from "../../shared/web.js";

export const help = `AgenC Desktop without a window
agenc-desktop --no-window [options]
  --folder PATH      Work in this folder (default: current folder)
  --port N           Listen on this local port (default: a free port)
  --allow-host NAME  Allow this exact HTTPS preview name (repeatable)
  --terminal         Chat in this terminal
  --ask TEXT         Answer one question and exit
  --list-agents      Find CLI programs without starting them
  --agent NAME       codex, claude-code, grok or host (a bot on standard input/output)
  --model ID         Request a specific CLI model
  --effort LEVEL     Request an effort supported by that model
  --check            Check what this computer allows
  --version          Print the version
  --help             Show these options

Press Enter or send SIGUSR2 for a fresh address.`;

export const botNames = ["codex", "claude-code", "grok", "host"] as const;
export type BotName = typeof botNames[number];
function isBot(value: string): value is BotName {
  return (botNames as readonly string[]).includes(value);
}

export function options(args: string[]) {
  const { values: v } = parseArgs({ args, options: {
    folder: { type: "string" }, port: { type: "string" },
    "allow-host": { type: "string", multiple: true },
    "list-agents": { type: "boolean" },
    agent: { type: "string" }, model: { type: "string" }, effort: { type: "string" },
    terminal: { type: "boolean" }, ask: { type: "string" },
    check: { type: "boolean" }, help: { type: "boolean" }, version: { type: "boolean" },
  } });
  const single = (name: string) => args.filter(arg => arg === name || arg.startsWith(name + "=")).length <= 1;
  if (!["--agent", "--model", "--effort"].every(single) ||
      (v.agent !== undefined && !isBot(v.agent)) ||
      (v.agent === "host" && (v.terminal || v.ask !== undefined || v.model !== undefined)) ||
      (v.model !== undefined && (!v.agent || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(v.model))) ||
      (v.effort !== undefined && (!v.model || !/^(minimal|low|medium|high|xhigh|max)$/.test(v.effort)))) {
    throw new Error("Invalid agent options");
  }
  const hosts = (v["allow-host"] ?? []).map(name => name.toLowerCase());
  if (hosts.some(name => !hostName(name)) || v.folder === "" ||
      (v.port !== undefined && (!/^\d{1,5}$/.test(v.port) || Number(v.port) > 65535)) ||
      (v.ask !== undefined && (!v.ask.trim() || v.terminal))) throw new Error("Invalid options");
  return { ...v, agent: v.agent as BotName | undefined, hosts, port: Number(v.port ?? 0), folder: resolve(v.folder ?? ".") };
}
export type Options = ReturnType<typeof options>;

export function terminalArgs(opts: Options, portAvailable: boolean): string[] | null {
  if (opts.ask !== undefined) return opts.ask.startsWith("-") ? ["-p", "--", opts.ask] : ["-p", opts.ask];
  return opts.terminal || !portAvailable ? [] : null;
}

// Only our own diagnostics may be printed. System errors often include file paths.
class StateError extends Error {}
const noSpace = "There is no free space in the state folder. Free up space and try again.";
const newState = "Set XDG_STATE_HOME to a private, writable folder to start with new state.";
export const noPipes = "This computer blocks Core pipes. Use a host that allows local pipes between processes.";

export function stateProblem(error: unknown): string {
  if (error instanceof StateError) return error.message;
  const { code, errcode } = (error ?? {}) as { code?: string; errcode?: number };
  // SQLite's low byte is the primary result code, even for extended errors.
  const sqlite = code === "ERR_SQLITE_ERROR" ? (errcode ?? 0) & 0xff : 0;
  if (sqlite === 5 || sqlite === 6) return "Another session is open. Close it before starting AgenC again.";
  if (sqlite === 13 || code === "ENOSPC" || code === "EDQUOT") return noSpace;
  if (sqlite === 11 || sqlite === 26) return "AgenC cannot read the saved state. Back it up. " + newState;
  if (sqlite === 8 || sqlite === 14 || code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return "AgenC cannot write to the state folder. Check write permissions. " + newState;
  }
  return "AgenC cannot open the state folder. " + newState;
}

function writableParent(dir: string): StateError {
  let target = "'" + dir.replaceAll("'", "'\\''") + "'";
  if (/[\x00-\x1f\x7f]/.test(dir) || providerSecrets(process.env).some(key => dir.includes(key))) {
    // Never print a redacted path as an executable command.
    if (dir === process.env.HOME) target = '"$HOME"';
    else if (dir === process.env.XDG_STATE_HOME) target = '"$XDG_STATE_HOME"';
    else return new StateError("Others can write to a parent of the state folder. Choose a private location.");
  }
  return new StateError("Others can write to this folder. Ask its owner to run chmod go-w -- " + target);
}

export function webState(env: NodeJS.ProcessEnv): string {
  const base = env.XDG_STATE_HOME || env.HOME;
  if (!base || !isAbsolute(base)) {
    throw new StateError("Set " + (env.XDG_STATE_HOME ? "XDG_STATE_HOME" : "HOME") + " to an absolute path.");
  }
  return join(base, env.XDG_STATE_HOME ? "agenc-desktop-web" : ".agenc-desktop-web");
}

// Node's built-in SQLite takes a kernel file lock for the transaction. A
// crash releases it, without a stale PID test or an unlink/reacquire race.
export function lockState(path: string) {
  // Validate from the root down, before following any parent into a
  // directory that another user could replace. Match Core's sticky exception.
  const parents: string[] = [];
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    parents.push(dir);
    if (dir === dirname(dir)) break;
  }
  for (const dir of parents.reverse()) {
    const stat = lstatSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new StateError("Use a state folder without links in its path.");
    if (stat.uid !== 0n && stat.uid !== BigInt(process.getuid!())) {
      throw new StateError("Only you or root may own the folders above the state folder.");
    }
    if ((stat.mode & 0o022n) && !(stat.mode & 0o1000n)) throw writableParent(dir);
  }
  for (const dir of [path, join(path, "core")]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700 ||
        realpathSync(dir) !== dir) throw new StateError("The state folder and its Core folder must belong to you and have mode 0700.");
  }
  const { blocks, bavail } = statfsSync(path);
  if (blocks > 0 && bavail === 0) throw new StateError(noSpace);
  const file = join(path, "web.lock");
  for (const base of [file, join(path, "chats.db")]) {
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const stat = lstatSync(base + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.())) throw new StateError("State files must belong to you and have no links.");
    }
  }
  const db = new DatabaseSync(file);
  try {
    db.exec("BEGIN EXCLUSIVE");
    // A lock alone needs no writable pages. Probe an existing index under
    // the same lock so --check catches read-only and malformed databases.
    const index = join(path, "chats.db");
    if (lstatSync(index, { throwIfNoEntry: false })) {
      accessSync(index, constants.W_OK);
      const chats = new DatabaseSync(index);
      try { chats.exec("BEGIN IMMEDIATE; PRAGMA schema_version; ROLLBACK"); }
      finally { chats.close(); }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function providerSecrets(env: NodeJS.ProcessEnv): string[] {
  // Local providers accept placeholders such as "ollama" as configured keys.
  return [...HIDDEN_KEY_NAMES].map(name => env[name]?.trim() ?? "").filter(value => value.length >= 16);
}

export function models(env: NodeJS.ProcessEnv): Model[] {
  const environment = providerEnvOverrides(env);
  return PROVIDER_ENV_GROUPS.flatMap(group => {
    if (!group.keys.some(key => !group.sharedKeys?.includes(key) && configured(environment[key]))) return [];
    const provider = group.provider;
    const choices = modelsForProvider(provider);
    return choices.length ? choices.map(({ model }) => ({ provider, model })) : [{ provider, model: "default" }];
  });
}

export function canUsePipes(libraries?: string): boolean {
  // Unlike a port probe this exercises socketpair, including both directions.
  const child = spawnSync(process.execPath, ["-e", "process.stdin.pipe(process.stdout)"],
    { input: "ok", timeout: 5000, env: libraries ? { LD_LIBRARY_PATH: libraries } : {} });
  return child.status === 0 && child.stdout?.toString() === "ok";
}

// Linux supports abstract sockets. macOS needs a real socket path in a
// private directory. The server unlinks its own socket when it closes.
async function localSocketAvailable(): Promise<boolean> {
  if (process.platform !== "darwin") return (await probe("\0agenc-check-" + secret())) === true;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), "ac-"));
    return (await probe(join(dir, "s"))) === true;
  } catch {
    return false;
  } finally {
    if (dir) await rmdir(dir).catch(() => {});
  }
}

async function probe(address: number | string): Promise<boolean | "busy"> {
  const server = createServer(socket => socket.end());
  try {
    return await new Promise<boolean | "busy">(resolve => {
      server.once("error", (error: NodeJS.ErrnoException) =>
        resolve(typeof address === "number" && error.code === "EADDRINUSE" ? "busy" : false));
      const ready = () => {
        const bound = server.address();
        if (!bound) return resolve(false);
        const client = typeof bound === "string" ? connect(bound) : connect(bound.port, "127.0.0.1");
        client.once("error", () => resolve(false));
        client.once("connect", () => { client.destroy(); resolve(true); });
        client.setTimeout(1500, () => { client.destroy(); resolve(false); });
      };
      if (typeof address === "string") server.listen(address, ready);
      else server.listen(address, "127.0.0.1", ready);
    });
  } finally { server.close(); }
}

async function httpsAvailable() {
  try {
    const response = await fetch("https://agenc.ag/", { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(3500) });
    await response.body?.cancel();
    return true;
  } catch { return false; }
}

export const noProject = "Choose an accessible project directory with --folder /path/to/project.";

export function projectFolder(path: string) {
  try {
    if (!statSync(path).isDirectory()) return;
    accessSync(path, constants.X_OK);
    return realpathSync(path);
  } catch { return; }
}

export function folderProblem(folder: string): string | undefined {
  const home = process.env.HOME;
  if (home && folder === projectFolder(home)) {
    return "Choose a project folder with --folder /path/to/project before starting chat.";
  }
}

type Isolation = "bubblewrap" | "landlock" | "unavailable" | "broker" | "launcher" | "placement";

// Diagnostic only. Core checks the actual policy at startup and on each launch.
export function commandIsolation(cli: string, project: string): Isolation {
  // Core needs its launcher even when it admits chat without isolation.
  // A relative override is resolved after the daemon enters its home.
  const override = process.env.AGENC_LINUX_SANDBOX_EXE;
  function inProject(file: string) {
    const path = relative(project, file);
    return path !== ".." && !path.startsWith("../");
  }
  try {
    const launcher = realpathSync(override?.trim()
      ? resolve(webState(process.env), "core", override) : join(dirname(cli), "agenc-linux-sandbox"));
    if (!statSync(launcher).isFile()) return "launcher";
    accessSync(launcher, constants.X_OK);
    if (inProject(launcher)) return "placement";
  } catch { return "launcher"; }
  const probe = (file: string, args: string[]) => spawnSync(file, args, {
    env: { PATH: "/usr/bin:/bin", LANG: "C" }, encoding: "utf8", timeout: 3000, killSignal: "SIGKILL",
  });
  const dist = resolve(dirname(cli), "../dist");
  const broker = probe(join(dist, "agenc-process-broker"), ["--describe-protocol"]);
  if (broker.status !== 0 || broker.stdout.trim() !== "AGB2 owner-pid seccomp-snapshot-sealed-v1") return "broker";
  // Match Core's first system launcher, including the namespace test. A
  // second binary later in PATH cannot make the selected one usable.
  const trusted = ["/usr/bin", "/bin", "/usr/local/bin", "/usr/sbin", "/sbin"];
  search: for (const dir of process.env.PATH?.split(":") ?? []) {
    if (!dir) continue;
    for (const name of ["bwrap", "bubblewrap"]) {
      let file;
      try {
        file = realpathSync(join(dir, name));
        if (!trusted.includes(dirname(file)) || inProject(file) || !statSync(file).isFile()) continue;
        accessSync(file, constants.X_OK);
      } catch { continue; }
      const help = probe(file, ["--help"]);
      if (help.status === 0 && (help.stdout + help.stderr).includes("--ro-bind-fd") &&
          probe(file, ["--die-with-parent", "--unshare-user", "--unshare-pid", "--unshare-net",
            "--ro-bind", "/", "/", "--", "/bin/true"]).status === 0) return "bubblewrap";
      break search;
    }
  }
  if (process.env.AGENC_DISABLE_LANDLOCK_FALLBACK !== "1") {
    const landlock = probe(join(dist, "agenc-landlock-run"), ["--probe"]);
    if (landlock.status === 0 && landlock.stdout.trim() === "landlock: fully enforced") return "landlock";
  }
  return "unavailable";
}

export function isolationProblem(isolation: Isolation) {
  if (isolation === "broker") return "Commands cannot run because the process broker did not start. Reinstall AgenC and run --check again.";
  if (isolation === "launcher") return process.env.AGENC_LINUX_SANDBOX_EXE?.trim()
    ? "The Linux launcher is unavailable. Check AGENC_LINUX_SANDBOX_EXE or unset it to use the bundled launcher."
    : "The Linux launcher is missing or cannot run. Reinstall AgenC and run --check again.";
  if (isolation === "placement") return "The Linux launcher must be outside the project. Choose a separate project with --folder.";
}

export function commandNotice(isolation: Isolation, args: string[] | null = null) {
  if (isolation !== "landlock" && isolation !== "unavailable") return;
  const landlock = isolation === "landlock";
  const description = landlock ? "Commands: Landlock isolates read-only commands. "
    : "Commands: no isolation on this computer. ";
  if (args?.length) return description + (landlock
    ? "Use the page or --terminal to approve other commands."
    : "--ask cannot run commands. Use the page or --terminal to approve them.");
  // Core routes redirected input or output to the same one-shot CLI as -p.
  if (args && (!process.stdin.isTTY || !process.stdout.isTTY)) {
    return description + "AgenC cannot ask with redirected input or output. Run --terminal in an interactive terminal to approve commands.";
  }
  return description + (landlock ? "AgenC asks before running other commands outside the sandbox."
    : "AgenC asks before every command.");
}

export async function check(opts: Options, runtime?: PrivateCoreLaunchContract): Promise<number> {
  const pipes = canUsePipes(opts.agent ? process.env.LD_LIBRARY_PATH : runtime?.nodeLibraryPath);
  const folder = projectFolder(opts.folder);
  const isolation = runtime && folder ? commandIsolation(runtime.agencCommand, folder) : undefined;
  let problem: string | undefined;
  try { lockState(webState(process.env)).close(); }
  catch (error) { problem = stateProblem(error); }
  const [unix, tcp, https] = await Promise.all([
    localSocketAvailable(), probe(opts.port), httpsAvailable(),
  ]);
  const yes = (value: unknown) => value ? "available" : "unavailable";
  const providers = [...new Set(models(process.env).map(m => m.provider))];
  const terminal = terminalArgs(opts, tcp !== false);
  console.log("Screen: " + yes(process.env.DISPLAY || process.env.WAYLAND_DISPLAY));
  console.log("Local sockets: " + yes(unix) + ". Core pipes: " + yes(pipes) + ".");
  console.log("Port: " + (tcp === "busy" ? "in use" : yes(tcp)));
  console.log("Outgoing HTTPS: " + yes(https));
  console.log("State folder: " + yes(!problem));
  if (opts.agent) {
    const relay = opts.agent === "host";
    const reason = problem ?? (!folder ? noProject : undefined) ??
      (!relay && !pipes ? noPipes : !terminal && tcp === "busy" ? "That port is in use. Choose a different port." :
        relay && !tcp ? "The bot relay needs a private browser port." : undefined);
    if (reason) { console.log(reason); return 1; }
    console.log(relay ? "Connect your bot on standard input and output. The private page address goes to stderr." :
      "CLI found. Isolation, sign-in and model access still need a chat test.");
    return 0;
  }
  console.log("Model key: " + (providers.join(", ") || NO_MODEL));
  if (!isolation) console.log(runtime ? "Commands: project folder unavailable." : "Commands: Core missing.");
  else if (isolation === "bubblewrap") console.log("Commands: bubblewrap available.");
  else console.log(commandNotice(isolation, terminal) ?? "Commands: " + isolationProblem(isolation));
  if (!pipes || problem || !runtime || !folder) {
    const reason = !pipes ? noPipes : problem ?? (!runtime ? "Check the Core installation." : noProject);
    console.log("AgenC cannot run here. " + reason);
    return 1;
  }
  const issue = folderProblem(folder) ?? (isolation && isolationProblem(isolation));
  if (issue) { console.log(issue); return 1; }
  if (tcp === "busy" && !terminal) {
    console.log("That port is in use. Choose a different port.");
    return 1;
  }
  if (terminal) {
    console.log(providers.length ? "AgenC will run in the terminal." : "Terminal chat needs a model key.");
  } else console.log("Open the printed address in a browser after starting AgenC.");
  return 0;
}
