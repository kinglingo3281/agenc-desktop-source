/**
 * The job room on a Mac: the room of room.ts, with Apple's Virtualization
 * framework in place of KVM and QEMU.
 *
 * The machine is started by vfkit (github.com/crc-org/vfkit, Apache-2.0), the
 * Virtualization framework's launcher that Podman ships on macOS, built and
 * signed by Red Hat with the entitlement the framework asks for. The room
 * runs one pinned build of it (`VFKIT_PIN`, packaging/vfkit.json) and checks
 * every byte before a job (`checkVzHost`).
 *
 * The machine gets what the Linux room gives QEMU and nothing more: a kernel,
 * the read-only system image, the job's own disk, the command's disk (and,
 * when there are files to hand in, a read-only disk with them), and three
 * one-way channels. No network card, no shared folder, no socket to this
 * computer (no vsock), no display, keyboard, USB, sound or clipboard.
 *
 * Where QEMU names its channels, the Virtualization framework offers plain
 * consoles: hvc0 carries the kernel's messages, hvc1 what the command prints
 * and hvc2 its exit code (guest/job-init). Each is a pipe this program hands
 * vfkit already open, as /dev/fd/3, /dev/fd/1 and /dev/fd/4: nothing is opened
 * by name.
 *
 * Two walls, as on Linux:
 * - The virtual machine. Apple runs it in a process of its own
 *   (com.apple.Virtualization.VirtualMachine) inside Apple's sandbox for it,
 *   which denies reading anything under /Users; it reaches only the disks it
 *   is handed. It ends when vfkit ends, however vfkit ends.
 * - vfkit itself runs inside a sandbox of ours (`vzWallProfile`): no network,
 *   and of this computer's files only the room's own copies of the system
 *   files and the command's disks to read, and the job's disk to write; no
 *   core dump and no file larger than the job's disk (`vfkitLimits`).
 *
 * vfkit is the room's own clone of the pinned build, checked in the room's
 * folder like the kernel and the system image (room.ts, `ownCopies`), and it
 * is started by a supervisor that ends it when the job program ends
 * (`VFKIT_SUPERVISOR`): vfkit itself would wait for its machine forever.
 *
 * A Mac's virtual machine has no random source its kernel trusts at once, so
 * every command's disk carries random numbers from this computer
 * (`commandImage`), which job-init hands the kernel before anything runs.
 */

