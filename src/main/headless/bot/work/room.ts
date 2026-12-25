/**
 * The room: run one command for a job where it can reach nothing but that job. `agenc-market room <job> -- <command>`
 *
 * bubblewrap gives the command its own view of the computer: the system's programs, the job's text and files to read, a
 * folder to work in, the job's `out` folder, an empty /tmp, and nothing else. No network, no home folder, no other
 * program, so neither the wallet nor another bot's work is within its reach. With `--packages` it reaches the sites that
 * packages come from (`packages.ts`). A filter in the kernel (`roomFilter.ts`) closes what a wall of folders and networks
 * leaves open. For the bot to build, count, convert or check something without running a stranger's words on the open
 * computer.
 */
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, opendirSync, openSync, readdirSync, readFileSync,
  readlinkSync, realpathSync, renameSync, rmdirSync, rmSync, statfsSync, symlinkSync, unlinkSync, type Dirent } from "node:fs";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve as absolute } from "node:path";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { setImmediate as letOthers, setTimeout as pause } from "node:timers/promises";
import type { BotPaths } from "../contract.js";
import { COMMAND } from "../words.js";
import { Desk, isFolder } from "./desk.js";
import { openGate, type Gate, type GateOptions } from "./packages.js";
import { roomFilter } from "./roomFilter.js";

export const BWRAP = "/usr/bin/bwrap";
export const ROOM_MS = 10 * 60_000;

const GB = 1024 ** 3;
/** So much stays free on the computer whatever a command does, and so much one job may write. */
const MEMORY_LEFT = 700 * 1024 ** 2, DISK_LEFT = 3 * GB, WRITTEN = 8 * GB, ONE_FILE = 4 * GB;
/** A disk has a number of places for files, and empty files need nothing else. So many stay free, and so many one command may take. */
const FILES_LEFT = 200_000, FILES = 2_000_000;
const LOOK_MS = 1_000;
/** So many programs and threads at once. A build with all processors needs some hundred. */
const PROGRAMS = 8_192;

/** What a command sees under /job, and where it may write. Paths of the computer. The folders to write lie side by side, under the names they have in the room. */
export interface Place { readonly read: Readonly<Record<string, string>>; readonly write: Readonly<Record<string, string>> }

/** jobs/<job>: JOB.md and `in` to read, `out` and `work` to write. */
export function jobPlace(folder: string): Place {
  return { read: { "JOB.md": join(folder, "JOB.md"), in: join(folder, "in") }, write: { out: join(folder, "out"), work: join(folder, "work") } };
}

export interface RoomOptions {
  /** The command reaches the package sites, and nothing else on the internet. Without it: no network at all. */
  packages?: boolean;
  limitMs?: number;
  signal?: AbortSignal;
  /** What the command prints, both streams in the order they come. */
  onOutput?(part: Buffer): void;
  bwrap?: string;
  /** For a command line: the command reads what is typed, and each of its two streams goes to its own place. */
  streams?: { out: Writable; err: Writable };
  /** Tests only: what is free on this computer, in bytes and in places for files. */
  free?(): Free;
  /** Tests only: a far side of their own for the package sites. */
  gate?: GateOptions;
}
export interface RoomEnd {
  code: number;
  /** `busy`: another command of the job goes on, and nothing was run. */
  why: "ended" | "time" | "stopped" | "memory" | "disk" | "no-room" | "busy";
  /** Links that led out of the job and were removed. */
  gone: number;
  /** It failed, and what it printed looks as if it wanted the internet. */
  offline?: boolean;
  /** One sentence about the internet for whoever reads why it failed. `onOutput` had it as its last part. */
  advice?: string;
}

/** The home folder of a command. It lies in `work`, so what a program keeps there is there for the next command. */
const HOME = ".home";

/**
 * A room has no names of its own: not localhost, which the tests of many projects ask for, and none for the account, without
 * which some programs do not start. So it gets two files of its own, and no line of the computer's. They come on the streams
 * after the filter's.
 */
const NAMES = {
  "/etc/hosts": "127.0.0.1 localhost room\n::1 localhost\n",
  "/etc/passwd": `job:x:${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}::/job/work/${HOME}:/bin/sh\n`,
};

