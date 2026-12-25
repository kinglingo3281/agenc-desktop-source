/**
 * A machine that never gets ready (room.ts, `readyMs`), and one that never switches itself off (`SWITCH_OFF_MS`). A shell
 * script stands in for bubblewrap and the machine inside it: it holds the
 * room's channels and says only what a test has it say. The limits run on a
 * clock the test turns, so nothing waits for them or depends on how busy this
 * computer is.
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeRoom, COMMAND_STOPPED, openRoom, ROOM_LIMITS, runInRoom, SWITCH_OFF_MS, type Room } from "./room.js";
import { SHARED_IMAGES } from "./sharedImages.js";

const READY_MS = ROOM_LIMITS.readyMs;
const SILENT = "exec sleep 600";
const ANSWERS = 'echo ready >&3; echo hello; echo "exit 0" >&3';
const done = { output: "hello\n", exitCode: 0, guestReady: true, timedOut: false, failure: null };

/** Wait for a file the stand-in leaves, without the clock the test turns. */
async function left(file: string): Promise<void> {
  while (!existsSync(file)) await new Promise((next) => setImmediate(next));
}

let base: string;
const open: { room: Room; stop: () => void }[] = [];
beforeAll(() => { base = mkdtempSync(join(tmpdir(), "agenc-room-ready-")); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });
beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }); });
afterEach(async () => {
  vi.useRealTimers();
  for (const { room, stop } of open.splice(0)) {
    stop();
    await closeRoom(room);
  }
});

/** A room whose machine does the next of `acts` each time it is started, after leaving what it was given in a folder of its own. */
async function roomWith(acts: readonly string[], readyMs = READY_MS) {
  const here = mkdtempSync(join(base, "computer-"));
  const assets = join(here, "assets");
  mkdirSync(assets);
  const listed = (file: string) => {
    writeFileSync(join(assets, file), file);
    return { file, bytes: file.length, sha256: createHash("sha256").update(file).digest("hex") };
  };
  const pin = { version: 3, arch: "x86_64" as const, kernel: listed("vmlinuz"), rootfs: listed("rootfs.squashfs") };
  const bwrap = join(here, "machine");
  writeFileSync(bwrap, `#!/bin/sh
PATH=/usr/bin:/bin; here='${here}'; n=1
while [ -d "$here/$n" ]; do n=$((n + 1)); done
mkdir "$here/$n"; cp "$here/room/"*.bin "$here/$n/"
# Two machines on one disk would ruin it.
if [ $n -gt 1 ] && kill -0 "$(cat "$here/$((n - 1))/pid")" 2>/dev/null; then touch "$here/overlap"; fi
echo $$ > "$here/$n/new"; mv "$here/$n/new" "$here/$n/pid"
case $n in
${acts.map((act, index) => `${index + 1}) ${act} ;;`).join("\n")}
esac
`, { mode: 0o700 });
  const room = await openRoom({ kind: "kvm", qemu: "/usr/bin/qemu-system-x86_64", bwrap },
    { dir: assets, kernel: "vmlinuz", rootfs: "rootfs.squashfs", version: 3, pin }, join(here, "room"),
    { ...ROOM_LIMITS, diskBytes: 1024 * 1024, readyMs });
  const pid = (start: number) => Number(readFileSync(join(here, String(start), "pid"), "utf8"));
  const starts = () => readdirSync(here).filter((name) => /^\d+$/.test(name)).length;
  const running = (start: number) => { try { return process.kill(pid(start), 0); } catch { return false; } };
  // A test that fails leaves no machine behind.
  open.push({ room, stop: () => { for (let start = starts(); start > 0; start--) if (running(start)) process.kill(-pid(start), "SIGKILL"); } });
  return { room, here, starts, running, started: (start: number) => left(join(here, String(start), "pid")) };
}

