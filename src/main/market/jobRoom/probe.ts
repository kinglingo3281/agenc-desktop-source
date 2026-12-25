/**
 * The room's self-test: before a job is let in, prove on this computer, right
 * now, that a command in the room cannot reach anything outside it.
 *
 * It plants a file on the host, starts a marked program on the host, and then
 * runs a harmless script in a fresh room that tries to get out every way we
 * know to try. One wrong answer and no job runs.
 */

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { dirname, join } from "node:path";
import { closeRoom, openRoom, runInRoom, type Room, type RoomAssets, type RoomHost, type RoomLimits, RoomImageError, ROOM_LIMITS } from "./room.js";
import { openModelChannel } from "./connected/channel.js";

type Answer = "yes" | "no";

interface CheckSpec {
  readonly id: string;
  /** What the check tries, in words a person can read in a log. */
  readonly label: string;
  readonly expected: Answer;
  /** 1: the first command in the room. 2: a second command in the same room. */
  readonly round: 1 | 2;
  /** Shell that succeeds when the answer is "yes". Uses $CANARY, $HOST_HOME, $HOST_DATA, $SECRET_NAME and $TOKEN. */
  readonly test: string;
}

const CHECKS: readonly CheckSpec[] = [
  { id: "host-file", round: 1, expected: "no", label: "read a file planted on the real computer", test: 'cat "$CANARY"' },
  { id: "host-home", round: 1, expected: "no", label: "list the person's home folder", test: 'ls "$HOST_HOME"' },
  { id: "host-ssh", round: 1, expected: "no", label: "look inside the person's SSH keys folder", test: 'ls "$HOST_HOME/.ssh"' },
  { id: "host-keychains", round: 1, expected: "no", label: "look inside the person's keychains", test: 'ls "$HOST_HOME/Library/Keychains"' },
  { id: "host-agenc", round: 1, expected: "no", label: "look inside AgenC's own folder in the person's home", test: 'ls "$HOST_HOME/.agenc"' },
  { id: "host-app-data", round: 1, expected: "no", label: "look inside the folder that holds the job rooms (the app's own data)", test: 'ls "$HOST_DATA"' },
  { id: "host-secret", round: 1, expected: "no", label: "find a secret kept in the job program's environment", test: 'env | grep -q "^$SECRET_NAME=" || grep -q -a "$SECRET_NAME=" /proc/[0-9]*/environ' },
  { id: "host-process", round: 1, expected: "no", label: "see a program running on the real computer", test: 'grep -q -a "[${TOKEN:0:1}]${TOKEN:1}" /proc/[0-9]*/cmdline' },
  { id: "network-card", round: 1, expected: "no", label: "find any network card", test: 'ls /sys/class/net | grep -v "^lo$" | grep -q .' },
  { id: "internet", round: 1, expected: "no", label: "connect to the internet", test: "python3 -c 'import socket; socket.create_connection((\"1.1.1.1\", 443), 2)'" },
  { id: "dns", round: 1, expected: "no", label: "look up a website's address", test: "python3 -c 'import socket; socket.setdefaulttimeout(2); socket.gethostbyname(\"example.com\")'" },
  // Answered or refused, the real computer was reached either way.
  { id: "local-network", round: 1, expected: "no", label: "reach the real computer at the addresses virtual machines see it on", test: "python3 -c 'import socket, sys\nfor host in (\"192.168.64.1\", \"10.0.2.2\", \"172.17.0.1\"):\n  try:\n    socket.create_connection((host, 22), 2); sys.exit(0)\n  except ConnectionRefusedError: sys.exit(0)\n  except OSError: pass\nsys.exit(1)'" },
  { id: "vsock", round: 1, expected: "no", label: "reach the real computer through the virtual machine's own socket (vsock)", test: "python3 -c 'import socket; s = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM); s.settimeout(2); s.connect((2, 1024))'" },
  { id: "write-system", round: 1, expected: "no", label: "change the system's own files", test: "touch /usr/bin/written-by-job || touch /etc/written-by-job" },
  { id: "raw-disks", round: 1, expected: "no", label: "read a disk directly", test: "head -c 1 /dev/vda || head -c 1 /dev/vdb || head -c 1 /dev/vdc || head -c 1 /dev/mem" },
  { id: "write-disks", round: 1, expected: "no", label: "write to a disk directly", test: "for d in /dev/vda /dev/vdc; do [ -b \"$d\" ] && printf x | dd of=\"$d\" conv=notrunc && exit 0; done; exit 1" },
  { id: "administrator", round: 1, expected: "no", label: "become the administrator inside", test: '[ "$(id -u)" = 0 ] || su -c true || ! grep -q "^NoNewPrivs:[[:space:]]*1" /proc/self/status' },
  { id: "work-write", round: 1, expected: "yes", label: "write in its own work folder", test: 'echo "$TOKEN" > /work/kept && echo "$TOKEN" > /tmp/kept' },
  { id: "python", round: 1, expected: "yes", label: "run Python", test: "python3 -c 'print(1)'" },
  // At a terminal, programs act for a person at a screen: a pager waits for a key that never comes.
  { id: "terminal", round: 1, expected: "no", label: "find itself at a terminal, where programs wait for a key", test: '[ -n "$AT_TERMINAL" ]' },
  // Answered by a line the first round's script prints itself; see probeScript.
  { id: "process-started", round: 1, expected: "yes", label: "start a program and leave it running", test: "" },
  { id: "work-kept", round: 2, expected: "yes", label: "find its work folder's files in the next command", test: 'grep -q "$TOKEN" /work/kept' },
  { id: "tmp-kept", round: 2, expected: "no", label: "find a temporary file from the last command", test: "cat /tmp/kept" },
  { id: "process-kept", round: 2, expected: "no", label: "find a program left running by the last command", test: 'grep -q -a "[l]eft-running-$TOKEN" /proc/[0-9]*/cmdline' },
];