/**
 * The first program in the room. It says on the fourth stream that the room stands, and waits there for the word that nobody
 * else gets at its folders. It keeps none of the streams that only AgenC and bubblewrap need. It names itself as the first one
 * to end when the computer runs out of memory, lets others go first when the processors are busy, and lets no file grow over
 * 4 GB (counted in blocks of 512 bytes). For the number of programs bash and dash have different letters. With the one byte for
 * the picture of a crash the kernel makes none, and starts no program of the computer for it. The two programs have their whole
 * path: a command before can have put others of the same name into the home folder.
 */
const START = `{ echo >&3; echo 1000 > /proc/self/oom_score_adj; ulimit -f ${ONE_FILE / 512}; ulimit -u ${PROGRAMS} || ulimit -p ${PROGRAMS}; `
  + `/usr/bin/renice -n 10 -p $$; /usr/bin/prlimit --pid $$ --core=1; } > /dev/null 2>&1; read go <&3 || exit 1; exec 3>&- 4>&- 5>&- 6>&- 7>&-; exec "$@"`;

/**
 * The bubblewrap arguments for `command`, with what the gate to the package sites adds. Nothing of the caller's environment
 * goes in. The filter comes on the fifth stream, the names of the room on the two after it. On the next one bubblewrap says
 * which number the room's first process has out here.
 */
export function roomArguments(place: Place, command: readonly string[], gate?: Pick<Gate, "mounts" | "variables">, has: (path: string) => boolean = existsSync): string[] {
  const system = ["/etc/alternatives", "/etc/ld.so.cache", "/etc/localtime"].filter(has).flatMap(path => ["--ro-bind", path, path]);
  // Somebody's settings can stand in the first one, such as a login for a package site. The others have Grok's own programs on its computer.
  const covered = ["/usr/local/etc", "/usr/local/share", "/usr/local/lib/grok-bot", "/usr/local/lib/cursor-agent"].filter(has).flatMap(path => ["--tmpfs", path, "--remount-ro", path]);
  const shown = (how: string, paths: Place["read"]) => Object.entries(paths).flatMap(([name, path]) => [how, path, `/job/${name}`]);
  const home = `/job/work/${HOME}`;
  const variables = {
    HOME: home, PATH: `${home}/.local/bin:/usr/local/bin:/usr/bin:/bin`, LANG: "C.UTF-8",
    // The system's folders are closed. What npm and pip mean for them goes into the home folder and is found there.
    npm_config_prefix: `${home}/.local`, PIP_BREAK_SYSTEM_PACKAGES: "1", ...gate?.variables,
  };
  return ["--unshare-all", "--hostname", "room", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL", "--seccomp", "4", "--info-fd", "7",
    "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin", "--symlink", "usr/sbin", "/sbin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
    ...covered, ...system, ...Object.keys(NAMES).flatMap((path, at) => ["--file", String(5 + at), path]),
    // The line this computer was started with can name more of it than a stranger has to know.
    "--proc", "/proc", "--ro-bind", "/dev/null", "/proc/cmdline",
    // The room's first process belongs to bubblewrap, and all others end with it. Nobody in the room gets at it.
    "--perms", "0555", "--tmpfs", "/proc/1", "--dev", "/dev", "--tmpfs", "/tmp",
    "--dir", "/job", ...shown("--ro-bind", place.read), ...shown("--bind", place.write),
    // A place without a work folder has one in memory, for this command alone.
    ...(place.write.work === undefined ? ["--tmpfs", "/job/work", "--dir", home] : []),
    ...(gate?.mounts ?? []),
    // What a command writes beside its folders would be gone with the room. So it fails at once instead.
    "--remount-ro", "/",
    ...Object.entries(variables).flatMap(([name, value]) => ["--setenv", name, value]),
    "--chdir", "/job/work", "--", "/bin/sh", "-c", START, "sh", ...command];
}

/** O_PATH of Linux, which Node.js does not name: it opens a folder for its place alone, also one that the command closed. */
const FOLDER = 0o10000000 | constants.O_DIRECTORY | constants.O_NOFOLLOW;
/** Another command of this job can still run and put a link in the place of a folder. So the open folder is meant, not its name. */
const openUp = (fd: number) => { if ((fstatSync(fd).mode & 0o700) !== 0o700) chmodSync(`/proc/self/fd/${fd}`, 0o700); };