import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, createReadStream, lstatSync, realpathSync, statfsSync } from "node:fs";
import { chmod, copyFile, rm, writeFile } from "node:fs/promises";
import { release, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { MODEL_DISK } from "./connected/channel.js";
import { kernelCommandLine } from "./kernelLine.js";
import { COMMAND_STOPPED, commandImage, inboxDisk, LAST_WORD, lastCheck, notRun, RoomUnavailable, SWITCH_OFF_MS, type AgentBoot, type Room, type RoomInbox, type RoomLimits, type RoomNode, type RoomResult } from "./room.js";

/** The vfkit build the room runs. packaging/vfkit.json pins the same one; a test holds them equal. */
export const VFKIT_PIN = Object.freeze({
  version: "0.6.4",
  bytes: 66_431_936,
  sha256: "0ed83fc8ca7aa708598835480dba1362406aa7cd1dab3b27464eb76327d9652d",
});

/** vfkit's name beside the job room's program, in a build and in development. */
export const VFKIT_FILE = "vfkit";
const SANDBOX_EXEC = "/usr/bin/sandbox-exec";
const SYSCTL = "/usr/sbin/sysctl";

/** macOS 13 (Darwin 22): the Virtualization framework with everything the room uses. */
const LEAST_DARWIN = 22;
/** A room takes 2 GB while a command runs; a Mac with less than this has little left for the person. */
export const LEAST_MEMORY_BYTES = 8 * 1024 ** 3;
/** The job's disk can fill up to its size; this much room beside it is kept free. */
const DISK_MARGIN_BYTES = 1024 ** 3;

/** The kernel's command line: its messages on the first console, the system image as root, job-init first, the room's kernel settings. */
export const VZ_KERNEL_CMDLINE = kernelCommandLine("hvc0");

export interface VzHost {
  readonly kind: "vz";
  /** The program that starts the virtual machine. */
  readonly vfkit: string;
  readonly sandboxExec: string;
  /** The kind of computer the machine is, as the system files' list names it. */
  readonly arch: "aarch64" | "x86_64";
  readonly node?: RoomNode;
}

export interface VzProbes {
  /** Darwin's release, as os.release() gives it. */
  readonly darwinRelease?: string;
  /** Whether this Mac lets programs run virtual machines (kern.hv_support). */
  readonly hypervisor?: () => boolean;
  /** Whether this program is an Intel one running on Apple silicon through Rosetta (sysctl.proc_translated). */
  readonly translated?: () => boolean;
  readonly memoryBytes?: number;
  readonly exists?: (path: string) => boolean;
}

function executable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/** A yes or no this Mac gives once and does not change while it runs; asked once. */
const sysctlAnswers = new Map<string, boolean>();
function sysctlSaysYes(name: string): boolean {
  const known = sysctlAnswers.get(name);
  if (known !== undefined) return known;
  const answer = spawnSync(SYSCTL, ["-n", name], { encoding: "utf8", timeout: 5000, env: {} });
  const yes = answer.status === 0 && answer.stdout.trim() === "1";
  if (answer.status === 0) sysctlAnswers.set(name, yes);
  return yes;
}

/**
 * Why this Mac cannot have a room, in plain words, or null when it can. Only
 * what can be known without starting anything: the self-test proves the rest.
 */
export function vzHostProblem(arch: string, vfkit: string, probes: VzProbes = {}): string | null {
  if (arch !== "arm64" && arch !== "x64") return "The job room is not built for this Mac's processor.";
  const darwin = Number.parseInt((probes.darwinRelease ?? release()).split(".")[0] ?? "", 10);
  if (!Number.isInteger(darwin) || darwin < LEAST_DARWIN) return "The job room needs macOS 13 or later.";
  if (arch === "x64" && (probes.translated ?? (() => sysctlSaysYes("sysctl.proc_translated")))()) {
    return "This is the Intel version of AgenC on a Mac with Apple silicon: the job room needs the Apple silicon version.";
  }
  if (!(probes.hypervisor ?? (() => sysctlSaysYes("kern.hv_support")))()) return "This Mac does not let apps run virtual machines.";
  if ((probes.memoryBytes ?? totalmem()) < LEAST_MEMORY_BYTES) return "The job room needs a Mac with at least 8 GB of memory.";
  const exists = probes.exists ?? executable;
  if (!exists(SANDBOX_EXEC)) return "This Mac has no sandbox-exec, which the job room's second wall needs.";
  if (!exists(vfkit)) return "This build does not include the job room's virtual machine program.";
  return null;
}

/** This Mac's room host, or RoomUnavailable with the reason there is none. */
export function findVzHost(arch: string, vfkit: string, probes: VzProbes = {}): VzHost {
  const problem = vzHostProblem(arch, vfkit, probes);
  if (problem !== null) throw new RoomUnavailable(problem);
  return { kind: "vz", vfkit, sandboxExec: SANDBOX_EXEC, arch: arch === "arm64" ? "aarch64" : "x86_64" };
}

function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(file);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/** vfkit is the pinned build, byte for byte, and a plain file (not a link to one). */
export async function checkVzHost(host: VzHost, pin: { readonly bytes: number; readonly sha256: string } = VFKIT_PIN): Promise<void> {
  let info;
  try {
    info = lstatSync(host.vfkit);
  } catch {
    throw new RoomUnavailable("This build does not include the job room's virtual machine program.");
  }
  if (!info.isFile() || info.size !== pin.bytes || (await sha256File(host.vfkit)) !== pin.sha256) {
    throw new RoomUnavailable("The job room's virtual machine program is not the build this app was made with.");
  }
}

const execFileAsync = promisify(execFile);
/** A clone takes milliseconds; a disk that has none may make cp copy every byte. */
const CLONE_TIMEOUT_MS = 30_000;

/**
 * Put a file the room boots into its folder, as a clone: on APFS it shares
 * the original's blocks until one of them changes, so nothing is written.
 *
 * Only the system's cp makes one here. Node's COPYFILE_FICLONE is Linux's
 * call: on a Mac it is ignored without a word and every byte is written, for
 * every room. Where there can be no clone (another kind of disk, another
 * volume) the file is copied.
 *
 * A clone also keeps the attributes the original was installed with, which a
 * copy leaves behind. A program loses them here: with a download's quarantine
 * mark, macOS would question it before it starts.
 */
export async function cloneFile(from: string, to: string, mode: number): Promise<void> {
  // cp would follow a link that is there already.
  if (lstatSync(to, { throwIfNoEntry: false }) !== undefined) throw new Error(`${to} is already there`);
  try {
    await execFileAsync("/bin/cp", ["-c", "-n", from, to], { timeout: CLONE_TIMEOUT_MS, env: {} });
    await chmod(to, mode);
    if ((mode & 0o100) !== 0) await execFileAsync("/usr/bin/xattr", ["-c", to], { timeout: CLONE_TIMEOUT_MS, env: {} });
  } catch {
    await rm(to, { force: true });
    await copyFile(from, to, constants.COPYFILE_EXCL);
    await chmod(to, mode);
  }
}

/** Free space where a room's disk goes: its size and a margin, or the reason a room cannot be opened there. */
export function vzDiskProblem(dir: string, diskBytes: number, free?: (dir: string) => number): string | null {
  let available: number;
  try {
    available = free !== undefined ? free(dir) : (() => {
      const stats = statfsSync(dir);
      return Number(stats.bavail) * Number(stats.bsize);
    })();
  } catch {
    return null;
  }
  const needed = diskBytes + DISK_MARGIN_BYTES;
  return available >= needed ? null : `There is not enough free disk space for the job room: it needs ${Math.ceil(needed / 1024 ** 3)} GB.`;
}

export interface VzPaths {
  readonly kernel: string;
  readonly initrd: string;
  readonly rootfs: string;
  readonly work: string;
  readonly command: string;
  /** Files handed in for this command, when there are any. */
  readonly inbox?: string;
  readonly modelDisk?: string;
  readonly acpExport?: boolean;
}

/** vfkit reads a comma in a device's path as the start of another option, and quotes as quoting. */
function plainPath(path: string): string {
  if (!path.startsWith("/") || /[,"\0\n]/.test(path)) {
    throw new RoomUnavailable("The job room's files are in a folder whose name has a comma or a quote in it.");
  }
  return path;
}

/** The channels vfkit is handed open, in the order of its consoles: the kernel's messages, the output, the exit code. */
export const VZ_CHANNELS = ["/dev/fd/3", "/dev/fd/1", "/dev/fd/4"] as const;

/**
 * The virtual machine, in full. vfkit adds nothing of its own: no network
 * card, no vsock, no shared folder, no display, no entropy or memory balloon
 * device, and its remote control (`--restful-uri`) stays off.
 *
 * The channels are numbered as job-init finds them: the first console carries
 * the kernel's messages, the second what the command prints, the third its
 * exit code.
 */
export function vfkitArgs(paths: VzPaths, limits: RoomLimits): string[] {
  const disk = (path: string, id: string, readOnly: boolean): string[] => [
    "--device",
    `virtio-blk,path=${plainPath(path)}${readOnly ? ",readonly" : ""},deviceId=${id}`,
  ];
  return [
    "--cpus", String(limits.cpus),
    "--memory", String(limits.memoryMb),
    "--log-level", "error",
    "--restful-uri", "none://",
    // Whole arguments, so that no path is ever read as a list of options.
    "--kernel", plainPath(paths.kernel),
    "--initrd", plainPath(paths.initrd),
    "--kernel-cmdline", paths.modelDisk || paths.acpExport ? kernelCommandLine("hvc0", true) : VZ_KERNEL_CMDLINE,
    ...disk(paths.rootfs, "jobroot", true),
    ...disk(paths.work, "jobwork", false),
    ...disk(paths.command, "jobcmd", true),
    ...(paths.inbox !== undefined ? disk(paths.inbox, "jobinbox", true) : []),
    ...(paths.modelDisk ? disk(paths.modelDisk, "jobmodel", false) : []),
    ...VZ_CHANNELS.flatMap((channel) => ["--device", `virtio-serial,logFilePath=${channel}`]),
  ];
}

/** An SBPL string literal. */
function sbpl(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * The second wall: what vfkit may do on this computer. Everything is refused
 * but what a program needs to start and what vfkit needs to start a machine,
 * each named here:
 *
 * - dyld's own needs (Apple's dyld-support.sb: the shared cache and the folders
 *   on the way to it), and the system's libraries and frameworks to load,
 *   never to change;
 * - reading the system's settings by number (sysctl), which Go's runtime does;
 * - two system services and no other: Apple's virtual machine process, and
 *   the one that names a program's cache folder, which the framework asks for
 *   (without it: "Failed to retrieve cache directory");
 * - by exact name, the room's files: its own copies of the kernel and the
 *   system image and the command's disks to read, the job's disk to read and
 *   to write its contents (not to remove, rename or change its mode, times or
 *   attributes), and the three channels it was handed (/dev/fd/1, 3 and 4);
 * - running itself, and signalling only itself.
 *
 * Apple's base for programs (system.sb, which earlier versions imported) is
 * not: it adds the preferences, logging, trust, directory and notification
 * services, the system log's socket, /etc/passwd and the core files folder.
 * Apple's virtual machine process is handed the disks through the same rules
 * (sandbox extensions vfkit may issue for these files only).
 */
export function vzWallProfile(vfkit: string, paths: Omit<VzPaths, "inbox"> & { readonly inbox: string }): string {
  const literal = (path: string): string => `(literal ${sbpl(path)})`;
  const reads = [paths.kernel, paths.rootfs, paths.initrd, paths.command, paths.inbox].map(literal).join(" ");
  return [
    "(version 1)",
    "; AgenC Desktop: the job room's second wall, around the program that starts a job's virtual machine.",
    "(deny default)",
    "; What dyld needs to start any program.",
    '(import "dyld-support.sb")',
    "; The system's own libraries and frameworks, to load and never to change.",
    '(allow file-read* file-map-executable (subpath "/System/Library/Frameworks") (subpath "/System/Library/PrivateFrameworks") (subpath "/usr/lib"))',
    '(allow file-read* (literal "/dev/null"))',
    "(allow sysctl-read)",
    "; Apple's virtual machine process, and the service that names the cache folder the framework asks for.",
    '(allow mach-lookup (xpc-service-name "com.apple.Virtualization.VirtualMachine") (global-name "com.apple.bsd.dirhelper"))',
    "; The three channels it was handed, by their numbers (vfkitArgs).",
    `(allow file-read-data file-write-data ${VZ_CHANNELS.map(literal).join(" ")})`,
    "; It runs as itself and starts nothing else, and signals only itself.",
    `(allow process-exec ${literal(vfkit)})`,
    "(allow signal (target self))",
    "; The room's own system files and this command's disks, to read.",
    `(allow file-read* ${reads})`,
    "; The job's disk, to read and to write its contents: the only file it may change, and only that way.",
    `(allow file-read* file-write-data ${literal(paths.work)})`,
    "; Apple's virtual machine process opens the same files, and only those.",
    `(allow file-issue-extension (require-all (extension-class "com.apple.app-sandbox.read") (require-any ${reads})))`,
    `(allow file-issue-extension (require-all (extension-class "com.apple.app-sandbox.read-write") ${literal(paths.work)}))`,
    ...(paths.modelDisk ? [
      `(allow file-read* file-write-data ${literal(paths.modelDisk)})`,
      `(allow file-issue-extension (require-all (extension-class "com.apple.app-sandbox.read-write") ${literal(paths.modelDisk)}))`,
    ] : []),
    "; No network of any kind, and no core file.",
    "(deny network-outbound (remote ip))",
    "(deny network-inbound)",
    "(deny network-bind)",
    '(deny file-write* (subpath "/cores"))',
    "",
  ].join("\n");
}

/** An empty initramfs: one "TRAILER!!!" entry. vfkit insists on one; the kernel finds no /init in it and goes on to root=. */
export function emptyInitramfs(): Buffer {
  const name = "TRAILER!!!\0";
  const fields = ["0", "0", "0", "0", "1", "0", "0", "0", "0", "0", "0", name.length.toString(16), "0"];
  const header = `070701${fields.map((field) => field.padStart(8, "0")).join("")}${name}`;
  const archive = Buffer.alloc(512);
  archive.write(header, "ascii");
  return archive;
}

const WORK_DISK = "work.img";
const COMMAND_DISK = "cmd.bin";
const INBOX_DISK = "inbox.bin";
export const INITRD_FILE = "initrd.img";
/** Time allowed on top of a command's own limit for the machine to start and stop. */
const MACHINE_GRACE_MS = 20_000;
const SHELL = "/bin/sh";

/**
 * What vfkit runs under, set by the shell that starts it: no core dump, and no
 * file it writes may grow past the job's disk (in 1024-byte blocks, as
 * macOS's /bin/sh counts them). vfkit itself writes nothing: Apple's machine
 * process does the disk's writing. This holds a vfkit that was broken into.
 */
export function vfkitLimits(limits: RoomLimits): string {
  return `ulimit -c 0 && ulimit -f ${Math.ceil(limits.diskBytes / 1024)} && exec "$0" "$@"`;
}

/**
 * A small program between the job program and vfkit, outside the wall: it
 * starts vfkit (through the shell that sets its limits and sandbox-exec), and
 * stops it the moment the job program ends, however it ends. Its standard
 * input is a pipe from the job program, which closes when that program exits,
 * even by SIGKILL. vfkit itself waits for its machine with no deadline, so
 * without this a machine could outlive the program that started it.
 * vfkit is handed the channels as they are: 1 what the command prints, 2 its
 * own messages, 3 the kernel's, 4 the exit code. This program reads none of
 * them and writes to none of them.
 */
export const VFKIT_SUPERVISOR = [
  'const { spawn } = require("node:child_process");',
  "const [command, ...args] = process.argv.slice(1);",
  'const child = spawn(command, args, { stdio: ["ignore", 1, 2, 3, 4] });',
  "let ended = false;",
  'const stop = () => { if (!ended) { try { child.kill("SIGKILL"); } catch {} } };',
  'process.stdin.on("end", stop);',
  'process.stdin.on("error", stop);',
  'process.stdin.on("data", () => {});',
  'for (const name of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(name, stop);',
  'child.on("error", () => process.exit(70));',
  'child.on("exit", (code) => { ended = true; process.exit(code === null ? 1 : code); });',
].join("\n");

/**
 * Run one command in a fresh virtual machine of the room (see room.ts,
 * `runInRoom`), from the room's own checked copies of the kernel, the system
 * image and vfkit.
 */
export async function runInVz(
  room: Room,
  command: string,
  timeoutSecs: number,
  given: RoomInbox,
  signal?: AbortSignal,
  modelChannel: AgentBoot = false,
): Promise<RoomResult> {
  const host = room.host;
  if (host.kind !== "vz" || room.own.vfkit === undefined) throw new Error("not a Mac room");
  const started = Date.now();
  const dir = realpathSync(room.dir);
  // Handed-in files packed here, or the host's private input disk byte for byte (room.ts `inboxDisk`).
  const disk = inboxDisk(given);
  const inbox = disk === null ? [] : [disk];
  await writeFile(join(dir, COMMAND_DISK), commandImage(command, timeoutSecs, !room.formatted), { mode: 0o600 });
  const inboxFile = join(dir, INBOX_DISK);
  if (disk !== null) await writeFile(inboxFile, disk, { mode: 0o600 });
  const vfkit = realpathSync(room.own.vfkit);
  const paths: VzPaths = {
    kernel: realpathSync(room.own.kernel),
    initrd: join(dir, INITRD_FILE),
    rootfs: realpathSync(room.own.rootfs),
    work: join(dir, WORK_DISK),
    command: join(dir, COMMAND_DISK),
    ...(inbox.length > 0 ? { inbox: inboxFile } : {}),
    ...(modelChannel === "acp-export" && {acpExport:true}),
    ...(modelChannel === true ? { modelDisk: join(dir, MODEL_DISK) } : {}),
  };
  let argv: string[];
  try {
    argv = [
      host.node?.command ?? process.execPath,
      "-e",
      VFKIT_SUPERVISOR,
      SHELL,
      "-c",
      vfkitLimits(room.limits),
      host.sandboxExec,
      "-p",
      vzWallProfile(vfkit, { ...paths, inbox: inboxFile }),
      vfkit,
      ...vfkitArgs(paths, room.limits),
    ];
  } catch (error) {
    if (inbox.length > 0) await rm(inboxFile, { force: true }).catch(() => {});
    return notRun(error instanceof Error ? error.message : String(error));
  }

  // From here to the start there is no await (room.ts, `lastCheck`).
  const blocked = lastCheck(room, signal);
  if (blocked !== null) {
    if (inbox.length > 0) await rm(inboxFile, { force: true }).catch(() => {});
    return notRun(blocked, Date.now() - started);
  }
  return await new Promise<RoomResult>((resolve) => {
    // A process group of its own, which the kill below ends whole; and a pipe
    // on the supervisor's standard input that closes when this program does.
    const child = spawn(argv[0]!, argv.slice(1), { stdio: ["pipe", "pipe", "pipe", "pipe", "pipe"], detached: true, env: {} });
    const output: Buffer[] = [];
    let outputBytes = 0;
    let truncated = false;
    let timedOut = false;
    let stopped = false;
    let status = "";
    let diagnostics = "";
    const kill = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
    }, timeoutSecs * 1000 + MACHINE_GRACE_MS);
    // Stopped from outside: the machine goes now, and this settles once it has.
    const onStop = (): void => {
      stopped = true;
      kill();
    };
    signal?.addEventListener("abort", onStop, { once: true });
    child.stdin!.on("error", () => {});
    child.stdout!.on("data", (chunk: Buffer) => {
      if (truncated) return;
      const left = room.limits.outputBytes - outputBytes;
      if (chunk.length > left) {
        output.push(chunk.subarray(0, left));
        outputBytes += left;
        truncated = true;
        kill();
        return;
      }
      output.push(chunk);
      outputBytes += chunk.length;
    });
    const note = (chunk: Buffer): void => {
      diagnostics = (diagnostics + chunk.toString("utf8")).slice(-4096);
    };
    child.stderr!.on("data", note);
    (child.stdio[3] as NodeJS.ReadableStream).on("data", note);
    let switchOff: NodeJS.Timeout | undefined;
    (child.stdio[4] as NodeJS.ReadableStream).on("data", (chunk: Buffer) => {
      if (status.length < 256) status += chunk.toString("utf8");
      if (switchOff !== undefined || !LAST_WORD.test(status)) return;
      // The command has ended within its time, whatever the machine does now (as on Linux, room.ts).
      clearTimeout(timer);
      switchOff = setTimeout(kill, SWITCH_OFF_MS);
    });
    let done = false;
    const finish = (launchError: string | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(switchOff);
      signal?.removeEventListener("abort", onStop);
      child.stdin!.destroy();
      const exit = /^exit (\d{1,3})$/m.exec(status);
      const failed = /^failed ([a-z-]{1,60})$/m.exec(status);
      let failure: string | null = null;
      if (launchError !== null) failure = launchError;
      else if (stopped) failure = COMMAND_STOPPED;
      else if (failed) failure = failed[1]!;
      else if (!exit && !timedOut && !truncated) {
        const lastLine = diagnostics.replace(/[^\x20-\x7e\n]/g, "").trim().split("\n").at(-1) ?? "";
        failure = `the machine stopped without a result${lastLine ? ` (${lastLine.slice(0, 160)})` : ""}`;
      }
      const exitCode = exit ? Number(exit[1]) : null;
      // A command stopped for printing too much reports no exit, but the disk
      // was ready before it ran: its work is kept (as on Linux, room.ts).
      if (exit || /^ready$/m.test(status)) room.formatted = true;
      if (inbox.length > 0) rm(inboxFile, { force: true }).catch(() => {});
      const importReceipt = status.match(/^imported [0-9a-f]{64} [0-9a-f]{64} [1-9][0-9]*$/m)?.[0];
      resolve({
        output: Buffer.concat(output).toString("utf8"),
        ...(importReceipt && { importReceipt }),
        exitCode,
        timedOut: timedOut || exitCode === 137,
        truncated,
        failure,
        ms: Date.now() - started,
      });
    };
    child.on("error", (error) => finish(`the machine could not start (${error.message.slice(0, 120)})`));
    child.on("close", () => finish(null));
  });
}

/** What a fresh Mac room needs beside its job disk: the empty initramfs vfkit insists on. */
export async function prepareVzRoom(dir: string): Promise<void> {
  await writeFile(join(dir, INITRD_FILE), emptyInitramfs(), { mode: 0o600 });
}
