/**
 * Quitting while an agent may be doing a paid job. A job runs its Core session
 * in Core's daemon, which quitting shuts down, and a wallet this app runs as
 * its child ends with the app. So quitting closes the windows at once, then
 * waits until Market has stopped taking new jobs and no agent has one left
 * (`MarketHost.finishPaidJobs`, foreground or background wallet, a quarter of
 * an hour more than the longest job at most), says so in one notification when there is something to wait for,
 * and only then tears down (`tearDown`, which stops Core's daemon). Opening
 * the app again, from anywhere, keeps it open and gives the agents their Earns
 * back (`stayOpen`). When the system itself is ending (shutdown, logout, a
 * SIGTERM) nothing waits: straight to the bounded teardown (`endNow`), so the
 * system is never held up.
 */

export interface PaidJobQuitDeps {
  /** What the person sees goes out of sight at once. */
  readonly hideWindows: () => void;
  /** Resolves when no agent may be doing a paid job, when `cancelled` aborts, or at the longest wait. */
  readonly finishPaidJobs: (waiting: () => void, cancelled: AbortSignal) => Promise<void>;
  /** The one notification; a click on it opens the app again. May throw: nothing else depends on it. */
  readonly notify: (onClick: () => void) => void;
  /** Quit for real: Core's daemon and every other part stop, bounded, then the app exits. */
  readonly tearDown: () => void;
  /** The person opened the app again while the quit waited: show it. */
  readonly show: () => void;
  /** The quit that waited was called off: Market takes jobs again as before. */
  readonly resume?: () => void;
}

export interface PaidJobQuit {
  /** The person quits. A quit already waiting or tearing down is not started again. */
  readonly quit: () => void;
  /** The system is ending: no wait, straight to the teardown, a wait under way included. */
  readonly endNow: () => void;
  /** The person opened the app again: a quit that waits for a paid job ends, and the app stays. True when one did. */
  readonly stayOpen: () => boolean;
  /** A quit is waiting for a paid job. */
  readonly waiting: () => boolean;
  /** The teardown started: the app is going. */
  readonly tearingDown: () => boolean;
}

export function createPaidJobQuit(deps: PaidJobQuitDeps): PaidJobQuit {
  let wait: AbortController | null = null;
  let tearingDown = false;
  const stayOpen = (): boolean => {
    if (wait === null || tearingDown) return false;
    wait.abort();
    wait = null;
    try {
      deps.resume?.();
    } catch {
      // Market says for itself what it could not do.
    }
    return true;
  };
  const tearDown = (): void => {
    if (tearingDown) return;
    tearingDown = true;
    deps.tearDown();
  };
  return {
    quit: () => {
      if (tearingDown || wait !== null) return;
      deps.hideWindows();
      const current = new AbortController();
      wait = current;
      // Said only while this quit still waits; a notification that fails stops nothing.
      const waiting = (): void => {
        if (current.signal.aborted) return;
        try {
          deps.notify(() => {
            if (wait === current && stayOpen()) deps.show();
          });
        } catch {
          // The wait goes on without it.
        }
      };
      // Started at once, so its first look is under way before anything else
      // happens; one that throws at once counts as done looking.
      let finishing: Promise<void>;
      try {
        finishing = deps.finishPaidJobs(waiting, current.signal);
      } catch {
        finishing = Promise.resolve();
      }
      void finishing
        .catch(() => undefined)
        .then(() => {
          if (current.signal.aborted || wait !== current) return;
          wait = null;
          tearDown();
        });
    },
    endNow: () => {
      if (tearingDown) return;
      if (wait !== null) {
        // The system is ending: the wait is called off without giving Earns back, and the teardown runs now.
        wait.abort();
        wait = null;
      }
      try {
        deps.hideWindows();
      } catch {
        // Nothing to hide.
      }
      tearDown();
    },
    stayOpen,
    waiting: () => wait !== null,
    tearingDown: () => tearingDown,
  };
}

/**
 * The system's own ending goes straight to `endNow`: a shutdown or a logout
 * (Electron's `powerMonitor` "shutdown", Linux and macOS) and a SIGTERM.
 * Electron's own SIGTERM handler, set before the app is ready, would only
 * start a quit that waits; a Node handler added once the app is ready takes
 * its place (checked with Electron 33 on macOS and Linux).
 */
export function endWithSystem(
  quit: Pick<PaidJobQuit, "endNow">,
  system: {
    readonly whenReady: () => Promise<unknown>;
    readonly onShutdown: (listener: () => void) => void;
    readonly onSigterm?: (listener: () => void) => void;
  },
): void {
  void system.whenReady().then(() => {
    system.onShutdown(() => quit.endNow());
    (system.onSigterm ?? ((listener) => process.on("SIGTERM", listener)))(() => quit.endNow());
  });
}
