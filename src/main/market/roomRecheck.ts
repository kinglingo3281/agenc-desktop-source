/**
 * The job room's check run by this app (`MarketHost.recheckRoom`): the program, arguments and environment the wallet
 * uses before it claims a stranger's public job, with this app in the wallet's place (jobRoom/walletLife.ts), so what
 * it finds is kept beside the wallet's own checks (`keepRoomCheckResult`) and read the same way (`readRoomCheck`).
 */
import { spawn } from "node:child_process";
import type { EarnReadiness } from "./earnReadiness.js";
import { MODEL_ADMISSION } from "../../shared/paidAgent.js";

/** A check told to stop closes its virtual computer first; one that has not after this long is ended. */
const STOP_MS = 15_000;

/** Run one check. Resolves once its program is gone, whatever it found or kept; a check told to stop keeps nothing. */
export function runRoomCheck(readiness: EarnReadiness, env: NodeJS.ProcessEnv, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const [command, ...args] = readiness.argv;
    const check = spawn(command!, [...args, MODEL_ADMISSION, "admit", "external", "public"], {
      // The pipe closes with this app, whatever ends it, and that stops the check too.
      stdio: ["ignore", "ignore", "ignore", "pipe"],
      env: { ...env, AGENC_JOB_WALLET_PID: String(process.pid) },
    });
    let kill: NodeJS.Timeout | undefined;
    const stop = (): void => {
      check.kill("SIGTERM");
      kill ??= setTimeout(() => check.kill("SIGKILL"), STOP_MS);
    };
    const timer = setTimeout(stop, readiness.timeoutMs);
    const done = (): void => {
      clearTimeout(timer);
      clearTimeout(kill);
      signal.removeEventListener("abort", stop);
    };
    check.once("error", (error) => { done(); reject(error); });
    check.once("exit", () => { done(); resolve(); });
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
}