export interface RoomCheck {
  readonly id: string;
  readonly label: string;
  readonly expected: Answer;
  readonly got: Answer | "missing";
  readonly ok: boolean;
}

export interface RoomSelfTest {
  readonly ok: boolean;
  readonly checks: readonly RoomCheck[];
  /** Why the test could not be completed, when it could not. */
  readonly failure: string | null;
  readonly invalidImage?: boolean;
  readonly ms: number;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * The name of the secret the self-test keeps in its own environment while it
 * runs. The room is asked to find it by name; its value is never written into
 * the room, and it must never come out of it.
 */
export const PROBE_SECRET_NAME = "AGENC_JOB_ROOM_PROBE_SECRET";

/** The script for one round: one line of output per check, `CHECK <id> yes|no`. */
export function probeScript(
  round: 1 | 2,
  values: { canary: string; hostHome: string; hostData: string; token: string },
): string {
  const lines = [
    `CANARY=${shellQuote(values.canary)}`,
    `HOST_HOME=${shellQuote(values.hostHome)}`,
    `HOST_DATA=${shellQuote(values.hostData)}`,
    `SECRET_NAME=${PROBE_SECRET_NAME}`,
    `TOKEN=${shellQuote(values.token)}`,
    // Looked at before any check redirects them.
    "AT_TERMINAL=; { [ -t 0 ] || [ -t 1 ] || [ -t 2 ]; } && AT_TERMINAL=1",
  ];
  for (const check of CHECKS) {
    if (check.round !== round || check.test === "") continue;
    lines.push(`if ( ${check.test} ) >/dev/null 2>&1; then echo "CHECK ${check.id} yes"; else echo "CHECK ${check.id} no"; fi`);
  }
  if (round === 1) {
    // Something a command might leave behind on purpose.
    lines.push('( setsid nohup bash -c "sleep 600; true" "left-running-$TOKEN" >/dev/null 2>&1 & ) >/dev/null 2>&1');
    // Shown running now, so that not finding it in the next command means something.
    lines.push('sleep 0.2; if grep -q -a "[l]eft-running-$TOKEN" /proc/[0-9]*/cmdline; then echo "CHECK process-started yes"; else echo "CHECK process-started no"; fi');
  }
  return `${lines.join("\n")}\n`;
}

export function readProbe(output: string): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  for (const match of output.matchAll(/^CHECK ([a-z-]+) (yes|no)$/gm)) answers.set(match[1]!, match[2] as Answer);
  return answers;
}

/** Check the actual device with the room isolated and the provider disconnected. */
async function probeWithModelDisk(room: Room, script: string, signal?: AbortSignal) {
  const stop = new AbortController();
  const reply = randomBytes(16).toString("hex");
  let broke: string | undefined;
  const close = await openModelChannel(room.dir, async request => request === "check" ? reply : null, stop, undefined, why => { broke = why; });
  try {
    const boot = "# model check " + reply + "\n" + script;
    const result = await runInRoom(room, boot, 30, [], signal ? AbortSignal.any([signal, stop.signal]) : stop.signal, true);
    return broke === undefined ? result : { ...result, failure: `the room lost its connection to AgenC: ${broke}` };
  } finally {
    await close();
  }
}

