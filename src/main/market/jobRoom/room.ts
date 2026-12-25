/**
 * A job's room: a throwaway virtual computer that runs one command at a time.
 *
 * A paid job is words a stranger wrote. The published guidance on running
 * such work agrees on three things, and this file is built on them:
 *
 * - Assume the stranger controls the agent. No prompt or filter reliably
 *   stops that ("The Attacker Moves Second", arXiv 2510.09023; Anthropic,
 *   "How we contain Claude", May 2026: a pasted request to steal a
 *   credentials file worked 24 times out of 25).
 * - So the work must have nothing private within reach (Meta, "Agents Rule
 *   of Two": an agent that reads untrusted input and can send an answer out
 *   must have no access to private data).
 * - And code a stranger caused to run belongs in a virtual machine, not only
 *   in a sandbox that shares the host kernel (NVIDIA AI Red Team, "Practical
 *   Security Guidance for Sandboxing Agentic Workflows", Jan 2026).
 *
 * What a command gets: its own Linux kernel, a read-only system image, one
 * disk of its own that lasts for the job, no network card, and no file of the
 * host. The machine is started for the command and powered off after it, so
 * nothing a command starts can outlive it. The virtual machine itself runs
 * inside a second wall (bubblewrap: no network, none of the person's files),
 * so a break-out from the virtual machine does not land in their account.
 *
 * Standard parts only: KVM, QEMU's "microvm" machine (no PCI, no disk
 * controllers, no USB, no display), virtio disks and serial ports. The only
 * thing that crosses from a command to the host is the text it printed and
 * its exit code. The job disk is a file no host program ever opens as a
 * filesystem: it is created empty, formatted inside the machine, and deleted.
 *
 * On a Mac the same room runs on Apple's Virtualization framework, started by
 * vfkit inside a Seatbelt sandbox in place of QEMU inside bubblewrap (vz.ts).
 * Everything else here is shared: the disks, the limits, the system files and
 * their list, and what a command gets back.
 */

import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { accessSync, constants, createReadStream, fstatSync, lstatSync, readFileSync, statSync, type BigIntStats } from "node:fs";
import { chmod, mkdir, mkdtemp, open, readdir, rm, writeFile, type FileHandle } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { jobScratchPrefix } from "./jobOwner.js";
import { MODEL_DISK } from "./connected/channel.js";
import { kernelCommandLine } from "./kernelLine.js";
import { openSharedImage, reclaimSharedImages } from "./sharedImages.js";
import { checkVzHost, cloneFile, findVzHost, prepareVzRoom, runInVz, VFKIT_PIN, vzDiskProblem, type VzHost } from "./vz.js";

/** Why there is no room on this computer, in words for a log. */
export class RoomUnavailable extends Error {
  constructor(readonly reason: string) {
    super(`job room unavailable: ${reason}`);
    this.name = "RoomUnavailable";
  }
}

export class RoomImageError extends RoomUnavailable {
  override name = "RoomImageError";
}

export interface RoomAssets {
  readonly dir: string;
  readonly kernel: string;
  readonly rootfs: string;
  readonly version: number;
  /** What the files must be: this build's pin for them, never the folder's own list. */
  readonly pin: PinnedManifest;
}