describe("a machine that never gets ready", () => {
  it("is started once more from the same disks, and its command's answer comes back once", async () => {
    const { room, here, started, starts } = await roomWith([SILENT, ANSWERS, SILENT, ANSWERS]);
    for (const [first, formatted] of [[1, false], [3, true]] as const) {
      expect(room.formatted).toBe(formatted);
      const result = runInRoom(room, "echo hello", 5, [{ name: "picture-1.png", bytes: Buffer.from("a picture") }]);
      await started(first);
      vi.advanceTimersByTime(READY_MS);
      expect(await result).toMatchObject(done);
      const [before, after] = [first, first + 1].map((start) =>
        ["cmd.bin", "inbox.bin"].map((file) => readFileSync(join(here, String(start), file), "latin1")));
      expect(after).toEqual(before);
      // A disk nothing was ever ready on is still to be formatted. One with the job's files on it never is.
      expect(before![0]!.split("\n")[0]).toBe(formatted ? "JOBROOM1 10 5" : "JOBROOM1 10 5 format");
    }
    expect(starts()).toBe(4);
    expect(existsSync(join(here, "overlap"))).toBe(false);
    expect(readdirSync(room.dir)).not.toContain("inbox.bin");
  });

  it.each([
    ["while it is silent", 1, 0],
    ["just as its time runs out", 1, READY_MS],
    ["during the second start", 2, READY_MS],
  ])("is stopped at once and for good when the job is stopped %s", async (_when, during, after) => {
    const { room, started, starts, running } = await roomWith([SILENT, SILENT]);
    const stop = new AbortController();
    const result = runInRoom(room, "echo hello", 5, [], stop.signal);
    await started(1);
    if (after > 0) vi.advanceTimersByTime(after);
    if (during === 2) await started(2);
    stop.abort();
    expect(await result).toMatchObject({ output: "", exitCode: null, failure: COMMAND_STOPPED });
    expect(running(during)).toBe(false);
    expect(starts()).toBe(during);
    expect(vi.getTimerCount()).toBe(0);
    expect(room.formatted).toBe(false);
  });

  it("is left alone when it says ready within the limit, even if that is read after it", async () => {
    const { room, here, started, starts } = await roomWith([`until [ -e "$here/speak" ]; do sleep 0.01; done
echo ready >&3; touch "$here/spoke"
until [ -e "$here/finish" ]; do sleep 0.01; done
echo hello; echo "exit 0" >&3`]);
    const result = runInRoom(room, "echo hello", 5);
    await started(1);
    vi.advanceTimersByTime(READY_MS - 1);
    writeFileSync(join(here, "speak"), "");
    // This program is busy until the limit, so "ready" waits for it unread.
    const nap = new Int32Array(new SharedArrayBuffer(4));
    while (!existsSync(join(here, "spoke"))) Atomics.wait(nap, 0, 0, 5);
    vi.advanceTimersByTime(1);
    writeFileSync(join(here, "finish"), "");
    expect(await result).toMatchObject(done);
    expect(starts()).toBe(1);
  });

  it.each([[READY_MS, 2], [0, 1]])("with a limit of %i ms is started %i times at most, the last one with all the time there was before", async (readyMs, last) => {
    const { room, started, starts, running } = await roomWith([SILENT, SILENT, ANSWERS], readyMs);
    const result = runInRoom(room, "echo hello", 5);
    await started(1);
    if (readyMs > 0) { vi.advanceTimersByTime(readyMs); await started(2); }
    // Only the limit there was before is left.
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(24_999);
    await new Promise((next) => setImmediate(next));
    expect(running(last)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(await result).toMatchObject({ output: "", exitCode: null, guestReady: false, timedOut: true, failure: null });
    expect(starts()).toBe(last);
    expect(room.formatted).toBe(false);
  });

  it("is not started again once the files it boots have changed", async () => {
    const { room, here, started, starts } = await roomWith([SILENT, ANSWERS]);
    const result = runInRoom(room, "echo hello", 5);
    await started(1);
    utimesSync(join(here, SHARED_IMAGES, room.assets.pin.rootfs.sha256, "image"), 1, 1);
    vi.advanceTimersByTime(READY_MS);
    expect(await result).toMatchObject({ output: "", exitCode: null, failure: expect.stringContaining("changed") });
    expect(starts()).toBe(1);
  });

  it("is not started again when it says why it failed", async () => {
    const { room, here, starts } = await roomWith(['echo "failed no-job-disk" >&3; touch "$here/spoke"; exec sleep 600', ANSWERS]);
    const result = runInRoom(room, "echo hello", 5);
    await left(join(here, "spoke"));
    vi.advanceTimersByTime(SWITCH_OFF_MS);
    expect(await result).toMatchObject({ output: "", failure: "no-job-disk" });
    expect(starts()).toBe(1);
  });
});

describe("a machine that has ended its command and does not switch itself off", () => {
  it.each([
    ["its answer counts", ANSWERS, done],
    ["its exit code counts", 'echo ready >&3; echo hello; echo "exit 3" >&3', { ...done, exitCode: 3 }],
    ["its reason counts", 'echo "failed no-job-disk" >&3', { output: "", exitCode: null, guestReady: false, timedOut: false, failure: "no-job-disk" }],
  ])("is switched off, and %s", async (_what, act, said) => {
    const { room, here, starts, running } = await roomWith([`${act}; touch "$here/spoke"; exec sleep 600`]);
    const result = runInRoom(room, "echo hello", 3600);
    await left(join(here, "spoke"));
    for (let turn = 0; turn < 100; turn++) await new Promise((next) => setImmediate(next));
    // It has time to write its disk.
    vi.advanceTimersByTime(SWITCH_OFF_MS - 1);
    await new Promise((next) => setImmediate(next));
    expect(running(1)).toBe(true);
    vi.advanceTimersByTime(1);
    expect(await result).toMatchObject(said);
    expect(running(1)).toBe(false);
    expect(starts()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is stopped at once when the job is stopped", async () => {
    const { room, here, running } = await roomWith([`${ANSWERS}; touch "$here/spoke"; exec sleep 600`]);
    const stop = new AbortController(), result = runInRoom(room, "echo hello", 3600, [], stop.signal);
    await left(join(here, "spoke"));
    for (let turn = 0; turn < 100; turn++) await new Promise((next) => setImmediate(next));
    stop.abort();
    expect(await result).toMatchObject({ failure: COMMAND_STOPPED });
    expect(running(1)).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
