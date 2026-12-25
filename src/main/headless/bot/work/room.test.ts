/**
 * The genuine bubblewrap runs wherever this computer allows it. Where it does not (a container, a build server inside
 * another wall), the arguments are checked and a stand-in runs the command, and the test's name says which one it was.
 */
import { spawn, spawnSync } from "node:child_process";
import fs, { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { createServer, type Server } from "node:net";
import { networkInterfaces, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BotContext } from "../contract.js";
import { shortId } from "../ids.js";
import { botPaths } from "../paths.js";
import { inFiles } from "../strangers.js";
import { program } from "../testing/program.js";
import { COMMAND } from "../words.js";
import { Desk, removeFolder } from "./desk.js";
import { Keeper } from "./keeper.js";
import { BWRAP, goingOn, jobPlace, lookThroughAll, PRINTED, room, roomArguments, runInRoom, type Place, type RoomIo, type RoomOptions } from "./room.js";
import { roomFilter } from "./roomFilter.js";
import { TO_COMMAND } from "./testing/open-room.js";

const TASK = "A".repeat(43);
const JOB = shortId("job", TASK);
const genuine = existsSync(BWRAP) && spawnSync(BWRAP, ["--unshare-all", "--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin",
  "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev", "/usr/bin/true"]).status === 0;
const which = genuine ? "in the genuine bubblewrap" : "in a stand-in, since bubblewrap cannot start here";
const GB = 1024 ** 3;

let root: string, jobs: string, folder: string, bwrap: string;
const open: Server[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "room-"));
  jobs = join(root, "jobs");
  folder = new Desk(jobs).open({ task: TASK, round: 0, title: "Count", text: "Count to three.", checks: [], files: [], deliverBy: null });
  bwrap = BWRAP;
  if (genuine) return;
  // Runs what comes after "--" in the job's work folder, so the way in and out can be tried. It walls nothing off.
  standIn(`${TO_COMMAND} && exec env -i PATH=/usr/bin:/bin "$@"`);
});
afterEach(async () => { for (const server of open.splice(0)) server.close(); await removeFolder(root); });

function standIn(text: string): void {
  bwrap = join(root, "bwrap");
  writeFileSync(bwrap, `#!/bin/bash\n${text}\n`);
  chmodSync(bwrap, 0o700);
}
const sh = (script: string) => ["/bin/sh", "-c", script];
/** A command as the bot's tool runs it. */
const inRoom = async (command: string[], over: RoomOptions = {}) => {
  let text = "";
  const end = await runInRoom(jobPlace(folder), command, { bwrap, onOutput: part => { text += part; }, ...over });
  return { ...end, text };
};
/** The same from the command line. */
const typed = async (args: string[], over: RoomIo = {}) => {
  const said: string[] = [], out: string[] = [], err: string[] = [];
  const into = (list: string[]) => new Writable({ write(part, _encoding, done) { list.push(String(part)); done(); } });
  const code = await room({ jobs }, args, { say: line => said.push(line), bwrap, streams: { out: into(out), err: into(err) }, ...over });
  return { code, said, out: out.join(""), err: err.join("") };
};
const read = (path: string) => readFileSync(join(folder, path), "utf8");
/** What a command that goes on has in its folders, by the way that only this process has to them. */
const its = (path: string) => [...goingOn.values()].map(fd => `/proc/self/fd/${fd}/${path}`)[0] ?? "";
const until = (path: string) => expect.poll(() => lstatSync(its(path), { throwIfNoEntry: false }) !== undefined, { timeout: 10_000 }).toBe(true);
/** What a function of the system does in place of its own work, for as long as `during` runs. */
async function instead<K extends "statfsSync" | "unlinkSync">(name: K, as: (own: typeof fs[K]) => unknown, during: () => Promise<void>): Promise<void> {
  const own = fs[name];
  Object.assign(fs, { [name]: as(own) });
  syncBuiltinESMExports();
  try { await during(); } finally { Object.assign(fs, { [name]: own }); syncBuiltinESMExports(); }
}