/** One file of a system files' list. */
export interface ManifestFile {
  readonly file: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * The system files a build trusts for one kind of computer: an image's own
 * manifest.json, as packaging/job-room/<arch>/manifest.json pins it and the
 * job room's program carries it from the build (pins.ts). Only these fields
 * are trusted; the rest of a list (package, base) is for people.
 */
export interface PinnedManifest {
  readonly version: number;
  readonly arch: "x86_64" | "aarch64";
  readonly kernel: ManifestFile;
  readonly rootfs: ManifestFile;
}

/**
 * The Node that runs the room's own small scripts on this computer. The job program is such a Node itself, so it names
 * none. Desktop is not one, and names the bundled Core's (peerControls.ts).
 */
export interface RoomNode {
  readonly command: string;
  readonly env: NodeJS.ProcessEnv;
}

/** Linux: KVM through QEMU, inside bubblewrap. */
export interface KvmHost {
  readonly kind: "kvm";
  readonly qemu: string;
  /** The second wall around the virtual machine. */
  readonly bwrap: string;
  readonly node?: RoomNode;
}

/** What starts a room's virtual machines on this computer. */
export type RoomHost = KvmHost | VzHost;

/** The kind of computer a room's machine is, as the system files' list names it. */
export function roomArch(host: RoomHost): "x86_64" | "aarch64" {
  return host.kind === "vz" ? host.arch : "x86_64";
}

export interface RoomLimits {
  readonly memoryMb: number;
  readonly cpus: number;
  /** Size of the job's own disk: all the storage a job can ever fill. */
  readonly diskBytes: number;
  /** A command that prints more than this is stopped. */
  readonly outputBytes: number;
  /** Linux: a machine that has not said "ready" after this long is stopped and started once more. 0: no such limit. */
  readonly readyMs: number;
}

export const ROOM_LIMITS: RoomLimits = {
  memoryMb: 2048,
  cpus: 2,
  diskBytes: 2 * 1024 * 1024 * 1024,
  outputBytes: 4 * 1024 * 1024,
  // A machine that hangs in its start is never ready. A healthy one is in a second or so: with six at once on two
  // processors, the slowest was done and gone after 7.8 s.
  readyMs: 12_000,
};

/** A command's text may be this long. */
export const MAX_COMMAND_BYTES = 1024 * 1024;
/** An agent's whole session is one command of its room: two hours at max effort (`jobTime`), and the room's start and end. */
export const MAX_SESSION_SECS = 2 * 3600 + 300;
/** Time allowed on top of a command's own limit for the machine to start and stop. */
const MACHINE_GRACE_MS = 20_000;
/** The guest's last word: the exit code of its command, or why there is none. Then it writes its disk and switches itself off. */
export const LAST_WORD = /^(?:exit \d{1,3}|failed [a-z-]{1,60})$/m;
/** That takes a second or so. Now and then it never ends, like a start that hangs (`readyMs`): then the machine is switched off here. */
export const SWITCH_OFF_MS = 30_000;
const SECTOR = 512;
const MANIFEST_MAX_BYTES = 64 * 1024;
/** Process limits and the disk-ready status were added in image version 3. */
const MIN_ASSET_VERSION = 3;

const QEMU_PLACES = ["/usr/bin/qemu-system-x86_64", "/usr/local/bin/qemu-system-x86_64"] as const;
const BWRAP_PLACES = ["/usr/bin/bwrap", "/usr/local/bin/bwrap"] as const;
const PRLIMIT = "/usr/bin/prlimit";
const WALL_TMP_BYTES = 16 * 1024 * 1024;

/** Whether this bubblewrap can bind a file it is handed open (--ro-bind-fd); asked once. */
const bindsFd = new Map<string, boolean>();
function bindsOpenFiles(bwrap: string): boolean {
  const known = bindsFd.get(bwrap);
  if (known !== undefined) return known;
  const help = spawnSync(bwrap, ["--help"], { encoding: "utf8", timeout: 5000, env: {} });
  const yes = `${help.stdout ?? ""}${help.stderr ?? ""}`.includes("--ro-bind-fd");
  bindsFd.set(bwrap, yes);
  return yes;
}

/** Ubuntu's switch that keeps unprivileged programs from making user namespaces unless an AppArmor profile allows them. */
const APPARMOR_USERNS_SWITCH = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
export const APPARMOR_BLOCKED_ROOM =
  "Ubuntu AppArmor blocked the room's user namespaces. Install or reload AgenC's AppArmor profile, then restart AgenC. The room was not started.";

/**
 * Why bubblewrap could not start the room's namespaces, from what it printed
 * and whether Ubuntu's AppArmor switch is on. Stock Ubuntu 24.04 refuses at
 * the loopback or the uid map (measured with bubblewrap 0.9.0).
 */
export function namespaceFailure(diagnostic: string, appArmorRestricts: boolean): string {
  const appArmor = appArmorRestricts &&
    /loopback:.*Failed RTM_NEW(?:ADDR|LINK):.*Operation not permitted|setting up uid map:.*(?:Permission denied|Operation not permitted)/i.test(diagnostic);
  return appArmor
    ? APPARMOR_BLOCKED_ROOM
    : `the room's namespace sandbox could not start; user namespaces may be blocked or bubblewrap may be incompatible (${diagnostic}). The room was not started.`;
}

/**
 * Why bubblewrap cannot start the namespaces the room's wall uses, or null
 * when it can. It runs in the process that starts rooms, because what
 * AppArmor allows follows the program a process was started as. It runs only
 * `/usr/bin/true`, with nothing of a job's, a read-only root, no environment
 * and a 5 second limit, and there is no way around a refusal. It is asked
 * again every time a room host is looked for: a policy reload, a new limit or
 * another bubblewrap can change the answer.
 */
function namespacesProblem(bwrap: string): string | null {
  const probe = spawnSync(bwrap, [
    "--unshare-all", "--unshare-user", "--disable-userns",
    "--die-with-parent", "--new-session",
    "--ro-bind", "/", "/", "--", "/usr/bin/true",
  ], {
    env: {}, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
    timeout: 5000, killSignal: "SIGKILL", maxBuffer: 4096,
  });
  if (probe.error === undefined && probe.status === 0) return null;
  const diagnostic = String(probe.error?.message ?? probe.stderr ?? "")
    .replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, 240);
  let restricted = false;
  try {
    restricted = readFileSync(APPARMOR_USERNS_SWITCH, "utf8").trim() === "1";
  } catch {
    // No AppArmor here: the probe alone decides.
  }
  return namespaceFailure(diagnostic || String(probe.signal ?? probe.status), restricted);
}

function usable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * What this computer needs to run a room. On Linux: x86-64, hardware
 * virtualization this user may use, QEMU and bubblewrap in their system
 * places, and a bubblewrap that can start the wall's namespaces from this
 * process (on Ubuntu 24.04, only with AgenC's AppArmor profile loaded and
 * the app started after it was). On a Mac: macOS 13 or later, virtual
 * machines allowed, enough memory, sandbox-exec, and vfkit beside the job
 * room's program (`vfkit`, vz.ts). Anything missing means no room, and so no
 * paid work for strangers.
 */