/** Makes the folders that are missing. A link in one of these places would show the command where it leads. */
function prepare({ read, write }: Place): void {
  for (const path of Object.values(read)) {
    const info = lstatSync(path);
    if (!info.isDirectory() && !info.isFile()) throw new Error(`${path} is neither a folder nor a file.`);
  }
  const home = write.work === undefined ? [] : [join(write.work, HOME)];
  for (const path of [...Object.values(write), ...home]) {
    // Any command can put something else in the place of its home folder.
    if (home.includes(path) && !lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) rmSync(path, { force: true });
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (!lstatSync(path).isDirectory()) throw new Error(`${path} is not a folder.`);
    const fd = openSync(path, FOLDER);
    try { openUp(fd); } finally { closeSync(fd); }
  }
}

/** A program that was cut off with AgenC can still take a thing away or put another in its place while it ends. */
const missing = (error: unknown) => ["ENOENT", "ENOTDIR", "EINVAL", "EISDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
const below = (path: string, place: string) => path === place || path.startsWith(place + "/");

/**
 * The bot goes on with these folders on the open computer, where every program follows a link. So no link that leads out
 * of the job stays in them. It also opens the folders a command closed, so that the desk can use and remove them. Answers
 * how many links went, and stops now and then, so that another part of this program can have its turn. What lies too deep
 * is moved up, so that every path in these folders is short enough for everybody.
 *
 * Each folder is held open and named by its number, so a program that was cut off with AgenC cannot put a link in its
 * place while it ends. Names are bytes, because they need not be text. For a comparison one character stands for one byte.
 */
function* dropLinks({ read, write }: Place): Generator<void, number> {
  const inside = [...Object.values(read), ...Object.values(write), "/usr"].flatMap(path => { try { return [realpathSync.native(path, "latin1")]; } catch { return []; } });
  // In the room /job is the job. Out here there is no such folder.
  const elsewhere = existsSync("/job");
  /** Whether a link leads to something the command could not see itself. */
  const leadsOut = (link: Buffer): boolean => {
    const to = readlinkSync(link, "latin1");
    if (to.startsWith("/") && below(absolute(to), "/job")) return elsewhere;
    try { const end = realpathSync.native(link, "latin1"); return !inside.some(place => below(end, place)); } catch { return true; }
  };
  let gone = 0, seen = 0;
  /** What lies `level` folders below the top, with a path of `length` bytes. */
  function* walk(folder: string | Buffer, top: string, deep: Buffer[], level = 0, length = 0): Generator<void, void> {
    const fd = openSync(folder, FOLDER), here = `/proc/self/fd/${fd}`;
    try {
      openUp(fd);
      for (const entry of entriesOf(here)) {
        if (++seen % 5_000 === 0) yield;
        const name = entry.name as unknown as Buffer, path = Buffer.concat([Buffer.from(here + "/"), name]);
        try {
          if (entry.isDirectory()) {
            if (level < LEVELS && length + name.length < LONGEST) yield* walk(path, top, deep, level + 1, length + name.length + 1);
            else deep.push(lift(path, top));
          } else if (entry.isSymbolicLink() && leadsOut(path)) { unlinkSync(path); gone += 1; }
        } catch (error) { if (!missing(error)) throw error; }
      }
    } finally { closeSync(fd); }
  }
  for (const folder of Object.values(write)) {
    const fd = openSync(folder, FOLDER), top = `/proc/self/fd/${fd}`, deep: Buffer[] = [];
    try {
      yield* walk(folder, top, deep);
      // The list grows while what is on it holds more that lies too deep.
      for (const one of deep) try { yield* walk(one, top, deep); } catch (error) { if (!missing(error)) throw error; }
    } finally { closeSync(fd); }
  }
  return gone;
}
/** One entry after the other: a command can have made millions of them in one folder. */
function* entriesOf(folder: string): Generator<Dirent> {
  const dir = opendirSync(folder, { encoding: "buffer" as BufferEncoding, bufferSize: 256 });
  try { for (let entry = dir.readSync(); entry; entry = dir.readSync()) yield entry; } finally { dir.closeSync(); }
}
/** No project has folders in folders as deep as this. Any deeper, and no program could name what lies there, neither to look at it nor to remove it. */
const LEVELS = 100, LONGEST = 1_500;
/** Moves a folder up to the top of the one that a command wrote in. A closed one cannot be moved. */
function lift(path: Buffer, top: string): Buffer {
  const fd = openSync(path, FOLDER), to = Buffer.from(`${top}/.deep-${randomBytes(6).toString("hex")}`);
  try { openUp(fd); } finally { closeSync(fd); }
  renameSync(path, to);
  return to;
}

/**
 * While a command runs, its files are not at their place out here: each of them can become a link in any moment, and programs
 * outside of the room follow links. So `out` and `work` move into a folder of AgenC's own beside them,
 * `.room-<process>-<its begin>/job`, and empty ones take their places. Before the command begins that folder is closed. The
 * room has both open by then. After its end they are looked through in there and come back.
 *
 * Where a folder is says what is done. So after a cut at any step the next command there, or the next start, goes on with
 * `bringBack`: what is in the folder in between belongs back, and what is not there never left or is back already.
 */
const BETWEEN = /^\.room-(\d+)-(\d+)$/;
/** One that belongs to nobody any more, because its folders could not be looked through. */
const NOBODYS = ".room-0-0";
/** The folders in between of a job: those of commands that go on, or those that commands left whose process is gone. */
const between = (folder: string, goesOn: boolean): string[] => readdirSync(folder).filter(name => {
  const [, pid, since] = BETWEEN.exec(name) ?? [];
  return pid !== undefined && (begun(Number(pid)) === since) === goesOn;
}).map(name => join(folder, name));

/** Those of this process, and the number by which each is open here. What stands in its files still counts as a stranger's (strangers.ts). */
export const goingOn = new Map<string, number>();
const letGo = (room: string): void => { const fd = goingOn.get(room); if (goingOn.delete(room)) closeSync(fd!); };

/** Makes the one for a command of this process. Null while another command of the job goes on. */
function claim(folder: string): string | null {
  if (between(folder, true).length > 0) return null;
  const room = join(folder, `.room-${process.pid}-${begun(process.pid)}`);
  mkdirSync(room, { mode: 0o700 });
  // Two can come in the same moment. Then neither of them runs.
  if (between(folder, true).length > 1) { rmdirSync(room); return null; }
  return room;
}

/**
 * Answers where the folders are now. `JOB.md` and `in` have their names beside them there as well, so a link from one to the
 * other leads to the same as at home. One that climbs higher finds none of its names at home: there are only AgenC's own.
 */
function setAside({ read, write }: Place, room: string): Place {
  const at = (name: string) => join(room, "job", name);
  mkdirSync(join(room, "job"), { mode: 0o700 });
  goingOn.set(room, openSync(join(room, "job"), FOLDER));
  for (const [name, path] of Object.entries(read)) symlinkSync(path, at(name));
  for (const [name, path] of Object.entries(write)) { renameSync(path, at(name)); mkdirSync(path, { recursive: true, mode: 0o700 }); }
  return { read, write: Object.fromEntries(Object.keys(write).map(name => [name, at(name)])) };
}

/** A program that stands in a folder goes along with it when it moves. Answers the number of one that stands in a folder to write, if there is one. */
export function standsIn({ write }: Place): number | undefined {
  const folders = Object.values(write).flatMap(path => { try { return [realpathSync(path)]; } catch { return []; } });
  return (existsSync("/proc") ? readdirSync("/proc") : []).map(Number).find(pid => {
    try { const at = readlinkSync(`/proc/${pid}/cwd`); return folders.some(folder => below(at, folder)); } catch { return false; }
  });
}

/** What is in a folder in between is looked through and comes back. Only for who made one there. Answers how many links went. What fails on the way stays closed. */
function* bringBack(folder: string, room: string): Generator<void, number> {
  letGo(room);
  // The whole job can have gone away meanwhile.
  if (!isFolder(room)) return 0;
  chmodSync(room, 0o700);
  try {
    // From here on nobody knows the way to a link in it: its name is new, and the folder around it does not tell it.
    const inner = join(room, randomBytes(8).toString("hex"));
    for (const name of readdirSync(room)) renameSync(join(room, name), inner);
    chmodSync(room, 0o100);
    const names = isFolder(inner) ? readdirSync(inner).filter(name => isFolder(join(inner, name))) : [];
    const gone = yield* dropLinks({ read: jobPlace(folder).read, write: Object.fromEntries(names.map(name => [name, join(inner, name)])) });
    for (const name of names) for (let tries = 1; ; tries++) try {
      const home = join(folder, name), here = join(inner, name);
      if (isFolder(home)) put(Buffer.from(home), Buffer.from(here));
      renameSync(here, home);
      break;
    } catch (error) {
      if (tries === 9) throw error;
      // Somebody writes there in this moment. What cannot be joined stays beside it, such as a file in the place of the folder.
      if (tries > 3) try { renameSync(join(folder, name), join(folder, `${name}.${Date.now()}`)); } catch { /* It is gone. */ }
    }
    chmodSync(room, 0o700);
    rmSync(room, { recursive: true });
    return gone;
  } catch (error) { chmodSync(room, 0); throw error; }
}
/** What the bot wrote at home meanwhile goes into the folder that comes back. It is newer, so it takes the place of a file of its name. Folders are joined, one in the way of a file moves aside, and no link is followed. */
function put(from: Buffer, to: Buffer): void {
  for (const name of readdirSync(from, { encoding: "buffer" })) {
    const own = Buffer.concat([from, Buffer.from("/"), name]), there = Buffer.concat([to, Buffer.from("/"), name]);
    const [mine, theirs] = [own, there].map(path => lstatSync(path, { throwIfNoEntry: false })?.isDirectory());
    if (mine && theirs) { put(own, there); rmdirSync(own); continue; }
    if (theirs) renameSync(there, Buffer.concat([there, Buffer.from(`.${Date.now()}`)]));
    else if (theirs === false) unlinkSync(there);
    renameSync(own, there);
  }
}

/** What a command of the bot prints goes into this file beside its folders (runs.ts). It is only there until the command has ended. */
export const PRINTED = ".output";
/** For the start of AgenC, before any command runs: one that was cut off with it left its folders in between. `jobs/<job>` and `rooms/<delivery>` look the same. */
export function lookThroughAll(jobs: string): void {
  const folders = [jobs, join(jobs, "../rooms")].flatMap(parent => { try { return readdirSync(parent).map(name => join(parent, name)); } catch { return []; } });
  for (const folder of folders.filter(folder => isFolder(folder))) try {
    rmSync(join(folder, PRINTED), { force: true });
    const room = between(folder, false).length > 0 ? claim(folder) : null;
    if (room) try { for (const left of between(folder, false)) { const look = bringBack(folder, left); while (!look.next().done); } } finally { rmdirSync(room); }
  } catch { /* It stays closed. The next command there tries again, and so does the next start. */ }
}

/** O_CLOEXEC of Linux: a file that is open with it is not handed on to a program that this one starts. Node.js opens all of its own that way. */
const NOT_HANDED_ON = 0o2000000;
/**
 * Closes what the program that started AgenC had left open. It would go on into the room, and through an open folder a command
 * reaches what lies around it. Node.js sees to the first sixteen itself, and to the next ones only as far as they follow each other.
 */
function closeForeign(): void {
  for (const name of existsSync("/proc/self/fd") ? readdirSync("/proc/self/fd") : []) if (Number(name) > 2) try {
    const flags = /^flags:\s*([0-7]+)$/m.exec(readFileSync(`/proc/self/fdinfo/${name}`, "utf8"))?.[1];
    if (flags !== undefined && (Number.parseInt(flags, 8) & NOT_HANDED_ON) === 0) closeSync(Number(name));
  } catch { /* This one was the list itself. */ }
}

/** Pipes as a shell makes them. Node.js itself has only sockets for this, and a program cannot open /dev/stdout again when that is one. */
function pipes(count: number): { from: Socket; to: number }[] {
  const folder = mkdtempSync(join(tmpdir(), "agenc-room-"));
  try {
    const files = Array.from({ length: count }, (_, i) => join(folder, String(i)));
    execFileSync("/usr/bin/mkfifo", ["-m", "600", ...files]);
    return files.map(file => {
      const from = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
      return { from: new Socket({ fd: from, readable: true, writable: false }), to: openSync(file, constants.O_WRONLY) };
    });
  } finally { rmSync(folder, { recursive: true, force: true }); }
}

interface Free { memory: number; disk: number; files?: number }
/** What this computer does not tell counts as enough. */
function freeOn(folder: string): Free {
  let memory = Infinity, disk = Infinity, places = Infinity;
  try { memory = Number(/^MemAvailable:\s+(\d+) kB$/m.exec(readFileSync("/proc/meminfo", "utf8"))?.[1] ?? Infinity) * 1024; } catch { /* Not a Linux. */ }
  // Some disks make places for files as they need them, and say 0.
  try { const { bavail, bsize, files, ffree } = statfsSync(folder); disk = bavail * bsize; if (files > 0) places = ffree; } catch { /* It is gone. */ }
  return { memory, disk, files: places };
}

/** Looks once a second whether a command eats the computer. Ends with the function it answers. */
function watch(folders: readonly string[], free: () => Free, end: (why: "memory" | "disk") => void): () => void {
  const { disk, files = Infinity } = free();
  // What the job wrote with earlier commands counts too. Nobody waits for the sum. It begins beside them, so it goes on when the way there is closed.
  let before = 0;
  const sum = execFile("/usr/bin/du", ["-sB1", ...folders.map(folder => basename(folder))], { cwd: dirname(folders[0] ?? "/") }, (_error, out) => { for (const line of out.split("\n")) before += Number.parseInt(line, 10) || 0; });
  const timer = setInterval(() => {
    const now = free(), wrote = disk - now.disk;
    if (now.memory < MEMORY_LEFT) end("memory");
    // A command that makes room again goes on.
    else if (now.disk < DISK_LEFT || (wrote > 0 && before + wrote > WRITTEN)) end("disk");
    else if (now.files !== undefined && now.files < files && (now.files < FILES_LEFT || files - now.files > FILES)) end("disk");
  }, LOOK_MS);
  return () => { clearInterval(timer); sum.kill(); };
}

/** What programs say when they find no way to the internet. */
const OFFLINE = /could(?:n't| not) resolve|unable to resolve host|ENOTFOUND|EAI_AGAIN|ENETUNREACH|network (?:is )?unreachable|in name resolution|name or service not known|dial tcp: lookup /i;
const NO_INTERNET = "This command had no internet. To fetch packages or clone a public repository, run it with ";

/** So long after the command a program it left behind can still be on its way out, where nobody says which number the room has. */
const LEFT_MS = 200;
/** So long all programs of a room have to be gone when it was ended. A disk can hold one up for a moment. */
const GONE_MS = 30_000;
/** When the process with this number began, or null when it has ended. A number is given again one day, with another time. */
function begun(pid: number): string | null {
  try {
    const [state, ...rest] = readFileSync(`/proc/${pid}/stat`, "latin1").replace(/^.*\) /s, "").split(" ");
    return state === "Z" ? null : rest[18] ?? null;
  } catch { return null; }
}

/**
 * Runs `command` in a room around `place`. Every program it started ends with it, also when this process is killed.
 * Rejects only when a program did not end or the folders could not be looked through afterwards: then what it left stays
 * closed in the folder in between.
 */
export async function runInRoom(place: Place, command: readonly string[], options: RoomOptions = {}): Promise<RoomEnd> {
  const { packages = false, limitMs = ROOM_MS, signal, onOutput, bwrap = BWRAP, streams } = options;
  const none: RoomEnd = { code: 69, why: "no-room", gone: 0 };
  if (signal?.aborted) return { code: CODES.stopped, why: "stopped", gone: 0 };
  // Without the wall and its filter there is no room. The command is never run on the open computer instead.
  const filter = roomFilter();
  if (!filter || !existsSync(bwrap)) return none;
  const tell = ({ code, message }: NodeJS.ErrnoException) => {
    const said = `${code === "E2BIG" ? "The command is too long. Put it into a file of the job first." : message}\n`;
    if (streams) streams.err.write(said); else onOutput?.(Buffer.from(said));
    return none;
  };
  const given = [filter, ...Object.values(NAMES)], writes = Object.values(place.write), folder = dirname(writes[0] ?? "/job");
  let heard: ReturnType<typeof pipes> = [], child: ChildProcess, gate: Gate | undefined, room: string | null = null, away = place;
  /** To the next command there and to the next start it is one that was cut off. */
  const leave = (error: Error): never => { letGo(room!); try { renameSync(room!, join(folder, NOBODYS)); } catch { /* The job went away. */ } throw error; };
  const back = async (left: string): Promise<number> => {
    const look = bringBack(folder, left);
    let step = look.next();
    for (; !step.done; step = look.next()) await letOthers();
    return step.value;
  };
  try {
    if (writes.length > 0 && !(room = claim(folder))) return { code: CODES.busy, why: "busy", gone: 0 };
    if (room) for (const left of between(folder, false)) await back(left);
    prepare(place);
    if (room) away = setAside(place, room);
    if (packages) gate = await openGate(options.gate);
    heard = pipes(streams ? 2 : 1);
    const [out, err = out] = heard.map(({ to }) => to);
    closeForeign();
    child = spawn(bwrap, roomArguments(away, gate?.behind(command) ?? command, gate), { stdio: [streams ? "inherit" : "ignore", out, err, "pipe", ...given.map(() => "pipe" as const), "pipe"], env: {} });
  } catch (error) {
    for (const { from } of heard) from.destroy();
    gate?.close();
    if (room) await back(room).catch(leave);
    return tell(error as Error);
  } finally { for (const { to } of heard) closeSync(to); }

  let stands = false, offline = false as boolean, why: RoomEnd["why"] | undefined;
  const word = child.stdio[3] as Socket;
  word.on("error", () => { /* It ended first. */ }).on("data", () => {
    try { if (room) chmodSync(room, 0); stands = true; word.write("\n"); } catch { /* The job went away. The command does not begin. */ word.end(); }
  });
  // Without the whole filter bubblewrap starts nothing.
  for (const [at, one] of given.entries()) (child.stdio[4 + at] as Writable).on("error", () => { /* The same. */ }).end(one);
  // The room's first process. The kernel ends all others with it, whatever they did to each other.
  let first: { pid: number; since: string } | undefined, words = "";
  child.stdio[4 + given.length]!.on("error", () => { /* The same. */ }).on("data", part => {
    const pid = Number(/"child-pid": (\d+)\D/.exec(words += String(part))?.[1]), since = pid ? begun(pid) : null;
    if (since !== null) first ??= { pid, since };
  });
  const goes = () => first !== undefined && begun(first.pid) === first.since;
  const endRoom = () => { if (goes()) try { process.kill(first!.pid, "SIGKILL"); } catch { /* It went in this moment. */ } };
  for (const { from } of heard) {
    // A word can come in two parts.
    let last = "";
    from.on("error", () => { /* The end below hears it too. */ }).on("data", (part: Buffer) => {
      if (!packages && !offline) { const text = last + part.toString("latin1"); offline = OFFLINE.test(text); last = text.slice(-40); }
      onOutput?.(part);
    });
  }
  const passed = (streams ? [streams.out, streams.err] : []).map((to, i) => {
    // When nobody reads any more, the command hears it with its next line.
    const { from } = heard[i]!, unread = () => from.destroy();
    from.pipe(to, { end: false });
    to.on("error", unread);
    return () => to.off("error", unread);
  });

  const end = (reason: RoomEnd["why"]) => { why ??= reason; endRoom(); child.kill("SIGKILL"); };
  const stop = () => end("stopped"), timer = setTimeout(() => end("time"), limitMs);
  signal?.addEventListener("abort", stop, { once: true });
  // It can have been called off while the gate was opened.
  if (signal?.aborted) stop();
  // A folder in a closed one tells nothing of its disk. The one around both does.
  const unwatch = watch(Object.values(away.write), options.free ?? (() => freeOn(folder)), end);
  const code = await new Promise<number>(resolve => {
    child.once("error", error => resolve(tell(error).code));
    child.once("close", code => resolve(code ?? 1));
  });
  clearTimeout(timer);
  unwatch();
  endRoom();
  gate?.close();
  signal?.removeEventListener("abort", stop);
  // What it printed last can still be on its way.
  await Promise.all(heard.map(({ from }) => finished(from, { writable: false }).catch(() => { /* Nobody read it to its end. */ })));
  for (const off of passed) off();
  why ??= stands ? "ended" : "no-room";
  if (why === "no-room") { if (room) await back(room).catch(leave); return none; }

  // Only when all of it is gone, what it left stays as it is.
  if (!first) await pause(LEFT_MS);
  for (const from = performance.now(); goes(); await pause(5)) if (performance.now() - from > GONE_MS) leave(new Error("A program of the command did not end."));
  const gone = room ? await back(room).catch(leave) : 0;
  const failed = why === "ended" && code !== 0, advice = !failed ? undefined : offline ? `${NO_INTERNET}packages.` : gate?.advice();
  if (advice) onOutput?.(Buffer.from(`\n${advice}\n`));
  return { code: why === "ended" ? code : CODES[why], why, gone, ...(failed && offline && { offline }), ...(advice ? { advice } : {}) };
}

const CODES = { time: 124, stopped: 143, memory: 137, disk: 137, busy: 75 } as const;
/** Why a command did not come to its own end, for whoever reads it. */
export const CUT_SHORT = {
  time: "The command took too long and was stopped.",
  memory: "The command was stopped, because this computer had less than 700 MB of free memory left.",
  disk: "The command was stopped, because the job wrote more than 8 GB or too many files, or less than 3 GB of the disk was left.",
} as const;

/** What asks this program to end, and the code it ends with then. */
const STOPS = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 } as const;