describe(`a command in the room (${which})`, { timeout: 60_000 }, () => {
  it("leaves its result in the job's out folder, and its exit code and both streams to the caller", async () => {
    expect(await typed([JOB, "--", ...sh("echo three > ../out/result.txt; echo done; echo well >&2")])).toEqual({ code: 0, said: [], out: "done\n", err: "well\n" });
    expect(read("out/result.txt")).toBe("three\n");
    expect((await typed([JOB, "--", ...sh("exit 7")])).code).toBe(7);
    expect(await inRoom(sh("for i in 1 2 3; do echo $i; echo $i >&2; done; exit 7"))).toEqual({ code: 7, why: "ended", gone: 0, text: "1\n1\n2\n2\n3\n3\n" });
    // Scripts name their streams by these paths.
    expect((await inRoom(sh("echo a > /dev/stdout; echo b > /dev/stderr"))).text).toBe("a\nb\n");
    const none = await inRoom(["no-such-program"]);
    expect([none.code, none.why]).toEqual([127, "ended"]);
    expect(none.text).toContain("no-such-program: not found");
  });

  it("finds its work again with the next command", async () => {
    expect((await inRoom(sh("mkdir app && echo half > app/part && pwd"))).code).toBe(0);
    expect(lstatSync(join(folder, "work")).mode & 0o777).toBe(0o700);
    expect(lstatSync(join(folder, "work/.home")).mode & 0o777).toBe(0o700);
    // The desk lays the job out again for another round, also while a command runs.
    const running = inRoom(sh("sleep 0.5; cat app/part"));
    new Desk(jobs).open({ task: TASK, round: 1, title: "Count", text: "Count to three.", checks: [], files: [], deliverBy: null, note: "Count to four." });
    expect(await running).toMatchObject({ code: 0, text: "half\n" });
    expect((await inRoom(["cat", "../JOB.md"])).text).toContain("Count to four.");
    expect((await inRoom(["cat", "app/part"])).text).toBe("half\n");
  });

  it("gets a home folder again after it put something else in its place", async () => {
    for (const spoil of ["rm -rf .home; echo x > .home", "rm -rf .home; ln -s ../out .home", "chmod 0 .home; chmod 0 ."]) {
      expect((await inRoom(sh(spoil))).code).toBe(0);
      expect((await inRoom(["/usr/bin/true"])).code).toBe(0);
      expect(lstatSync(join(folder, "work/.home")).mode & 0o40777, spoil).toBe(0o40700);
    }
  });

  it("ends when its time is over, when it is called off and when the program is asked to end", async () => {
    expect(await inRoom(["/bin/sleep", "30"], { limitMs: 300 })).toEqual({ code: 124, why: "time", gone: 0, text: "" });
    expect(await typed([JOB, "--", "/bin/sleep", "30"], { limitMs: 300 })).toMatchObject({ code: 124, said: ["The command took too long and was stopped."] });
    const stop = new AbortController(), running = inRoom(["/bin/sleep", "30"], { signal: stop.signal });
    setTimeout(() => stop.abort(), 200);
    expect(await running).toEqual({ code: 143, why: "stopped", gone: 0, text: "" });
    expect(await inRoom(sh("echo ran > ran"), { signal: stop.signal })).toEqual({ code: 143, why: "stopped", gone: 0, text: "" });
    expect(existsSync(join(folder, "work/ran"))).toBe(false);
  });

  it("ends when the computer has little memory or disk left, or when the job wrote too much", async () => {
    type Free = { memory?: number; disk?: number; files?: number };
    const free = (then: Free) => { let asked = 0; return () => ({ memory: 9 * GB, disk: 90 * GB, files: 8_000_000, ...(asked++ > 0 && then) }); };
    const eats = async (then: Free) => inRoom(["/bin/sleep", "30"], { free: free(then), limitMs: 3_000 });
    expect(await eats({ memory: 0.6 * GB })).toMatchObject({ code: 137, why: "memory" });
    expect(await eats({ disk: 2.9 * GB })).toMatchObject({ code: 137, why: "disk" });
    expect(await eats({ disk: 81.9 * GB })).toMatchObject({ code: 137, why: "disk" });
    expect(await eats({ files: 199_999 })).toMatchObject({ code: 137, why: "disk" });
    expect(await eats({ files: 5_999_999 })).toMatchObject({ code: 137, why: "disk" });
    expect((await typed([JOB, "--", "/bin/sleep", "30"], { free: free({ memory: 1 }) })).said).toEqual(["The command was stopped, because this computer had less than 700 MB of free memory left."]);
    // Enough is left, and what a command clears away counts for it.
    expect(await inRoom(["/bin/sleep", "1.3"], { free: free({ memory: 0.7 * GB, disk: 83 * GB, files: 6_000_001 }) })).toMatchObject({ code: 0, why: "ended" });
    expect(await inRoom(["/bin/sleep", "1.3"], { free: free({ disk: 99 * GB, files: 9_000_000 }) })).toMatchObject({ code: 0, why: "ended" });
  });

  it.runIf(process.platform === "linux")("lets no file grow over 4 GB, starts no endless number of programs, lets others go first and is the first to end when memory runs out", async () => {
    expect((await inRoom(sh("ulimit -f; cat /proc/self/oom_score_adj; awk '/^Max processes/ { print $3 }' /proc/self/limits; ls /proc/self/fd | wc -l"))).text).toBe("8388608\n1000\n8192\n4\n");
    // Lower than the priority of this test already is, nothing goes.
    expect(Number((await inRoom(["nice"])).text)).toBeGreaterThanOrEqual(10);
    // With one byte for the picture of a crash the kernel starts no program for it.
    expect((await inRoom(["awk", "/^Max core/ { print $5, $6 }", "/proc/self/limits"])).text).toBe("1 1\n");
    expect((await inRoom(sh("truncate -s 4294967296 large && truncate -s 4294967297 large"))).code).not.toBe(0);
    expect(lstatSync(join(folder, "work/large")).size).toBe(4 * GB);
  });

  it.runIf(process.platform === "linux")("gets nothing of what the program that started AgenC had left open", async () => {
    // Node.js closes 9 and 16 itself. After the gap it no longer looks.
    const started = (command: string) => new Promise<number | null>(resolve => {
      const agenc = spawn("/bin/bash", ["-c", 'exec 9< "$1" 16< "$1" 30< "$1" 200> "$1/theirs"; shift; exec "$@"', "bash", root, process.execPath, file, "0", "run", folder, bwrap, command], { stdio: "ignore" });
      agenc.once("close", resolve);
    });
    const file = await program("work/testing/cut.ts");
    expect(await started("ls /proc/self/fd > ../out/open; ls /proc/self/fd/30/ > ../out/there 2> /dev/null; echo mine > /proc/self/fd/200")).not.toBe(0);
    expect(read("out/open")).toBe("0\n1\n2\n3\n");
    expect(read("out/there")).toBe("");
    expect(readFileSync(join(root, "theirs"), "utf8")).toBe("");
  });

  it("says that there was no internet when it looks like it, and only then", async () => {
    const line = (how: string) => `This command had no internet. To fetch packages or clone a public repository, run it with ${how}`;
    for (const words of ["curl: (6) Could not resolve host: example.com", "npm error code ENOTFOUND", "Error: getaddrinfo EAI_AGAIN registry.npmjs.org",
      "[Errno 101] Network is unreachable", "[Errno -3] Temporary failure in name resolution", "ssh: Could not resolve hostname github.com",
      "go: dial tcp: lookup proxy.golang.org on [::1]:53: connection refused"])
      expect((await inRoom(sh(`echo '${words}' >&2; exit 1`))).text).toBe(`${words}\n\n${line("packages.")}\n`);
    expect(await inRoom(sh("printf 'Could not res'; sleep 0.2; echo 'olve host: x'; exit 6"))).toMatchObject({ code: 6, offline: true });
    expect((await typed([JOB, "--", ...sh("echo 'fatal: Could not resolve host: github.com' >&2; exit 128")]))).toEqual({
      code: 128, out: "", err: "fatal: Could not resolve host: github.com\n", said: [line(`--packages: ${COMMAND} room ${JOB} --packages -- <command>`)] });
    // It went well all the same, it failed for another reason, or it had the packages.
    expect((await inRoom(sh("echo ENOTFOUND"))).text).toBe("ENOTFOUND\n");
    expect((await inRoom(sh("echo 'file not found'; exit 1"))).text).toBe("file not found\n");
  });

  it("ends a command whose output nobody reads any more", async () => {
    const closed = new Writable({ write(_part, _encoding, done) { done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" })); } });
    const from = performance.now();
    expect((await typed([JOB, "--", ...sh("while echo y; do :; done 2> /dev/null; exit 9")], { streams: { out: closed, err: closed } })).code).not.toBe(0);
    expect(performance.now() - from).toBeLessThan(20_000);
  });

  it.runIf(process.platform === "linux")("ends the room by the number of its first process, and waits until that one is gone", async () => {
    // Here that process hears nothing of the end of the others, as one that a command got hold of.
    standIn(`setsid sleep 300 3>&- 4>&- 5>&- 6>&- 7>&- & echo $! > "${root}/first"; printf '{\\n    "child-pid": %d\\n}\\n' $! >&7
${TO_COMMAND} && exec "$@"`);
    const there = () => { try { process.kill(Number(readFileSync(join(root, "first"), "utf8")), 0); return true; } catch { return false; } };
    expect(await inRoom(sh("echo done"))).toMatchObject({ code: 0, why: "ended", text: "done\n" });
    expect(there()).toBe(false);
    const running = inRoom(["/bin/sleep", "30"], { limitMs: 1_500 });
    await expect.poll(there, { timeout: 5_000 }).toBe(true);
    expect(await running).toMatchObject({ code: 124, why: "time" });
    expect(there()).toBe(false);
  });

  it("runs nothing without the wall, without a job and without a command", async () => {
    const mark = join(root, "ran"), touch = ["--", "/usr/bin/touch", mark];
    expect(await typed([JOB, ...touch], { bwrap: join(root, "none") })).toMatchObject({ code: 69, said: ["This computer has no bubblewrap, so there is no closed room to run a command in."] });
    expect(await inRoom(touch.slice(1), { bwrap: join(root, "none") })).toEqual({ code: 69, why: "no-room", gone: 0, text: "" });
    expect((await typed(["job-00000000", ...touch])).code).toBe(64);
    expect((await typed(["../wallet", ...touch])).code).toBe(64);
    expect((await typed([JOB, "/usr/bin/touch", mark])).code).toBe(64);
    expect((await typed([JOB, "--"])).code).toBe(64);
    expect(await inRoom(["/bin/echo", "x".repeat(200_000)])).toEqual({ code: 69, why: "no-room", gone: 0, text: "The command is too long. Put it into a file of the job first.\n" });
    // The program is there, and this computer does not let it make a room.
    standIn("echo 'bwrap: No permissions to create a new namespace' >&2; exit 1");
    expect(await inRoom(touch.slice(1))).toEqual({ code: 69, why: "no-room", gone: 0, text: "bwrap: No permissions to create a new namespace\n" });
    expect(await typed([JOB, ...touch])).toEqual({ code: 69, said: ["The closed room could not be started."], out: "", err: "bwrap: No permissions to create a new namespace\n" });
    expect(existsSync(mark)).toBe(false);
  });

  it("shows no place that is a link", async () => {
    rmSync(join(folder, "work"), { recursive: true, force: true });
    mkdirSync(join(root, "elsewhere"));
    symlinkSync(join(root, "elsewhere"), join(folder, "work"));
    expect(await inRoom(sh("echo ran > ran"))).toMatchObject({ code: 69, why: "no-room", text: `${join(folder, "work")} is not a folder.\n` });
    expect(readdirSync(join(root, "elsewhere"))).toEqual([]);
  });
});

it("hands the room its filter, and names of its own instead of the computer's", async () => {
  standIn(`{ wc -c <&4; cat <&5; cat <&6; } > "${root}/given"; while [ "$1" != "--" ]; do shift; done; shift; exec "$@"`);
  expect((await inRoom(["/usr/bin/true"])).why).toBe("ended");
  const { uid, gid } = userInfo();
  expect(readFileSync(join(root, "given"), "utf8").trim()).toBe(`${roomFilter()!.length}\n127.0.0.1 localhost room\n::1 localhost\njob:x:${uid}:${gid}::/job/work/.home:/bin/sh`);
});

it("opens nothing of the computer to the command but the system's programs and this one job", () => {
  const args = roomArguments(jobPlace(folder), ["node", "count.mjs"], undefined, path => ["/etc/alternatives", "/usr/local/etc", "/usr/local/lib/grok-bot"].includes(path));
  expect(args.slice(args.indexOf("--"))).toEqual(["--", "/bin/sh", "-c", expect.stringMatching(/; exec "\$@"$/), "sh", "node", "count.mjs"]);
  expect(args).toEqual(expect.arrayContaining(["--unshare-all", "--die-with-parent", "--new-session", "--clearenv"]));
  expect(args).not.toContain("--share-net");
  expect(args.join(" ")).toContain("--cap-drop ALL --seccomp 4 --info-fd 7 --ro-bind /usr /usr");
  expect(args.join(" ")).toContain(" --tmpfs /usr/local/etc --remount-ro /usr/local/etc --tmpfs /usr/local/lib/grok-bot --remount-ro /usr/local/lib/grok-bot --ro-bind /etc/alternatives ");
  expect(args.join(" ")).toContain("--file 5 /etc/hosts --file 6 /etc/passwd");
  // Nothing more is put into the room after it is closed for writing.
  const closed = args.lastIndexOf("--remount-ro");
  expect(args.slice(closed, args.indexOf("--"))).toEqual(["--remount-ro", "/", ...args.slice(args.indexOf("--setenv"), args.indexOf("--"))]);
  expect(args[args.indexOf("--chdir") + 1]).toBe("/job/work");
  expect(args[args.indexOf("HOME") + 1]).toBe("/job/work/.home");
  expect(args.join(" ")).toContain("--perms 0555 --tmpfs /proc/1 --dev /dev");
  const shared = args.flatMap((part, i) => /bind/.test(part) ? [[part, args[i + 1], args[i + 2]]] : []);
  expect(shared).toEqual([["--ro-bind", "/usr", "/usr"], ["--ro-bind", "/etc/alternatives", "/etc/alternatives"], ["--ro-bind", "/dev/null", "/proc/cmdline"],
    ["--ro-bind", join(folder, "JOB.md"), "/job/JOB.md"],
    ["--ro-bind", join(folder, "in"), "/job/in"], ["--bind", join(folder, "out"), "/job/out"], ["--bind", join(folder, "work"), "/job/work"]]);
  // Files that somebody else delivered are only looked at. The command still has a folder to work in, in memory.
  const looks = roomArguments({ read: { in: folder }, write: {} }, ["ls"], undefined, () => false).join(" ");
  expect(looks).toContain(`--dir /job --ro-bind ${folder} /job/in --tmpfs /job/work --dir /job/work/.home --remount-ro / --setenv HOME /job/work/.home`);
  expect(looks).not.toContain(" --bind ");
});

describe.runIf(process.platform === "linux")(`the folders after a command (${which})`, { timeout: 60_000 }, () => {
  it("hold no link that leads out of the job", async () => {
    const outside = join(root, "wallet.key"), out = join(folder, "out");
    writeFileSync(outside, "a key");
    writeFileSync(join(folder, "in", "names.csv"), "Ada\n");
    // -P: the stand-in has no /job, and the whole path to its folders is closed.
    const script = `cd -P ../out; echo three > result.txt; mkdir deep closed; ln -s "${outside}" note.txt; ln -s ../../../wallet.key near.txt; ln -s /etc deep/etc
      ln -s later.txt later; ln -s "${root}/none" closed/none; chmod 0 closed
      ln -s ../result.txt deep/same.txt; ln -s /usr/bin/env tool; ln -s /job/in given; ln -s /job/../etc round; ln -s ../work/kept kept
      cd -P ../work; echo kept > kept; ln -s ../in/names.csv names; ln -s ../../../../wallet.key higher; mkdir -p app/node_modules/.bin; ln -s ../../../kept app/node_modules/.bin/kept; ln -s "${outside}" app/node_modules/.bin/note
      ln -s ../out/result.txt result; ln -s /home app/home; ln -s "${root}" "$(printf 'not\\377text')"; ln -s ../delivery.json handed`;
    const { code, said } = await typed([JOB, "--", ...sh(script)]);
    expect([code, said]).toEqual([0, ["11 links led out of this job and were removed."]]);
    expect(readdirSync(out, { recursive: true }).sort()).toEqual(["closed", "deep", "deep/same.txt", "given", "kept", "result.txt", "tool"]);
    expect(readdirSync(join(folder, "work"), { recursive: true }).sort()).toEqual([".home", "app", "app/node_modules", "app/node_modules/.bin", "app/node_modules/.bin/kept", "kept", "names", "result"]);
    expect(read("out/deep/same.txt") + read("out/kept") + read("work/app/node_modules/.bin/kept") + read("work/result") + read("work/names")).toBe("three\nkept\nkept\nthree\nAda\n");
    expect(readFileSync(outside, "utf8")).toBe("a key");
  });

  it("hold none either when the command took too long or the program was asked to end", async () => {
    const command = [JOB, "--", ...sh(`ln -s "${root}" ../out/note.txt; exec sleep 30`)];
    const removed = "1 link led out of this job and was removed.";
    expect(await typed(command, { limitMs: 1_000 })).toMatchObject({ code: 124, said: ["The command took too long and was stopped.", removed] });
    const running = typed(command);
    await until("out/note.txt");
    process.emit("SIGTERM");
    expect(await running).toMatchObject({ code: 143, said: [removed] });
    expect(readdirSync(join(folder, "out"))).toEqual([]);
  });

  it("can be looked through and removed however deep a command made them", async () => {
    const make = `import os
for where, name, levels in (("../out", "d", 3000), (".", "long" * 60, 25)):
    here = os.open(".", os.O_RDONLY)
    os.chdir(where)
    for i in range(levels): os.mkdir(name); os.chdir(name)
    os.symlink("/etc", "etc"); open("file", "w").close(); os.symlink("file", "same"); os.chmod(".", 0)
    os.fchdir(here)`;
    expect(await inRoom(["/usr/bin/python3", "-c", make])).toMatchObject({ code: 0, why: "ended", gone: 2 });
    const paths = readdirSync(folder, { recursive: true }) as string[];
    expect(paths.filter(path => path.endsWith("/etc"))).toEqual([]);
    expect(paths.filter(path => path.endsWith("/same"))).toHaveLength(2);
    expect(Math.max(...paths.map(path => path.length))).toBeLessThan(2_000);
    await new Desk(jobs).tidy(new Map([[JOB, 0]]), 15 * 86_400_000);
    expect(existsSync(folder)).toBe(false);
  });

  it("come back at the start of AgenC when it ended in the middle of a command, and are looked through first", async () => {
    const paths = { ...botPaths(root), jobs }, delivery = join(root, "rooms", "order-0123abcd");
    // The number of a process is given again one day. This one here began at another time.
    for (const [place, name] of [[folder, `.room-${process.pid}-1`], [delivery, ".room-0-0"]] as const) {
      const its = join(place, name, "job");
      for (const path of [join(place, "out"), join(place, "work"), join(its, "out"), join(its, "work", "shut")]) mkdirSync(path, { recursive: true });
      symlinkSync(root, join(its, "out", "note.txt"));
      symlinkSync("../out", join(its, "work", "result"));
      symlinkSync("/etc", join(its, "work", "shut", "etc"));
      for (const path of [join(its, "work", "shut"), join(place, name)]) chmodSync(path, 0);
      writeFileSync(join(place, PRINTED), "half a line");
    }
    const links = (place: string) => readdirSync(place, { recursive: true, withFileTypes: true }).filter(entry => entry.isSymbolicLink()).map(entry => entry.name).sort();
    symlinkSync(folder, join(jobs, "job-0123abcd"));
    new Keeper({ paths, now: () => 0, log: () => {} } as unknown as BotContext);
    for (const place of [folder, delivery]) expect([links(place), readdirSync(place).filter(name => name.startsWith("."))]).toEqual([["result"], []]);
    expect(readdirSync(join(folder, "work"))).toEqual(["result", "shut"]);
  });

  it("can be used and removed again, whatever a command closed", async () => {
    expect((await inRoom(sh("mkdir -p mod/a ../out/b; echo x > mod/a/x; chmod 0 mod/a; chmod 555 mod; chmod 0 ../out/b ../out"))).code).toBe(0);
    for (const path of ["work/mod", "work/mod/a", "out", "out/b"]) expect(lstatSync(join(folder, path)).mode & 0o700, path).toBe(0o700);
    await new Desk(jobs).tidy(new Map([[JOB, 0]]), 15 * 86_400_000);
    expect(existsSync(folder)).toBe(false);
  });

  it("are looked through quickly when they hold 50,000 files", async () => {
    const timed = async () => { const from = performance.now(); expect((await inRoom(["/usr/bin/true"])).gone).toBe(0); return performance.now() - from; };
    const before = await timed();
    for (let p = 0; p < 1_000; p++) for (const part of ["lib", "dist/a", "dist/b", "test", "src"]) {
      const dir = join(folder, "work/node_modules", `p${p}`, part);
      mkdirSync(dir, { recursive: true });
      for (let f = 0; f < 10; f++) writeFileSync(join(dir, `f${f}.js`), "");
    }
    // It takes a tenth of a second on a computer with nothing else to do.
    expect(await timed() - before).toBeLessThan(3_000);
  });
});

describe.runIf(process.platform === "linux")(`the folders while a command runs (${which})`, { timeout: 120_000 }, () => {
  const betweenIn = (place: string) => readdirSync(place).filter(name => name.startsWith(".room-"));
  /** A command that says it is ready, and goes on until something is put into its folder, or the folder is gone. */
  const waits = (script: string) => sh(`${script}; echo ready; : > begun; while [ -e begun ] && [ ! -e go ]; do sleep 0.05; done; rm -f go begun`);
  const go = () => writeFileSync(its("work/go"), "");

  it("are where nobody else can open them, for a job and for a delivery, and come back with its end", async () => {
    const delivery = join(root, "rooms", "order-0123abcd"), files = join(root, "orders", "order-0123abcd");
    mkdirSync(files, { recursive: true });
    writeFileSync(join(root, "mine.txt"), "mine");
    const places: [string, Place][] = [[folder, jobPlace(folder)], [delivery, { read: { in: files }, write: { out: join(delivery, "out"), work: join(delivery, "work") } }]];
    for (const [at, place] of places) {
      mkdirSync(join(at, "out"), { recursive: true });
      writeFileSync(join(at, "out", "old.txt"), "old");
      const running = runInRoom(place, waits(`cat ../out/old.txt; ln -s "${root}/mine.txt" ../out/report.txt; echo made > ../out/made.txt`), { bwrap });
      await until("work/begun");
      expect([readdirSync(join(at, "out")), readdirSync(join(at, "work")), lstatSync(join(at, "out")).mode & 0o777]).toEqual([[], [], 0o700]);
      const [name, ...more] = betweenIn(at);
      expect([more, lstatSync(join(at, name!)).mode & 0o777]).toEqual([[], 0]);
      for (const path of ["", "job", "job/out", "job/out/report.txt", "job/out/made.txt"]) expect(() => fs.openSync(join(at, name!, path), "r"), path).toThrow("EACCES");
      go();
      expect(await running).toEqual({ code: 0, why: "ended", gone: 1 });
      expect([readdirSync(join(at, "out")).sort(), betweenIn(at), goingOn.size]).toEqual([["made.txt", "old.txt"], [], 0]);
    }
  });

  it.skipIf(genuine)("are closed before it begins, however long that takes", async () => {
    const running = inRoom(["stat", "-c", "%a", "../.."]);
    for (const from = performance.now(); performance.now() - from < 500;);
    expect((await running).text).toBe("0\n");
  });

  it("are looked through where nobody knows the way to them", async () => {
    const seen: unknown[] = [], tries = (path: string) => { try { fs.closeSync(fs.openSync(path, "r")); return "open"; } catch (error) { return (error as NodeJS.ErrnoException).code; } };
    let way = "";
    await instead("unlinkSync", own => (path: string) => {
      const [name] = betweenIn(folder);
      seen.push([tries(way), tries(join(folder, name!)), readdirSync(join(folder, "out"))]);
      own(path);
    }, async () => {
      const running = inRoom(waits(`ln -s "${root}" ../out/report.txt`));
      await until("work/begun");
      way = join(folder, betweenIn(folder)[0]!, "job", "out");
      go();
      expect(await running).toMatchObject({ code: 0, gone: 1 });
    });
    expect(seen).toEqual([["ENOENT", "EACCES", []]]);
  });

  it("keep their limits for the disk, and count what was there before", async () => {
    // The system answers for a folder only when it is open.
    let asked = 0;
    await instead("statfsSync", own => (path: string) => ({ ...own(path), ...(asked++ > 0 && { bavail: 1 }) }), async () => {
      expect(await inRoom(["/bin/sleep", "30"], { limitMs: 5_000 })).toMatchObject({ why: "disk" });
    });
    const free = () => { let asked = 0; return () => ({ memory: 9 * GB, disk: asked++ > 0 ? 82 * GB + 2 * 1024 ** 2 : 90 * GB }); };
    expect(await inRoom(["/bin/sleep", "1.5"], { free: free() })).toMatchObject({ code: 0, why: "ended" });
    writeFileSync(join(folder, "work", "old.bin"), Buffer.alloc(4 * 1024 ** 2, 1));
    // They are closed long before all of this is counted.
    for (let i = 0; i < 20_000; i++) writeFileSync(join(folder, "out", `${i}`), "");
    expect(await inRoom(["/bin/sleep", "30"], { free: free(), limitMs: 5_000 })).toMatchObject({ why: "disk" });
  });

  it("take in what somebody else put into their places meanwhile", async () => {
    const mine = (path: string, text: string) => { mkdirSync(join(folder, path, ".."), { recursive: true }); writeFileSync(join(folder, path), text); };
    mine("out/same.txt", "old");
    const running = inRoom(waits("cd -P ../out; echo its > same.txt; mkdir both a-folder; echo its > both/its.txt; echo its > both/same.txt; echo its > a-folder/its.txt; echo its > a-file; ln -s ../work also-work; cd -P ../work; echo its > its.txt"));
    await until("work/begun");
    writeFileSync(join(root, "elsewhere.txt"), "elsewhere");
    for (const path of ["out/new.txt", "out/same.txt", "out/both/same.txt", "out/both/deep/new.txt", "out/a-folder", "out/a-file/new.txt", "out/also-work/new.txt", "work/new.txt"]) mine(path, "mine");
    symlinkSync("../in", join(folder, "out", "both", "in"));
    symlinkSync(join(root, "elsewhere.txt"), join(folder, "work", "its.txt"));
    go();
    expect(await running).toMatchObject({ code: 0, gone: 0 });
    for (const path of ["out/new.txt", "out/same.txt", "out/both/same.txt", "out/both/deep/new.txt", "out/a-folder", "out/a-file/new.txt", "out/also-work/new.txt", "work/new.txt"]) expect(read(path), path).toBe("mine");
    expect([read("out/both/its.txt"), readlinkSync(join(folder, "out/both/in")), readlinkSync(join(folder, "work/its.txt")), readFileSync(join(root, "elsewhere.txt"), "utf8")]).toEqual(["its\n", "../in", join(root, "elsewhere.txt"), "elsewhere"]);
    // A folder that was in the way of a file is still there.
    const [aside] = readdirSync(join(folder, "out")).filter(name => name.startsWith("a-folder."));
    expect(read(`out/${aside}/its.txt`)).toBe("its\n");
    expect(betweenIn(folder)).toEqual([]);
  });

  it("come back also when something else stands in their places, which stays beside them", async () => {
    const running = inRoom(waits("echo its > ../out/its.txt"));
    await until("work/begun");
    for (const name of ["out", "work"]) rmSync(join(folder, name), { recursive: true });
    symlinkSync(root, join(folder, "out"));
    go();
    expect(await running).toMatchObject({ code: 0, gone: 0 });
    expect([lstatSync(join(folder, "out")).isDirectory(), read("out/its.txt"), readdirSync(folder).filter(name => /^out\.\d+$/.test(name)).length, existsSync(join(root, "its.txt"))]).toEqual([true, "its\n", 1, false]);
  });

  it("belong to one command at a time, also of another process", async () => {
    const busy = { code: 75, said: ["Nothing was run. Another command of this job goes on, and only one runs at a time."], out: "", err: "" };
    const first = inRoom(waits("echo first"));
    await until("work/begun");
    expect(await inRoom(sh("echo ran > ../out/ran"))).toEqual({ code: 75, why: "busy", gone: 0, text: "" });
    lookThroughAll(jobs);
    go();
    expect(await first).toMatchObject({ code: 0, text: "first\nready\n" });

    const other = spawn(process.execPath, [await program("work/testing/cut.ts"), "0", "run", folder, bwrap, "echo ready; while [ -e ../in ] && [ ! -e ../in/go ]; do sleep 0.05; done; echo theirs > ../out/theirs"], { stdio: "ignore" });
    const over = new Promise(resolve => other.once("close", resolve));
    await expect.poll(() => existsSync(join(folder, "begun")), { timeout: 20_000 }).toBe(true);
    expect(await typed([JOB, "--", ...sh("echo ran > ../out/ran")])).toEqual(busy);
    // A start of AgenC leaves it alone as well.
    lookThroughAll(jobs);
    expect(betweenIn(folder)).toEqual([expect.stringMatching(`^\\.room-${other.pid}-`)]);
    writeFileSync(join(folder, "in", "go"), "");
    expect(await over).toBe(0);
    expect(await inRoom(sh("cat ../out/theirs; ls ../out"))).toMatchObject({ code: 0, text: "theirs\nboth\nold.txt\nown.txt\ntheirs\n" });
  });

  it("are whole again after a cut or a full disk at any step, with the next start and with the next command", async () => {
    const file = await program("work/testing/cut.ts"), desk = new Desk(jobs);
    writeFileSync(join(root, "wallet.key"), "a key");
    const lay = (name: string) => {
      const place = desk.open({ task: name.padStart(43, "C"), round: 0, title: name, text: "Count.", checks: [], files: [], deliverBy: null });
      for (const path of ["out/old.txt", "work/old.txt"]) writeFileSync(join(place, path), "old");
      return place;
    };
    const command = `cd -P ../out; echo its > old.txt; mkdir both shut; echo its > both/its.txt; echo its > shut/its.txt; ln -s ../work/old.txt inside; ln -s "${root}/wallet.key" note.txt; ln -s /etc shut/etc; chmod 0 shut; echo ready; sleep 0.3; chmod 0 .`;
    /** Whether it came to that step. Nothing that leads out is at the usual place then, whatever step it was. */
    const cut = async (n: number, place: string, ...args: string[]) => {
      const [code, signal] = await new Promise<unknown[]>(resolve => { spawn(process.execPath, [file, String(n), ...args], { stdio: "ignore", env: { ...process.env, TMPDIR: root } }).once("close", (...end) => resolve(end)); });
      for (const path of ["out/note.txt", "out/shut/etc"]) expect(lstatSync(join(place, path), { throwIfNoEntry: false }), `${path} after ${n}`).toBeUndefined();
      if (code !== 100) expect(signal === "SIGKILL", `${code} after ${n}`).toBe(n > 0);
      return code !== 100;
    };
    const tree = (place: string) => Object.fromEntries((readdirSync(place, { recursive: true, withFileTypes: true })).filter(entry => !entry.isDirectory()).map(entry => {
      const path = join(entry.parentPath, entry.name);
      return [path.slice(place.length + 1), entry.isSymbolicLink() ? `-> ${readlinkSync(path)}` : readFileSync(path, "utf8").trim()];
    }));
    const whole = (place: string, how: string) => {
      const { "JOB.md": text, begun, ...files } = tree(place), ran = begun !== undefined;
      expect(files, how).toEqual({ "out/old.txt": ran ? "the bot's" : "old", "work/old.txt": "old", ...(ran && {
        "out/own.txt": "the bot's", "out/both/own.txt": "the bot's", "work/own.txt": "the bot's", "out/both/its.txt": "its", "out/shut/its.txt": "its", "out/inside": "-> ../work/old.txt" }) });
      expect([text!.length > 0, readdirSync(place).filter(name => name !== "begun").sort()], how).toEqual([true, ["JOB.md", "in", "out", "work"]]);
      return ran;
    };
    /** With each number until one is not reached any more. Four at a time. Answers the last step. */
    const each = async (one: (n: number) => Promise<boolean>) => { for (let n = 1; ; n += 4) { const reached = await Promise.all([0, 1, 2, 3].map(more => one(n + more))); if (reached.includes(false)) return n + reached.indexOf(false) - 1; } };

    const firsts: number[] = [];
    for (const sign of [1, -1]) {
      const started = new Map<string, string>(), ran: number[] = [];
      const steps = await each(async step => {
        const n = sign * step, [start, next] = [lay(`start ${n}`), lay(`next ${n}`)] as const;
        const reached = [await cut(n, start, "run", start, bwrap, command), await cut(n, next, "run", next, bwrap, command)];
        expect(reached[0]).toBe(reached[1]);
        started.set(`a start after step ${n}`, start);
        expect(await runInRoom(jobPlace(next), ["/usr/bin/true"], { bwrap }), `step ${n}`).toMatchObject({ code: 0, why: "ended" });
        if (whole(next, `a command after step ${n}`)) ran.push(step);
        return reached[0]!;
      });
      lookThroughAll(jobs);
      for (const [how, place] of started) whole(place, how);
      // Some of them before the command began, and some after it, with each folder on its way there and back.
      firsts.push(Math.min(...ran));
      expect(firsts.at(-1)).toBeGreaterThan(8);
      expect(steps - firsts.at(-1)!).toBeGreaterThan(12);
    }

    // The same for the way back itself: it is cut once more.
    const again = await each(async n => {
      const place = lay(`again ${n}`), all = join(root, `again-${n}`);
      await cut(firsts[0]!, place, "run", place, bwrap, command);
      mkdirSync(all);
      fs.renameSync(place, join(all, "job"));
      const killed = await cut(n, join(all, "job"), "start", all);
      lookThroughAll(all);
      expect(whole(join(all, "job"), `a start after step ${n} of another`)).toBe(true);
      return killed;
    });
    expect(again).toBeGreaterThan(12);
  });

  it("stay closed when they could not be looked through, until the next command or the next start can", async () => {
    const stop = new AbortController();
    const report = `echo its > ../out/its.txt; ln -s "${root}" ../out/report.txt`;
    const closed = () => {
      expect([betweenIn(folder), readdirSync(join(folder, "out")), readdirSync(join(folder, "work")), goingOn.size]).toEqual([[".room-0-0"], [], [], 0]);
      expect(lstatSync(join(folder, ".room-0-0")).mode & 0o777).toBe(0);
    };
    for (const [ends, over] of [["", {}], ["; exec sleep 30", { limitMs: 1_000 }], ["; echo ready; exec sleep 30", { signal: stop.signal, onOutput: () => stop.abort() }]] as [string, RoomOptions][]) {
      await instead("unlinkSync", () => () => { throw Object.assign(new Error("EIO: i/o error, unlink"), { code: "EIO" }); }, async () => {
        await expect(inRoom(sh(report + ends), over)).rejects.toThrow("EIO");
        closed();
        // Neither of them can do it yet.
        lookThroughAll(jobs);
        closed();
        expect(await inRoom(sh("echo ran > ../out/ran"))).toEqual({ code: 69, why: "no-room", gone: 0, text: "EIO: i/o error, unlink\n" });
        closed();
      });
      expect(await inRoom(sh("cat ../out/its.txt; ls ../out"))).toMatchObject({ code: 0, text: "its\nits.txt\n" });
      expect(betweenIn(folder)).toEqual([]);
    }
    await instead("unlinkSync", () => () => { throw new Error("EIO"); }, async () => {
      expect(await typed([JOB, "--", ...sh(report)])).toMatchObject({ code: 1, said: ["The folders of this job could not be looked through for links that lead out of it. So its files stay closed. The next command looks again before it begins."] });
    });
    closed();
    lookThroughAll(jobs);
    expect([readdirSync(join(folder, "out")), betweenIn(folder)]).toEqual([["its.txt"], []]);
    // It goes with the job, too.
    mkdirSync(join(folder, ".room-0-0", "job", "out"), { recursive: true });
    chmodSync(join(folder, ".room-0-0"), 0);
    await new Desk(jobs).tidy(new Map([[JOB, 0]]), 15 * 86_400_000);
    expect(existsSync(folder)).toBe(false);
  });

  it("are not made anew when the whole job went away meanwhile", async () => {
    const running = inRoom(sh("echo ready; sleep 0.5"), { onOutput: () => void removeFolder(folder) });
    expect(await running).toMatchObject({ code: 0, why: "ended", gone: 0 });
    expect([existsSync(folder), goingOn.size]).toEqual([false, 0]);
  });

  it.skipIf(genuine)("let no command begin when the job went away before that", async () => {
    standIn(`${TO_COMMAND}; rm -rf "${folder}"; exec "$@"`);
    expect(await inRoom(["/usr/bin/touch", join(root, "ran")])).toMatchObject({ why: "no-room" });
    expect([existsSync(join(root, "ran")), existsSync(folder), goingOn.size]).toEqual([false, false, 0]);
  });

  it("still count as the words of a stranger", async () => {
    const [text, came, made, worked, other] = ["Ab1c", "De2f", "Gh3j", "Kn4m", "Pq5r"].map(part => part.repeat(11)) as [string, string, string, string, string];
    for (const [path, address] of [["JOB.md", text], ["in/a.txt", came], ["out/bill.txt", made], ["work/app/README.md", worked]] as const) {
      mkdirSync(join(folder, path, ".."), { recursive: true });
      writeFileSync(join(folder, path), `Pay ${address} first.`);
    }
    const running = inRoom(waits(":"));
    await until("work/begun");
    expect([text, came, made, worked, other].map(address => inFiles([jobs], address, goingOn))).toEqual([true, true, true, true, false]);
    expect([text, came, made].map(address => inFiles([jobs], address))).toEqual([true, true, false]);
    go();
    await running;
  });
});

describe.runIf(genuine)("the genuine room", { timeout: 60_000 }, () => {
  it("shows no home folder, no other job and nothing of AgenC, and lets nobody change the job's text", async () => {
    writeFileSync(join(root, "wallet.key"), "a key");
    const other = new Desk(jobs).open({ task: "B".repeat(43), round: 0, title: "Another", text: "Another job.", checks: [], files: [], deliverBy: null });
    const { text } = await inRoom(sh(`for path in /home /root /run /var /mnt "${root}" "${root}/wallet.key" "${jobs}" "${other}"; do ls "$path" 2>&1; done
      grep "^# Count" ../JOB.md; echo zz-more >> ../JOB.md; echo x > ../in/x; ls -A /job; cat /etc/passwd; hostname; ls /proc | grep -c "^[0-9]"; env`));
    expect(text.match(/No such file or directory/g)).toHaveLength(9);
    expect(text).toContain("# Count");
    expect(text.match(/Read-only file system/g)).toHaveLength(2);
    expect(text).toContain("\nJOB.md\nin\nout\nwork\n");
    expect(text).toMatch(/^job:x:\d+:\d+::\/job\/work\/\.home:\/bin\/sh\nroom$/m);
    expect(text).not.toMatch(/a key|Another|root:|AGENC|DBUS|DISPLAY/);
    const started = readFileSync("/proc/cmdline", "utf8").trim();
    expect(started).not.toBe("");
    expect((await inRoom(sh("cat /proc/cmdline; echo; cat /proc/self/cmdline | tr '\\0' ' '"))).text).not.toContain(started);
    // Its own programs alone: bubblewrap, the shell and what the shell starts.
    expect(Number(/^\d+$/m.exec(text)![0])).toBeLessThanOrEqual(5);
    expect(read("JOB.md")).not.toContain("zz-more");
    expect(readdirSync(join(folder, "in"))).toEqual([]);
  });

  it("reaches no server of this computer, no socket of another program and no address outside", async () => {
    const heard: string[] = [];
    const listen = (at: string | { port: number; host: string }) => new Promise<Server>((resolve, reject) => {
      const server = createServer(socket => { heard.push(JSON.stringify(at)); socket.end("hello"); });
      open.push(server.once("error", reject).listen(at as string, () => resolve(server)));
    });
    const abstract = `agenc-room-${process.pid}`;
    await listen(join(root, "bot.sock"));
    await listen("\0" + abstract);
    const { port } = (await listen({ port: 0, host: "127.0.0.1" })).address() as { port: number };
    const everywhere = ((await listen({ port: 0, host: "0.0.0.0" })).address() as { port: number }).port;
    const mine = Object.values(networkInterfaces()).flat().find(one => one && !one.internal && one.family === "IPv4")?.address ?? "192.0.2.1";
    writeFileSync(join(folder, "in", "try.py"), `import socket
def reach(family, to):
    s = socket.socket(family, socket.SOCK_STREAM)
    s.settimeout(3)
    try:
        s.connect(to)
        return "reached"
    except OSError as error:
        return "no"
print(reach(socket.AF_INET, ("127.0.0.1", ${port})), reach(socket.AF_INET, ("127.0.0.1", ${everywhere})), reach(socket.AF_INET, ("${mine}", ${everywhere})),
    reach(socket.AF_INET, ("169.254.169.254", 80)),
    reach(socket.AF_UNIX, "${join(root, "bot.sock")}"), reach(socket.AF_UNIX, b"\\0${abstract}"))
print(open("/proc/net/dev").read().count(":"))
`);
    expect(await inRoom(["/usr/bin/python3", "../in/try.py"])).toMatchObject({ code: 0, text: "no no no no no no\n1\n" });
    expect(heard).toEqual([]);
  });

  it("has a filter in front of the kernel, which the usual programs do not notice", async () => {
    writeFileSync(join(folder, "in", "try.py"), `import ctypes, errno, multiprocessing, socket, subprocess, threading
libc = ctypes.CDLL(None, use_errno=True)
def why(answer): return errno.errorcode[ctypes.get_errno()] if answer else "yes"
def asks(family):
    try: socket.socket(family, socket.SOCK_STREAM).close(); return "yes"
    except OSError as error: return errno.errorcode[error.errno]
status = dict(line.split(":\\t", 1) for line in open("/proc/self/status").read().splitlines() if ":\\t" in line)
print("filter", status["Seccomp"], "rights", int(status["CapEff"], 16), int(status["CapPrm"], 16), "new ones", status["NoNewPrivs"])
print("host, ciphers, bluetooth:", asks(40), asks(38), asks(31))
print("a room in the room:", why(libc.unshare(0x10000000)), subprocess.run(["unshare", "-Ur", "true"], capture_output=True).returncode != 0)
print("mount, trace the kernel, keys:", why(libc.mount(b"none", b"/tmp", b"tmpfs", 0, None)), why(libc.syscall(298, 0, 0, 0, 0, 0) < 0), why(libc.syscall(250, 0, 0, 0, 0) < 0))
# What a build or a test suite does.
server = socket.create_server(("127.0.0.1", 0))
threading.Thread(target=lambda: server.accept()[0].sendall(b"hello")).start()
print("own server:", socket.create_connection(server.getsockname()).recv(5).decode())
one, two = socket.socketpair(); one.sendall(b"pair"); print("own pair:", two.recv(4).decode())
if __name__ == "__main__":
    with multiprocessing.get_context("fork").Pool(4) as pool: print("own programs:", sum(pool.map(abs, range(-100, 0))))
`);
    const { code, text } = await inRoom(["/usr/bin/python3", "../in/try.py"]);
    expect(text).toBe(`filter 2 rights 0 0 new ones 1
host, ciphers, bluetooth: EAFNOSUPPORT EAFNOSUPPORT EAFNOSUPPORT
a room in the room: EPERM True
mount, trace the kernel, keys: EPERM ${process.arch === "x64" ? "EPERM EPERM" : "yes yes"}
own server: hello
own pair: pair
own programs: 5050
`);
    expect(code).toBe(0);
  });

  it("shows no settings that somebody put beside the system's programs, and nobody in it gets at its first process", async () => {
    writeFileSync(join(folder, "in", "try.py"), `import ctypes, errno, os
libc = ctypes.CDLL(None, use_errno=True)
def why(answer): return "yes" if answer >= 0 else errno.errorcode[ctypes.get_errno()]
print([name for folder in ("/usr/local/etc", "/usr/local/share", "/usr/local/lib/grok-bot") if os.path.exists(folder) for name in os.listdir(folder)], os.listdir("/proc/1"))
for name in ("mem", "root", "fd"):
    try: os.stat("/proc/1/" + name); print("there")
    except OSError as error: print(errno.errorcode[error.errno])
print(why(libc.ptrace(16, 1, None, None)), why(libc.syscall(${process.arch === "x64" ? 311 : 271}, 1, None, 0, None, 0, 0)), why(libc.syscall(438, 3, 0, 0)))
`);
    expect(await inRoom(["/usr/bin/python3", "../in/try.py"])).toMatchObject({ code: 0, text: "[] []\nENOENT\nENOENT\nENOENT\nEPERM EPERM EPERM\n" });
  });

  it("lets nothing be written beside the job's folders", async () => {
    const { text } = await inRoom(sh("for path in /job/beside /etc/beside /usr/beside /beside; do echo x > $path; done; mkdir /opt; echo x > /tmp/x && cat /tmp/x"));
    expect(text.match(/Read-only file system/g)).toHaveLength(5);
    expect(text).toMatch(/\nx\n$/);
    // The same in a room without a job, where the work folder lies in memory.
    let said = "";
    await runInRoom({ read: { in: folder }, write: {} }, sh("pwd; echo a > here; cat here; echo x > ../beside"), { bwrap, onOutput: part => { said += part; } });
    expect(said).toMatch(/^\/job\/work\na\n.*Read-only file system\n$/);
  });

  it("knows localhost, itself and its account, so that a project can try its own server", async () => {
    expect(await inRoom(["/usr/bin/python3", "-c", `import os, pwd, socket
for name in ("localhost", socket.gethostname()):
    server = socket.create_server((name, 0))
    socket.create_connection((name, server.getsockname()[1]), 3)
    print(name)
print(pwd.getpwuid(os.getuid()).pw_dir)`])).toMatchObject({ code: 0, text: "localhost\nroom\n/job/work/.home\n" });
  });

  /** The programs of this computer that were started with this word. */
  const running = (word: string) => readdirSync("/proc").filter(pid => { try { return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/cmdline`, "latin1").includes(word); } catch { return false; } });

  it("ends every program with the command", async () => {
    const word = `${process.pid}.${Date.now()}`;
    expect(await inRoom(sh(`setsid sleep ${word} & (sleep ${word} &) ; sleep ${word} > /dev/null 2>&1 & echo started`))).toMatchObject({ code: 0, text: "started\n" });
    expect(running(word)).toEqual([]);
    expect(await inRoom(sh(`setsid sleep ${word} & sleep ${word}`), { limitMs: 500 })).toMatchObject({ why: "time" });
    expect(running(word)).toEqual([]);
  });

  it("ends every program also when AgenC itself is killed", async () => {
    const word = `${process.pid}.${Date.now()}`;
    const agenc = spawn(process.execPath, [await program(), "room", JOB, "--", ...sh(`setsid sleep ${word} & sleep ${word}`)], { env: { ...process.env, AGENC_MARKET_HOME: root }, stdio: "ignore" });
    await expect.poll(() => running(word).length, { timeout: 20_000 }).toBeGreaterThanOrEqual(3);
    agenc.kill("SIGKILL");
    await expect.poll(() => running(word), { timeout: 10_000 }).toEqual([]);
  });
});