export function findRoomHost(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  places: { readonly vfkit?: string } = {},
): RoomHost {
  if (platform === "darwin") {
    if (places.vfkit === undefined) throw new RoomUnavailable("This build does not include the job room's virtual machine program.");
    return findVzHost(arch, places.vfkit);
  }
  if (platform !== "linux") throw new RoomUnavailable(`not built for ${platform} yet`);
  if (arch !== "x64") throw new RoomUnavailable(`not built for ${arch} yet`);
  try {
    accessSync("/dev/kvm", constants.R_OK | constants.W_OK);
  } catch {
    throw new RoomUnavailable("this user cannot use hardware virtualization (/dev/kvm)");
  }
  const qemu = QEMU_PLACES.find(usable);
  if (qemu === undefined) throw new RoomUnavailable("QEMU is not installed (qemu-system-x86_64)");
  const bwrap = BWRAP_PLACES.find(usable);
  if (bwrap === undefined) throw new RoomUnavailable("bubblewrap is not installed (bwrap)");
  if (!usable(PRLIMIT)) throw new RoomUnavailable("resource limits are not installed (prlimit)");
  if (!bindsOpenFiles(bwrap)) throw new RoomUnavailable("bubblewrap is too old (it needs --ro-bind-fd, version 0.5 or later)");
  const namespaces = namespacesProblem(bwrap);
  if (namespaces !== null) throw new RoomUnavailable(namespaces);
  return { kind: "kvm", qemu, bwrap };
}

/**
 * This computer's room host, ready to use: found as `findRoomHost` finds it
 * and, on a Mac, with vfkit checked byte for byte against its pin.
 */
