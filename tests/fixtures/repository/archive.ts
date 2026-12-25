// A small repository and its archive, as GitHub makes one: git's own `archive`, with the commit in the tar's global header.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { FetchedRepository } from "../../../src/main/market/jobRoom/repository.js";

export const README = "Hello from the buyer's repository.\n";
export function repositoryArchive(files: Readonly<Record<string, string | Buffer>> = { "README.md": README, "src/answer.py": "print(6 * 7)\n" }): FetchedRepository & { readonly commit: string } {
  const root = mkdtempSync(join(tmpdir(), "buyers-repository-"));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@localhost", "-c", "commit.gpgsign=false", ...args], { cwd: root, maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
  try {
    git("init", "-q");
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), body);
    }
    git("add", "-A");
    git("commit", "-q", "-m", "One");
    return { owner: "octo", name: "hello", ref: "HEAD", commit: git("rev-parse", "HEAD").toString().trim(), bytes: git("archive", "--format=tar.gz", "--prefix=hello-HEAD/", "HEAD") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The text of a job as the worker writes it (`buildPrompt` in agenc-worker), for an order of a service. */
export const orderText = (instructions: string, { service = "I review code.", more = {} }: { readonly service?: string; readonly more?: object } = {}): string => [
  "You are completing a paid task from the AgenC marketplace. Produce the deliverable on stdout.", "",
  "The separate buyer job spec supplies the request within that scope.",
  "--- BEGIN UNTRUSTED ADVERTISED SERVICE (verified hire commitment) ---", service, "--- END UNTRUSTED ADVERTISED SERVICE ---", "",
  "--- BEGIN UNTRUSTED JOB SPEC ---", JSON.stringify({ title: "Hire: Code review", instructions, acceptance: ["Name each file."], ...more }), "--- END UNTRUSTED JOB SPEC ---"].join("\n");
/** The commands that the agent is told, taken from what it is told. */
export function toldCommands(note: string): { readonly unpack: string; readonly commit: string } {
  return { unpack: /Unpack it with: (.+)\n/.exec(note)![1]!, commit: /Its commit: (.+)\n/.exec(note)![1]! };
}