export interface RoomIo extends Pick<RoomOptions, "bwrap" | "limitMs" | "free" | "streams" | "gate"> { say?(line: string): void }

/** Returns the command's exit code, or 64 for a wrong call, 69 when this computer has no closed room, 75 when another command of the job goes on, 124 when the time ran out, 137 when it ate the computer. */
export async function room(paths: Pick<BotPaths, "jobs">, args: readonly string[], io: RoomIo = {}): Promise<number> {
  const { say = (line: string) => void process.stderr.write(line + "\n"), bwrap = BWRAP, ...options } = io;
  const rule = args.indexOf("--"), command = args.slice(rule + 1), words = args.slice(0, Math.max(rule, 0));
  const [job, ...others] = words.filter(word => word !== "--packages"), packages = words.includes("--packages");
  if (job === undefined || others.length > 0 || command.length === 0) { say(`Use: ${COMMAND} room <job> [--packages] -- <command>`); return 64; }
  let folder: string;
  try {
    folder = new Desk(paths.jobs).folder(job);
    if (![folder, join(folder, "in")].every(isFolder) || !lstatSync(join(folder, "JOB.md")).isFile()) throw new Error();
  } catch { say("There is no such job on the desk. Ask market_work for the job first."); return 64; }
  if (!existsSync(bwrap)) { say("This computer has no bubblewrap, so there is no closed room to run a command in."); return 69; }
  const ends = new AbortController();
  let asked: number | undefined;
  const stops = Object.entries(STOPS).map(([signal, code]) => [signal, () => { asked ??= code; ends.abort(); }] as const);
  for (const [signal, stop] of stops) process.on(signal, stop);
  try {
    const { code, why, gone, offline, advice } = await runInRoom(jobPlace(folder), command, { streams: { out: process.stdout, err: process.stderr }, ...options, bwrap, packages, signal: ends.signal });
    if (why === "no-room") say("The closed room could not be started.");
    if (why === "busy") say("Nothing was run. Another command of this job goes on, and only one runs at a time.");
    if (why in CUT_SHORT) say(CUT_SHORT[why as keyof typeof CUT_SHORT]);
    if (gone > 0) say(`${gone === 1 ? "1 link" : `${gone} links`} led out of this job and ${gone === 1 ? "was" : "were"} removed.`);
    if (advice) say(offline ? `${NO_INTERNET}--packages: ${COMMAND} room ${job} --packages -- <command>` : advice);
    return asked ?? code;
  } catch {
    say("The folders of this job could not be looked through for links that lead out of it. So its files stay closed. The next command looks again before it begins.");
    return 1;
  } finally { for (const [signal, stop] of stops) process.off(signal, stop); }
}