export async function readyRoomHost(places: { readonly vfkit?: string; readonly node?: RoomNode } = {}): Promise<RoomHost> {
  const host = findRoomHost(process.platform, process.arch, places);
  if (host.kind === "vz") await checkVzHost(host);
  return places.node === undefined ? host : { ...host, node: places.node };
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

function manifestFile(value: unknown, what: string): ManifestFile {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  const { file, bytes, sha256 } = record;
  if (
    typeof file !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(file) ||
    typeof bytes !== "number" ||
    !Number.isSafeInteger(bytes) ||
    bytes <= 0 ||
    typeof sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(sha256)
  ) {
    throw new RoomImageError(`the system files' list does not describe the ${what}`);
  }
  return { file, bytes, sha256 };
}

/** A list's trust fields, or RoomUnavailable when it is not exactly a list of system files. */
export function readPin(value: unknown, arch: "x86_64" | "aarch64"): PinnedManifest {
  const record = typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
  if (record.arch !== arch || typeof record.version !== "number") {
    throw new RoomImageError("the system files are for another kind of computer");
  }
  if (!Number.isSafeInteger(record.version) || record.version < MIN_ASSET_VERSION) {
    throw new RoomImageError(`the system files need an update (version ${MIN_ASSET_VERSION} or newer)`);
  }
  return { version: record.version, arch, kernel: manifestFile(record.kernel, "kernel"), rootfs: manifestFile(record.rootfs, "system image") };
}

function sameFile(a: ManifestFile, b: ManifestFile): boolean {
  return a.file === b.file && a.bytes === b.bytes && a.sha256 === b.sha256;
}

/**
 * The kernel and system image a room boots from: the files `pin` names, in
 * `dir`. The folder's own manifest.json only says what it holds; when it says
 * anything other than the pin, the folder is not used. Each file is checked
 * here by its size; its checksum is checked on the copy that boots
 * (`openRoom`).
 */
export function inspectRoomAssets(dir: string, arch: "x86_64" | "aarch64", pin: PinnedManifest | undefined): RoomAssets {
  if (!isAbsolute(dir)) throw new RoomImageError("the system files' folder is not an absolute path");
  if (pin === undefined) throw new RoomImageError("this copy of AgenC trusts no system files for this kind of computer");
  const trusted = readPin(pin, arch);
  let listed: PinnedManifest;
  try {
    const file = join(dir, "manifest.json");
    if (statSync(file).size > MANIFEST_MAX_BYTES) throw new Error("too large");
    listed = readPin(JSON.parse(readFileSync(file, "utf8")), arch);
  } catch (error) {
    if (error instanceof RoomUnavailable) throw error;
    throw new RoomImageError(`no system files in ${dir}`);
  }
  if (listed.version !== trusted.version || !sameFile(listed.kernel, trusted.kernel) || !sameFile(listed.rootfs, trusted.rootfs)) {
    throw new RoomImageError("the system files are not the ones this copy of AgenC trusts");
  }
  for (const [entry, what] of [[trusted.kernel, "kernel"], [trusted.rootfs, "system image"]] as const) {
    let info;
    try {
      info = lstatSync(join(dir, entry.file));
    } catch {
      throw new RoomImageError(`the ${what} is missing`);
    }
    if (!info.isFile() || info.size !== entry.bytes) throw new RoomImageError(`the ${what} is not the listed file`);
  }
  return { dir, kernel: trusted.kernel.file, rootfs: trusted.rootfs.file, version: trusted.version, pin: trusted };
}

export async function loadRoomAssets(dir: string, arch: "x86_64" | "aarch64", pin: PinnedManifest | undefined): Promise<RoomAssets> {
  return inspectRoomAssets(dir, arch, pin);
}

/**
 * The little disk a command arrives on: one sector saying how long the
 * command is and how long it may run, with random numbers from this computer
 * on its second line (a machine with no random source of its own would wait
 * for its first ones), then the command itself. The command is data from
 * first byte to last: it is never part of a host command line.
 */
export function commandImage(command: string, timeoutSecs: number, format: boolean, seed: Buffer = randomBytes(64)): Buffer {
  const body = Buffer.from(command, "utf8");
  if (body.length === 0) throw new RangeError("the command is empty");
  if (body.length > MAX_COMMAND_BYTES) throw new RangeError("the command is too long");
  if (!Number.isSafeInteger(timeoutSecs) || timeoutSecs < 1 || timeoutSecs > MAX_SESSION_SECS) {
    throw new RangeError("the time limit is out of range");
  }
  if (seed.length !== 64) throw new RangeError("the random numbers are not 64 bytes");
  const header = Buffer.alloc(SECTOR);
  header.write(`JOBROOM1 ${body.length} ${timeoutSecs}${format ? " format" : ""}\nSEED ${seed.toString("hex")}\n`, "ascii");
  const padding = (SECTOR - (body.length % SECTOR)) % SECTOR;
  return Buffer.concat([header, body, Buffer.alloc(padding)]);
}

/** A file handed into the room for a command. */
export interface RoomFile {
  /** A plain name: letters, digits, dots, dashes and underscores. */
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** A command is handed at most this many files, of at most this much in all. */
export const MAX_INBOX_FILES = 16;
export const MAX_INBOX_BYTES = 64 * 1024 * 1024;
const INBOX_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The read-only disk that carries files into the room (a picture the agent
 * asked for, on its way to the work folder): one sector saying how many
 * files, then for each file one sector with its name and size, and the file,
 * padded to whole sectors. The room's first program unpacks it
 * (guest/inbox.py). The bytes are never opened on this side.
 */
export function inboxImage(files: readonly RoomFile[]): Buffer {
  if (files.length === 0 || files.length > MAX_INBOX_FILES) throw new RangeError("too many or no files to hand in");
  const parts: Buffer[] = [];
  const sector = (text: string): Buffer => {
    const buffer = Buffer.alloc(SECTOR);
    buffer.write(text, "ascii");
    return buffer;
  };
  parts.push(sector(`JOBINBOX1 ${files.length}\n`));
  let total = 0;
  const seen = new Set<string>();
  for (const file of files) {
    if (!INBOX_NAME.test(file.name) || seen.has(file.name)) throw new RangeError("a handed-in file needs a plain name of its own");
    if (file.bytes.length === 0) throw new RangeError("a handed-in file is empty");
    total += file.bytes.length;
    if (total > MAX_INBOX_BYTES) throw new RangeError("the handed-in files are too large");
    seen.add(file.name);
    parts.push(sector(`${file.name} ${file.bytes.length}\n`), Buffer.from(file.bytes));
    const padding = (SECTOR - (file.bytes.length % SECTOR)) % SECTOR;
    if (padding > 0) parts.push(Buffer.alloc(padding));
  }
  return Buffer.concat(parts);
}

/**
 * What a command's read-only inbox disk carries: handed-in files, packed here
 * (`inboxImage`), or a disk the trusted host already made whole, such as B's
 * private input disk (`JOBPRIVATE1`, jobExchange.ts `privateRoomInbox`). That
 * disk goes to the machine byte for byte: its manifest section is what the
 * guest's privileged importer verifies and reports on the status channel.
 */
export type RoomInbox = readonly RoomFile[] | { readonly image: Uint8Array };

/** The inbox disk's bytes, or null for a command with no inbox. */
export function inboxDisk(inbox: RoomInbox): Buffer | null {
  if (Array.isArray(inbox)) return inbox.length > 0 ? inboxImage(inbox) : null;
  const image = Buffer.from((inbox as { readonly image: Uint8Array }).image);
  const head = image.subarray(0, SECTOR).toString("latin1");
  if (image.length < 2 * SECTOR || image.length % SECTOR !== 0 || image.length > MAX_INBOX_BYTES + 64 * SECTOR ||
      !/^JOBPRIVATE1 [1-9][0-9]* [1-9][0-9]*\n/.test(head)) throw new RangeError("the private input disk is not one the host made");
  return image;
}

/** QEMU reads a comma in an option value as a separator unless it is doubled. */
function optionValue(value: string): string {
  return value.replaceAll(",", ",,");
}

/**
 * The virtual machine, in full. Everything it has is on this list: nothing
 * is left to QEMU's defaults (`-nodefaults`, `-no-user-config`).
 *
 * Every disk is named `format=raw`: a guest can write any bytes to its own
 * disk, and a QEMU left to guess a format from those bytes could be told to
 * open another host file as a "backing file".
 */
export function qemuArgs(paths: {
  readonly kernel: string;
  readonly rootfs: string;
  readonly work: string;
  readonly command: string;
  /** Files handed in for this command, when there are any. */
  readonly inbox?: string;
}, limits: RoomLimits, modelChannel: AgentBoot = false): string[] {
  const drive = (id: string, file: string, readOnly: boolean): string =>
    `id=${id},file=${optionValue(file)},format=raw,if=none${readOnly ? ",readonly=on" : ",cache=unsafe"}`;
  return [
    // The kernel's own interrupt controller, for every disk. By default this machine type has one of QEMU's: that one
    // answers the guest without its lock, so it now and then forgets a disk's interrupt, and the machine sleeps for good.
    "-M", "microvm,accel=kvm,kernel-irqchip=on,ioapic2=off,rtc=on,pit=off,pic=off,isa-serial=on",
    "-cpu", "host",
    "-smp", String(limits.cpus),
    "-m", String(limits.memoryMb),
    "-nodefaults", "-no-user-config", "-nographic", "-no-reboot",
    "-kernel", paths.kernel,
    "-append", kernelCommandLine("ttyS0", !!modelChannel),
    // Three channels, each an already-open socket handed down by the program
    // that starts the machine (1: what the command prints, 2: the kernel's own
    // messages, 3: the exit code). Nothing is opened by name.
    "-chardev", "socket,id=klog,fd=2", "-serial", "chardev:klog",
    "-drive", drive("root", paths.rootfs, true), "-device", "virtio-blk-device,drive=root,serial=jobroot",
    "-drive", drive("work", paths.work, false), "-device", "virtio-blk-device,drive=work,serial=jobwork",
    "-drive", drive("cmd", paths.command, true), "-device", "virtio-blk-device,drive=cmd,serial=jobcmd",
    ...(paths.inbox !== undefined
      ? ["-drive", drive("inbox", paths.inbox, true), "-device", "virtio-blk-device,drive=inbox,serial=jobinbox"]
      : []),
    ...(modelChannel === true ? ["-drive", `id=model,file=/job/${MODEL_DISK},format=raw,if=none,cache=none`,
      "-device", "virtio-blk-device,drive=model,serial=jobmodel"] : []),
    "-device", "virtio-serial-device",
    "-chardev", "socket,id=out,fd=1", "-device", "virtserialport,chardev=out,name=out",
    "-chardev", "socket,id=st,fd=3", "-device", "virtserialport,chardev=st,name=status",
    "-sandbox", "on,obsolete=deny,elevateprivileges=deny,spawn=deny,resourcecontrol=deny",
  ];
}

/**
 * The second wall: the virtual machine's own program (QEMU) runs with no
 * network, no view of the person's files, and no host file writable but the
 * job's disk. A flaw in QEMU or in the kernel's virtualization would have to be
 * followed by a second one in this to reach anything.
 */
export function wallArgs(host: KvmHost, jobDir: string, mergedUsr: boolean, limits: RoomLimits = ROOM_LIMITS, modelChannel: AgentBoot = false): string[] {
  const addressBytes = (limits.memoryMb * 2 + 1024) * 1024 * 1024;
  const system = mergedUsr
    ? ["--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/bin", "/bin"]
    : ["--ro-bind", "/lib", "/lib", "--ro-bind-try", "/lib64", "/lib64", "--ro-bind", "/bin", "/bin"];
  return [
    host.bwrap,
    "--unshare-all", "--unshare-user", "--disable-userns", "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr", ...system,
    "--proc", "/proc", "--dev", "/dev", "--dev-bind", "/dev/kvm", "/dev/kvm",
    "--size", String(WALL_TMP_BYTES), "--tmpfs", "/tmp",
    "--size", String(WALL_TMP_BYTES), "--tmpfs", "/dev/shm",
    "--remount-ro", "/dev",
    // The room's folder: the job's disk and the disks a command arrives on.
    "--ro-bind", jobDir, "/job",
    "--bind", join(jobDir, WORK_DISK), `/job/${WORK_DISK}`,
    ...(modelChannel === true ? ["--bind", join(jobDir, MODEL_DISK), `/job/${MODEL_DISK}`] : []),
    // The kernel and the system image as the room checked them: the files it
    // holds open on descriptors 4 and 5, not whatever their names lead to now.
    "--ro-bind-fd", "4", WALL_KERNEL,
    "--ro-bind-fd", "5", WALL_ROOTFS,
    "--remount-ro", "/",
    "--chdir", "/job",
    "--clearenv", "--setenv", "PATH", "/usr/bin:/bin",
    "--",
    // These are hard limits too. A compromised QEMU cannot grow the disk,
    // allocate unbounded host memory or leave a core dump. Allow headroom
    // above guest RAM for QEMU's own mappings and device bookkeeping.
    PRLIMIT, `--fsize=${limits.diskBytes}:${limits.diskBytes}`,
    `--as=${addressBytes}:${addressBytes}`,
    "--core=0:0", "--",
    host.qemu,
  ];
}

function isMergedUsr(): boolean {
  try {
    return lstatSync("/lib").isSymbolicLink() && lstatSync("/bin").isSymbolicLink();
  } catch {
    return false;
  }
}

export interface Room {
  privateInput?: import("./roomHooks.js").PrivateRoomInput;
  readonly host: RoomHost;
  readonly assets: RoomAssets;
  /** The job's folder on the host: the job's disk and, on a Mac, the room's own clones of what it boots. */
  readonly dir: string;
  readonly limits: RoomLimits;
  /** The job's disk is formatted by the first command that gets as far as running. */
  formatted: boolean;
  /** What the room boots, checked where it is used (`ownCopies`). */
  readonly own: OwnFiles;
}

/** A file's identity on the disk: the same file, never touched since it was checked. */
export interface FileIdentity {
  readonly path: string;
  readonly dev: bigint;
  readonly ino: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

export interface OwnFiles {
  /** Where the machine finds them: in the room's folder on a Mac, inside the wall on Linux. */
  readonly kernel: string;
  readonly rootfs: string;
  /** On a Mac: the room's own vfkit. */
  readonly vfkit?: string;
  /** On Linux: the checked files, held open, kernel first; the wall is handed these very files. */
  readonly held?: readonly FileHandle[];
  /** On Linux: the room's marks beside those files, which other rooms share (sharedImages.ts). */
  readonly marks?: readonly string[];
  readonly identities: readonly FileIdentity[];
}

export interface RoomResult {
  /** The guest supervisor reported that it started this boot. */
  readonly guestReady?: boolean;
  readonly importReceipt?: string;
  /** What the command printed (standard output and errors together). */
  readonly output: string;
  /** Null when the machine did not report one. */
  readonly exitCode: number | null;
  readonly timedOut: boolean;
  /** The command printed more than the limit and was stopped. */
  readonly truncated: boolean;
  /** Why the machine itself failed, when it did. */
  readonly failure: string | null;
  readonly ms: number;
}

const WORK_DISK = "work.img";
const COMMAND_DISK = "cmd.bin";
const INBOX_DISK = "inbox.bin";
/** A Mac room's own clones, under names no list can choose. */
export const OWN_KERNEL = "kernel.bin";
export const OWN_ROOTFS = "system.img";
export const OWN_VFKIT = "vfkit";

async function emptyDir(dir: string): Promise<void> {
  for (const name of await readdir(dir)) await rm(join(dir, name), { recursive: true, force: true });
}

function identityOf(path: string, info: BigIntStats): FileIdentity {
  return { path, dev: info.dev, ino: info.ino, size: info.size, mtimeNs: info.mtimeNs, ctimeNs: info.ctimeNs };
}

export function sameIdentity(a: FileIdentity, info: BigIntStats): boolean {
  return a.dev === info.dev && a.ino === info.ino && a.size === info.size && a.mtimeNs === info.mtimeNs && a.ctimeNs === info.ctimeNs;
}

/** Check one file through one open handle against its pin; its identity, or RoomUnavailable. */
export async function checkedThrough(handle: FileHandle, path: string, pin: { readonly bytes: number; readonly sha256: string }, what: string): Promise<FileIdentity> {
  const before = await handle.stat({ bigint: true });
  const hash = createHash("sha256");
  const listed = before.isFile() && before.size === BigInt(pin.bytes);
  if (listed) for await (const chunk of handle.createReadStream({ autoClose: false, start: 0 })) hash.update(chunk as Buffer);
  const after = await handle.stat({ bigint: true });
  const identity = identityOf(path, before);
  if (!listed || hash.digest("hex") !== pin.sha256 || !sameIdentity(identity, after)) {
    throw new RoomImageError(`the ${what} is not the one this copy of AgenC trusts`);
  }
  return identity;
}

/** Inside the Linux wall: where the held kernel and system image are bound. */
export const WALL_KERNEL = "/room/kernel";
export const WALL_ROOTFS = "/room/system.img";

/**
 * What the room boots, checked against this build's pin where it will be
 * used, and kept from changing after:
 *
 * - On a Mac, a clone of the kernel, the system image and vfkit in the room's
 *   private folder, which on APFS writes nothing (`cloneFile`), each checked
 *   there through one open file. vfkit and Apple's machine process open them
 *   by name, so the room's folder is what they are given.
 * - On Linux, the one private copy of the kernel and of the system image that
 *   the rooms share (`openSharedImage`). Each room checks them through
 *   descriptors of its own and keeps those open. Bubblewrap binds them with
 *   `--ro-bind-fd`.
 *
 * Either way the identity is kept, and a file changed after its check stops
 * the next command (`ownFilesProblem`).
 */
async function ownCopies(host: RoomHost, assets: RoomAssets, dir: string, rooms: string): Promise<OwnFiles> {
  const system = [
    { from: join(assets.dir, assets.pin.kernel.file), to: join(dir, OWN_KERNEL), pin: assets.pin.kernel, what: "kernel", mode: 0o600 },
    { from: join(assets.dir, assets.pin.rootfs.file), to: join(dir, OWN_ROOTFS), pin: assets.pin.rootfs, what: "system image", mode: 0o600 },
  ];
  const identities: FileIdentity[] = [];
  const vfkit = host.kind === "vz" ? [{from:host.vfkit,to:join(dir,OWN_VFKIT),
    pin:{file:OWN_VFKIT,...VFKIT_PIN},what:"virtual machine program",mode:0o700}] : [];
  const held: FileHandle[] = [];
  const marks: string[] = [];
  try {
    for (const file of [...system,...vfkit]) {
      if (host.kind === "kvm") {
        const shared = await openSharedImage(rooms, file);
        held.push(shared.handle);
        marks.push(shared.mark);
        identities.push(shared.identity);
        continue;
      }
      try {
        await cloneFile(file.from,file.to,file.mode);
      } catch { throw new RoomUnavailable(`the ${file.what} could not be copied into the room`); }
      const handle=await open(file.to,constants.O_RDONLY | constants.O_NOFOLLOW);
      held.push(handle);
      const identity=await checkedThrough(handle,file.to,file.pin,file.what);
      if (!sameIdentity(identity,lstatSync(file.to,{bigint:true})))
        throw new RoomImageError(`the ${file.what} is not the one this copy of AgenC trusts`);
      identities.push(identity);
    }
    if (host.kind === "kvm") return {kernel:WALL_KERNEL,rootfs:WALL_ROOTFS,held:held.splice(0),marks:marks.splice(0),identities};
    return {kernel:join(dir,OWN_KERNEL),rootfs:join(dir,OWN_ROOTFS),vfkit:join(dir,OWN_VFKIT),identities};
  } finally {
    for (const handle of held) await handle.close();
    for (const mark of marks) await rm(mark,{recursive:true,force:true});
  }
}

/**
 * The last word before a machine starts: asked to stop, or the room's own
 * files no longer the ones it checked. Called with no pause (no await) between
 * it and the start, and the stop is listened for from that same moment, so
 * nothing that happens while a command is being prepared slips past.
 *
 * What it does not do: a program of the person's own that rewrites a checked
 * file in place after this moment is not caught before the machine reads it.
 * The room is built against a stranger's job, not against the person's own
 * programs, which can change the app itself (docs/market-job-room.md).
 */
export function lastCheck(room: Room, signal: AbortSignal | undefined): string | null {
  if (signal?.aborted) return COMMAND_STOPPED;
  return ownFilesProblem(room);
}

/** Why the files the room boots are not the ones it checked, or null when they are. */
export function ownFilesProblem(room: Room): string | null {
  for (const [index, identity] of room.own.identities.entries()) {
    let info: BigIntStats;
    try {
      // Held open (Linux): the open file itself. Cloned (Mac): the clone by its name.
      const handle = room.own.held?.[index];
      info = handle !== undefined ? fstatSync(handle.fd, { bigint: true }) : lstatSync(identity.path, { bigint: true });
    } catch {
      return "the room's own system files are gone";
    }
    if (!info.isFile() || !sameIdentity(identity, info)) return "the room's own system files changed after they were checked";
  }
  return null;
}

/** A fresh room: an empty folder with an empty disk in it. */
export async function openRoom(
  host: RoomHost,
  assets: RoomAssets,
  dir: string,
  limits: RoomLimits = ROOM_LIMITS,
  /** The jobs' folder, where Linux rooms share their system files. Named when `dir` is not right in it. */
  rooms: string = dirname(dir),
): Promise<Room> {
  if (!isAbsolute(dir)) throw new RangeError("a room needs an absolute folder");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700);
  await emptyDir(dir);
  if (host.kind === "vz") {
    const problem = vzDiskProblem(dir, limits.diskBytes);
    if (problem !== null) throw new RoomUnavailable(problem);
  }
  const disk = await open(join(dir, WORK_DISK), "wx", 0o600);
  try {
    // Sparse: it takes space on the host only as the job writes to it.
    await disk.truncate(limits.diskBytes);
  } finally {
    await disk.close();
  }
  const own = await ownCopies(host, assets, dir, rooms);
  if (host.kind === "vz") await prepareVzRoom(dir);
  else reclaimSharedImages(rooms);
  return { host, assets, dir, limits, formatted: false, own };
}

/** The agent folder holds settings. Every execution owns a separate sibling. */
export async function openJobRoom(host: RoomHost, assets: RoomAssets, agentDir: string): Promise<Room> {
  await mkdir(agentDir, { recursive: true, mode: 0o700 });
  const scratch = await mkdtemp(jobScratchPrefix(agentDir));
  try {
    return await openRoom(host, assets, scratch);
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
}

export async function closeJobRoom(room: Room): Promise<void> {
  await closeRoom(room);
  await rm(room.dir, { recursive: true, force: true });
}

/** Throw the room away: the job's disk and everything on it. */
export async function closeRoom(room: Room): Promise<void> {
  for (const handle of room.own.held ?? []) await handle.close().catch(() => {});
  for (const mark of room.own.marks ?? []) await rm(mark, { recursive: true, force: true }).catch(() => {});
  await emptyDir(room.dir).catch(() => {});
}

/** What a command gets back when it never started, or was stopped from outside. */
export function notRun(failure: string, ms = 0): RoomResult {
  return { output: "", exitCode: null, timedOut: false, truncated: false, failure, ms };
}

/** Why a command was stopped from outside (`signal`, the job being stopped). */
export const COMMAND_STOPPED = "the command was stopped from outside the room";

// A file export uses the pinned agent launcher with its model disk detached.
export type AgentBoot = boolean | "acp-export";

/**
 * Run one command in the room and wait for it. Commands of one room must not
 * overlap: they share the job's disk. `inbox` files are put in the room's
 * /work/pictures before the command starts. When `signal` aborts, the machine
 * is stopped at once; the promise settles only after its program has ended.
 */
export async function runInRoom(
  room: Room,
  command: string,
  timeoutSecs: number,
  inbox: readonly RoomFile[] = [],
  signal?: AbortSignal,
  modelChannel: AgentBoot = false,
): Promise<RoomResult> {
  if (signal?.aborted) return notRun(COMMAND_STOPPED);
  if (room.privateInput) {
    if (inbox.length || modelChannel) return notRun("Separate private and service inputs are required for this room image.");
    // B's host-made private disk, byte for byte: the guest verifies its manifest section.
    const result = await runCommand(room, command, timeoutSecs, { image: room.privateInput.image }, signal);
    const { expected } = room.privateInput;
    if (result.importReceipt !== `imported ${expected.room} ${expected.manifest} ${expected.version}`)
      return notRun("The room did not verify this job's private input manifest.");
    await room.privateInput.acknowledge(result.importReceipt);
    return result;
  }
  return runCommand(room, command, timeoutSecs, inbox, signal, modelChannel);
}

async function runCommand(room: Room, command: string, timeoutSecs: number, given: RoomInbox, signal?: AbortSignal, modelChannel: AgentBoot = false): Promise<RoomResult> {
  if (room.host.kind === "vz") return await runInVz(room, command, timeoutSecs, given, signal, modelChannel);
  const host = room.host;
  const started = Date.now();
  const disk = inboxDisk(given);
  // Only whether there is an inbox disk matters below.
  const inbox = disk === null ? [] : [disk];
  await writeFile(join(room.dir, COMMAND_DISK), commandImage(command, timeoutSecs, !room.formatted), { mode: 0o600 });
  const inboxFile = join(room.dir, INBOX_DISK);
  if (disk !== null) await writeFile(inboxFile, disk, { mode: 0o600 });

  const argv = [
    ...wallArgs(host, room.dir, isMergedUsr(), room.limits, modelChannel),
    ...qemuArgs(
      {
        kernel: room.own.kernel,
        rootfs: room.own.rootfs,
        work: `/job/${WORK_DISK}`,
        command: `/job/${COMMAND_DISK}`,
        ...(inbox.length > 0 ? { inbox: `/job/${INBOX_DISK}` } : {}),
      },
      room.limits, modelChannel,
    ),
  ];

  const run = (readyMs: number) => runMachine(room, argv, started, timeoutSecs * 1000 + MACHINE_GRACE_MS, readyMs, signal);
  try {
    const result = await run(room.limits.readyMs);
    // Stopped before "ready", so nothing of the command has run: the same disks are started once more.
    const neverReady = result.timedOut && !result.guestReady && result.failure === null;
    return neverReady && room.limits.readyMs > 0 ? await run(0) : result;
  } finally {
    if (inbox.length > 0) await rm(inboxFile, { force: true }).catch(() => {});
  }
}

/** Start the machine once and wait until it has ended. With `readyMs`, one that has said nothing by then is stopped. */
async function runMachine(room: Room, argv: readonly string[], started: number, limitMs: number, readyMs: number, signal?: AbortSignal): Promise<RoomResult> {
  // From here to the start there is no await (see `lastCheck`).
  const blocked = lastCheck(room, signal);
  if (blocked !== null) return notRun(blocked, Date.now() - started);
  return await new Promise<RoomResult>((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      // 4 and 5: the checked kernel and system image, held open, which the wall binds in.
      stdio: ["ignore", "pipe", "pipe", "pipe", ...(room.own.held ?? []).map((handle) => handle.fd)],
      detached: true,
      env: {},
    });
    const output: Buffer[] = [];
    let outputBytes = 0;
    let truncated = false;
    let timedOut = false;
    let status = "";
    let diagnostics = "";
    const kill = (): void => {
      try {
        if (child.pid !== undefined) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const outOfTime = (): void => {
      timedOut = true;
      kill();
    };
    const timer = setTimeout(outOfTime, limitMs);
    // A timer can come before what the guest has already said is read. This looks after that.
    let look: NodeJS.Immediate | undefined;
    const readyTimer = readyMs > 0 ? setTimeout(() => {
      look = setImmediate(() => { if (status === "") outOfTime(); });
    }, readyMs) : undefined;
    // Stopped from outside: the machine goes now, and this settles once it has.
    let stopped = false;
    const onStop = (): void => {
      stopped = true;
      kill();
    };
    signal?.addEventListener("abort", onStop, { once: true });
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
    child.stderr!.on("data", (chunk: Buffer) => {
      diagnostics = (diagnostics + chunk.toString("utf8")).slice(-4096);
    });
    let switchOff: NodeJS.Timeout | undefined;
    (child.stdio[3] as NodeJS.ReadableStream).on("data", (chunk: Buffer) => {
      if (status.length < 256) status += chunk.toString("utf8");
      if (switchOff !== undefined || !LAST_WORD.test(status)) return;
      // The command has ended within its time, whatever the machine does now.
      clearTimeout(timer);
      switchOff = setTimeout(kill, SWITCH_OFF_MS);
    });
    const finish = (launchError: string | null): void => {
      clearTimeout(timer);
      clearTimeout(switchOff);
      clearTimeout(readyTimer);
      clearImmediate(look);
      signal?.removeEventListener("abort", onStop);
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
      // A command can be killed for excess output before it reports an exit.
      // Formatting succeeded before it ran; never erase its work on the next
      // command. Only the guest supervisor can write this status channel.
      const guestReady = !!exit || /^ready$/m.test(status);
      if (guestReady) room.formatted = true;
      const importReceipt = status.match(/^imported [0-9a-f]{64} [0-9a-f]{64} [1-9][0-9]*$/m)?.[0];
      resolve({
        output: Buffer.concat(output).toString("utf8"),
        ...(importReceipt && { importReceipt }),
        exitCode,
        // `timeout` inside the machine reports 137 when it had to stop the command.
        guestReady, timedOut: timedOut || exitCode === 137,
        truncated,
        failure,
        ms: Date.now() - started,
      });
    };
    child.on("error", (error) => finish(`the machine could not start (${error.message.slice(0, 120)})`));
    child.on("close", () => finish(null));
  });
}

/** A name for a throwaway folder that nothing can guess. */
export function randomName(prefix: string): string {
  return `${prefix}-${randomBytes(9).toString("hex")}`;
}