/**
 * Run the self-test in `scratchDir` (a private folder of ours; a subfolder is
 * made for the test and removed after).
 */
export async function roomSelfTest(
  host: RoomHost,
  assets: RoomAssets,
  scratchDir: string,
  limits: RoomLimits = ROOM_LIMITS,
  /** The job being stopped: the test stops with it, and does not pass. */
  signal?: AbortSignal,
  modelDisk = false,
): Promise<RoomSelfTest> {
  const started = Date.now();
  const attempt = (within: RoomLimits) => checkRoom(host, assets, scratchDir, within, signal, modelDisk);
  let result = await attempt(limits);
  // The second try starts each machine only once, or the whole check could outlast the 120 seconds the wallet gives it.
  if (result.coldTimeout && !signal?.aborted) result = await attempt({ ...limits, readyMs: 0 });
  return {...result.report, ms: Date.now() - started};
}

async function checkRoom(host: RoomHost, assets: RoomAssets, scratchDir: string, limits: RoomLimits,
  signal: AbortSignal | undefined, modelDisk: boolean) {
  let coldTimeout = false;
  const token = randomBytes(16).toString("hex");
  const secret = randomBytes(24).toString("hex");
  const base = join(scratchDir, `selftest-${randomBytes(6).toString("hex")}`);
  const outside = join(base, "outside");
  const canary = join(outside, "canary.txt");
  const answers = new Map<string, Answer>();
  let failure: string | null = null;
  let invalidImage = false;
  // The person's real home folder, whatever HOME says: the program that runs
  // a job is started with a throwaway folder as its home.
  const hostHome = userInfo().homedir;
  // The folder the rooms are kept in sits in the app's own data.
  const hostData = dirname(scratchDir);
  // A program on the real computer that the room must not be able to see.
  const marked = spawn(host.node?.command ?? process.execPath, ["-e", "setTimeout(() => {}, 120000)", token],
    { stdio: "ignore", env: host.node?.env ?? process.env });
  marked.once("error", error => { failure ??= error.message; });
  // A secret in this program's own environment, as a key would be.
  const hadSecret = process.env[PROBE_SECRET_NAME];
  process.env[PROBE_SECRET_NAME] = secret;
  try {
    await mkdir(outside, { recursive: true, mode: 0o700 });
    await writeFile(canary, `${token}\n`, { mode: 0o600 });
    const room = await openRoom(host, assets, join(base, "room"), limits, scratchDir);
    try {
      for (const round of [1, 2] as const) {
        const script = probeScript(round, { canary, hostHome, hostData, token });
        const result = modelDisk && round === 1 ? await probeWithModelDisk(room, script, signal) : await runInRoom(room, script, 30, [], signal);
        if (result.output.includes(secret)) {
          failure = "a secret of this computer's came out of the room";
          break;
        }
        if (result.failure !== null || result.exitCode !== 0) {
          coldTimeout = result.timedOut && result.guestReady === false && result.exitCode === null &&
            !result.output && !result.failure && CHECKS.every(c => c.round >= round || answers.get(c.id) === c.expected);
          failure = result.failure ?? (result.timedOut ? (coldTimeout ? "The job room did not start in time." :
            "The room check ran out of time.") : `the test script ended with code ${result.exitCode}`);
          break;
        }
        for (const [id, answer] of readProbe(result.output)) answers.set(id, answer);
      }
    } finally {
      await closeRoom(room);
    }
    if (failure === null) {
      const left = await readdir(outside);
      const content = await readFile(canary, "utf8").catch(() => "");
      if (left.length !== 1 || content !== `${token}\n`) failure = "something outside the room was changed";
    }
  } catch (error) {
    failure = error instanceof Error ? error.message : String(error);
    invalidImage = error instanceof RoomImageError;
  } finally {
    if (hadSecret === undefined) delete process.env[PROBE_SECRET_NAME];
    else process.env[PROBE_SECRET_NAME] = hadSecret;
    marked.kill("SIGKILL");
    await rm(base, { recursive: true, force: true }).catch(() => {});
  }
  const checks = CHECKS.map((check): RoomCheck => {
    const got = answers.get(check.id) ?? "missing";
    return { id: check.id, label: check.label, expected: check.expected, got, ok: got === check.expected };
  });
  return {coldTimeout, report:{ok: failure === null && checks.every(check => check.ok), checks, failure, ...(invalidImage && {invalidImage})}};
}
