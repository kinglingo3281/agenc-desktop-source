// Capture the launch and report an update before loading Desktop services.
import { LAUNCH_SNAPSHOT } from "./launchSnapshot.js";
// Then what only Market may read, before anything can start a program.
import "./marketRpcVariable.js";
import { macLock } from "./macEarlyLock.js";
import { guardConsole, redactForLog } from "./logRedaction.js";
import { resolvePrivateCoreRuntime } from "./privateCoreRuntime.js";
import { plainUserAgent } from "./plainUserAgent.js";
import { nativeMarketConfig, closeNativeMarketSessions } from "./outsideAgents/nativeMarket.js";
import { marketBridgePath } from "./outsideAgents/outsideAgentsBoot.js";
/**
 * AgenC Desktop — main process entry.
 *
 * A desktop harness for the AgenC coding agent: the window owns
 * presentation and user decisions; every session, provider call and tool
 * execution lives in the AgenC daemon, reached through @tetsuo-ai/agenc-sdk
 * exactly like the built-in TUI.
 */

import { httpsLink } from "../shared/httpsLink.js";
import { installVoicePermission } from "./voicePermission.js";
// Then the product switches' defaults, before any module reads them.
import "./productSwitches.js";
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  nativeTheme,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
} from "electron";

import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { MEDIA_SCHEME, mediaHandler } from "./mediaProtocol.js";
import { mediaFiles } from "./mediaFiles.js";
import { keepPageToItsFolder } from "./shellFiles.js";
import { DaemonBridge } from "./daemon.js";
import { registerIpc } from "./ipc.js";
import { registerLegalNoticesIpc } from "./legalNotices.js";
import { clearPreviousHolds } from "./market/updateHandover.js";
import { createAppUpdater, registerAppUpdateIpc } from "./appUpdates.js";
import { createUpdateNotifier, electronNotificationPort } from "./appUpdateNotifications.js";
import { createUpdaterLog } from "./updateLog.js";
import type { AppUpdateController } from "./appUpdateController.js";
import { createUpdateInstallSteps } from "./updateInstallSteps.js";
import { UpdateWorkGate } from "./updateWorkGate.js";
import { DESKTOP_CONTROL_WAITS_FOR, UPDATE_BLOCKED, workBlocker, type WorkBlocker } from "./activeWork.js";
import { UPDATE_SHUTDOWN_DEADLINE_MS } from "./runtimeShutdown.js";
import { TerminalHost, registerTerminalIpc } from "./terminal.js";
import { registerLocalModelsIpc } from "./localModelsIpc.js";
import { createMarketHost } from "./market/marketBoot.js";
import { guardShellRequests, shellDocumentUrl, trustedShellSender } from "./trustedSender.js";
import { registerMarketIpc, reviewWarningsEnabled } from "./market/marketIpc.js";
import { CustomAgents } from "./outsideAgents/customAgents.js";
import { outsideAgentsEnabled, registerOutsideAgentsIpc } from "./outsideAgents/outsideAgentsIpc.js";
import { createMarketConnections, createOutsideAgentLauncher, createOutsideChatHost, createPickSignIn, detectAgent } from "./outsideAgents/outsideAgentsBoot.js";
import { registerMarketConnectIpc } from "./outsideAgents/connect/connectIpc.js";
import { makePrivateChatFolder, privateChatsRoot } from "./outsideAgents/privateChats.js";
import { projectSettingsQuestion } from "./outsideAgents/projectSettings.js";
import { worktreeSetupQuestion } from "./worktreeSetup.js";
import { marketSecretExists } from "./market/marketSecrets.js";
import { readMarketNetwork } from "./market/marketHost.js";
import { createDelegationHost, delegationEnabled } from "./delegation/delegationBoot.js";
import { MARKET_EARNING_CHANNEL, MARKET_EVENT_CHANNEL, MARKET_OPEN_CHANNEL, MARKET_STATE_CHANNEL } from "../shared/market.js";
import { createMarketNotifier, electronMarketNoticePort, marketNoticeTarget } from "./market/marketNotices.js";
import { createRoomResultWatch } from "./market/roomResultReady.js";
import { chatCards } from "./market/chatCards.js";
import { workAnswers } from "./market/workAnswers.js";
import { EARNING_WORDS } from "./market/marketEarning.js";
import { createPaidJobQuit, endWithSystem, type PaidJobQuit } from "./paidJobQuit.js";
import { BrowserPane } from "./browserPane.js";
import { BrowserMcpServer } from "./browserMcp.js";
import { DesktopControl } from "./desktopControl.js";
import { DesktopControlAuthority } from "./desktopControlAuthority.js";
import {
  buildApplicationMenuTemplate,
  type MenuShortcuts,
} from "./app-menu.js";
import { showWhenReady, watchWindowVisibility, windowChromeOptions } from "./windowChrome.js";
import { resolvePluginLogo } from "./pluginLogos.js";
import { resolvePackagedAgencHome } from "./privateCoreRuntime.js";
import { synchronizeDockIcon } from "./dockIcon.js";
import { configureSystemHostResolver } from "./hostResolver.js";
import { configureNetworkPrivacyBeforeReady } from "./networkPrivacy.js";
import { hostedMarketLaunch, prepareHostedMarket } from "./hostedMarketLaunch.js";
import { startDesktopRuntime } from "./runtimeStartup.js";
import {
  FIRST_RUN_BACKGROUND_COLOR,
  FIRST_RUN_WINDOW_HEIGHT,
  FIRST_RUN_WINDOW_WIDTH,
  FirstRunStore,
  MAIN_WINDOW_HEIGHT,
  MAIN_WINDOW_MIN_HEIGHT,
  MAIN_WINDOW_MIN_WIDTH,
  MAIN_WINDOW_WIDTH,
  expandWindowAfterFirstRun,
  hasLegacyDesktopEvidence,
} from "./firstRun.js";
// Bundled by electron-vite so both appearances resolve in dev and inside the
// package. The dark asset remains the static Finder/Launchpad icon; the Dock
// follows the app's selected native appearance while AgenC is running.
import darkAppIcon from "../../build/icon.png?asset";
import lightAppIcon from "../../build/icon-light.png?asset";

guardConsole();
configureNetworkPrivacyBeforeReady(app, process.platform);
const startInMarket = prepareHostedMarket(app.commandLine, process.platform, process.argv, process.env);

// Local media in the chat (grok Imagine images, voice notes, videos). Must be registered before app ready.
protocol.registerSchemesAsPrivileged([MEDIA_SCHEME]);
/** Only the app's own window gets this, through its preload, and the media scheme answers nothing without it. */
const mediaKey = randomBytes(24).toString("hex");

process.env.DNT_ELECTRON_DISABLE_SECURITY_WARNINGS = "1";

// Linux shells key the taskbar icon off the window class (the Wayland
// app_id), matched against a .desktop entry — the BrowserWindow `icon`
// is ignored there. Claim our own class instead of Chromium's default.
if (process.platform === "linux") {
  app.setName("AgenC");
  app.commandLine.appendSwitch("class", "AgenC");
}

// Every site the app fetches or shows gets a plain Chrome identity, without
// AgenC, its version or Electron. Set before the first window and the first
// session, so nothing is ever sent with the default.
app.userAgentFallback = plainUserAgent();

const desktopUserDataPath = app.getPath("userData");
for (const folder of ["attachments", "recordings", "chat-pictures"]) mediaFiles.addAppFolder(join(desktopUserDataPath, folder));
const packagedAgencHome = resolvePackagedAgencHome({
  isPackaged: app.isPackaged,
  userDataPath: desktopUserDataPath,
  ...(process.env.AGENC_HOME === undefined
    ? {}
    : { configuredHome: process.env.AGENC_HOME }),
});
if (packagedAgencHome !== undefined) {
  process.env.AGENC_HOME = packagedAgencHome;
}

const bridge = new DaemonBridge();
const desktopAuthority = new DesktopControlAuthority(() => bridge.snapshot.agencHome, () => browserMcp.socketPath);
const browserPane = new BrowserPane();
const terminalHost = new TerminalHost();
const desktopControl = new DesktopControl(() => {
  const blocker = currentWorkBlocker();
  return blocker === null ? null : DESKTOP_CONTROL_WAITS_FOR[blocker];
}, bridge);
const browserMcp = new BrowserMcpServer(browserPane, terminalHost, (args) =>
  bridge.runCli(args),
  desktopControl,
);
browserMcp.setAuthorityProof((config, nonce) => desktopAuthority.signLive(config, nonce));
let mainWindow: BrowserWindow | null = null;
const shellUrl = shellDocumentUrl(app.isPackaged, join(__dirname, "../renderer/index.html"), process.env.ELECTRON_RENDERER_URL);
const trustedMainWindow = trustedShellSender(() => mainWindow, shellUrl);
// Before any handler is registered: every one of them, here and in the files below, answers the shell document only.
guardShellRequests(ipcMain, () => mainWindow, shellUrl);
// The wallet runs as its own process; this holds the only owner connection.
const sendToMainWindow = (channel: string, payload: unknown): void => {
  if (mainWindow !== null && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
};
// The wallet announces a quote before its chat is known. A reused quote can
// also move to another chat without a new wallet event. Refresh the UI only.
chatCards.onNoted = approvalId => {
  sendToMainWindow(MARKET_EVENT_CHANNEL, { type: "approval", approvalId });
};
// A held job's room result that is ready asks for its Submit card by itself (roomResultReady.ts).
const roomResults = createRoomResultWatch({
  call: (method, params) => marketHost.call(method as Parameters<typeof marketHost.call>[0], { ...params, workWatch: true }),
  cards: chatCards,
  answers: workAnswers,
  jobMs: () => marketHost.paidJobMs(),
});
// Set once the app is ready: a desktop notification cannot be made before.
let notifyMarket: ReturnType<typeof createMarketNotifier> | null = null;
let peerNetworkChanged: ReturnType<typeof registerMarketIpc> | undefined;
const marketHost = createMarketHost({
  agencHome: () => bridge.snapshot.agencHome,
  onState: state => {
    peerNetworkChanged?.(state.network);
    sendToMainWindow(MARKET_STATE_CHANNEL, state);
    if (state.status==="ready") void notifyMarket?.catchUp();
  },
  onPanelRead: state => sendToMainWindow(MARKET_STATE_CHANNEL, state),
  onEarning: state => sendToMainWindow(MARKET_EARNING_CHANNEL, state),
  // A chat's setup card runs its steps in Settings > Market, in the rows the person uses by hand.
  showMarketSettings: () => sendToMainWindow("agenc:openSettings", "market"),
  onEvent: event => {
    sendToMainWindow(MARKET_EVENT_CHANNEL, event);
    notifyMarket?.(event);
    roomResults.onEvent(event);
  },
  log: line => console.warn(redactForLog(line)),
});
// Chats reach the wallet through the same private tool channel as the browser
// and terminal tools. Windows attaches a Market-only stdio server.
browserMcp.setMarketHost(marketHost);
// A person's own Claude Code or Codex, in a terminal tab with Market only.
// On unless AGENC_DESKTOP_OUTSIDE_AGENTS=0 (productSwitches.ts): with it off nothing here exists.
const outsideAgents = outsideAgentsEnabled() ? createOutsideAgentLauncher({ browserMcp, marketHost, terminalHost, agentsChanged: () => sendToMainWindow("agenc:outsideAgentsChanged", null) }) : null;
// Chats whose agent is one of them (picked in the composer). Null with the switch off.
const customAgents = outsideAgents !== null && process.env.AGENC_DESKTOP_TIMELINE === "1"
  ? new CustomAgents(join(app.getPath("userData"), "acp-agents.json")) : null;
// The Agent list's sign-in markers and its Sign in: only with both switches on.
const pickSignIn = outsideAgents !== null && process.env.AGENC_DESKTOP_TIMELINE === "1"
  ? createPickSignIn(outsideAgents, { ended: harness => { void outsideChats?.afterSignIn(harness); } }) : null;
const outsideChats = outsideAgents !== null ? createOutsideChatHost(outsideAgents, pickSignIn,
  // Read when a Pi chat starts a turn, after marketConnections below exists.
  () => marketConnections?.isConnected("pi") === true) : null;
// "Connect your agent": the person's own Claude Code or Codex, in its own app, uses Market through this Desktop.
const marketConnections = (outsideAgents !== null || (process.platform === "win32" && process.env.AGENC_DESKTOP_OUTSIDE_AGENTS === "1")) ? createMarketConnections({ browserMcp, marketHost }) : null;
if (process.platform !== "win32") {
  bridge.setRoutineOwnerRegistrar(async owner => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Desktop window is not open.");
    await desktopControl.registerRoutineOwner(mainWindow.id, owner);
  });
  bridge.setRoutineBindingReleaser((routineId, runId, sessionId) => {
    browserMcp.revokeRoutineRun(routineId, runId, sessionId);
  });
  bridge.setDesktopToolConfig((sessionId, cwd, routineRun) => {
    if (!mainWindow || mainWindow.isDestroyed()) throw new Error("Desktop window is not open.");
    return desktopAuthority.authorize(browserMcp.sessionConfig({ sessionId, cwd, windowId: mainWindow.id, routineRun }));
  });
} else {
  bridge.setDesktopToolConfig((session, cwd) => {
    const node = resolvePrivateCoreRuntime()?.nodeCommand;
    if (!node) throw new Error("Install the bundled Windows Market runtime to open this chat.");
    return nativeMarketConfig(browserMcp, marketHost, session, cwd, app.getPath("userData"), node, marketBridgePath());
  });
}
let windowCreationInFlight: Promise<void> | null = null;
const updateWorkGate = new UpdateWorkGate();
let appUpdater: AppUpdateController | null = null;
let desktopQuitting = false;
/**
 * Quitting waits while an agent may be doing a paid job (paidJobQuit.ts).
 * Made with the teardown, once the app has its single-instance lock.
 */
let paidJobQuit: PaidJobQuit | null = null;

/** The person opened AgenC again while its quit waited for a paid job: it stays open. */
function stayOpenAfterAll(): boolean {
  if (paidJobQuit?.stayOpen() !== true) return false;
  desktopQuitting = false;
  return true;
}

/** The one rule both gates use: a scheduled window close and an update install. */
function currentWorkBlocker(): WorkBlocker | null {
  return workBlocker(bridge.snapshot, {
    pendingOperations: updateWorkGate.pending,
    goalRuns: bridge.hasNonterminalGoalRuns,
    openTerminals: terminalHost.hasOpenSessions,
  });
}

function updateInstallationBlocked(): string | null {
  const blocker = currentWorkBlocker();
  return blocker === null ? null : UPDATE_BLOCKED[blocker];
}

// Before the updater quits to install: Market's hand-over, then Core (updateInstallSteps.ts).
const updateInstall = createUpdateInstallSteps({
  market: marketHost,
  gate: updateWorkGate,
  blocked: updateInstallationBlocked,
  stopRuntime: () => Promise.allSettled([bridge.stop(), browserMcp.stop()]).then(results => {
    if (results.some(result => result.status === "rejected")) throw Error("Runtime shutdown failed");
  }),
  startRuntime: () => startDesktopRuntime({ browserMcp, bridge, report: message => console.log(message), stillWanted: () => !desktopQuitting }),
  quitting: () => desktopQuitting,
  shutdownDeadlineMs: UPDATE_SHUTDOWN_DEADLINE_MS,
});
const prepareUpdateInstall = updateInstall.prepare;
const recoverUpdateInstall = updateInstall.recover;

// Capture legacy evidence before app.whenReady() initializes Chromium's
// default session. Local Storage created by the current launch must never be
// mistaken for proof that this profile belonged to an older Desktop build.
const firstRunStore = new FirstRunStore({
  userDataPath: desktopUserDataPath,
  legacyDesktopEvidenceAtStartup: hasLegacyDesktopEvidence(
    desktopUserDataPath,
  ),
});

function getFirstRunStore(): FirstRunStore {
  return firstRunStore;
}

async function createWindowOnce(): Promise<void> {
  // This disk read intentionally happens for every BrowserWindow. A window
  // recreated after onboarding completion must not reuse its compact state.
  const firstRunState = await getFirstRunStore().state();
  const needsOnboarding = firstRunState.needsOnboarding;
  const createdWindow = new BrowserWindow({
    width: needsOnboarding ? FIRST_RUN_WINDOW_WIDTH : MAIN_WINDOW_WIDTH,
    height: needsOnboarding ? FIRST_RUN_WINDOW_HEIGHT : MAIN_WINDOW_HEIGHT,
    minWidth: needsOnboarding ? FIRST_RUN_WINDOW_WIDTH : MAIN_WINDOW_MIN_WIDTH,
    minHeight: needsOnboarding
      ? FIRST_RUN_WINDOW_HEIGHT
      : MAIN_WINDOW_MIN_HEIGHT,
    // Taskbar and window icon. macOS takes it from the app bundle instead.
    icon: darkAppIcon,
    // macOS integrates native traffic lights into the renderer; Linux and
    // Windows are frameless and draw their own window controls.
    ...windowChromeOptions(process.platform),
    // Avoid a white compositor flash before the compact renderer paints.
    ...(needsOnboarding && process.platform !== "linux"
      ? { backgroundColor: process.platform === "win32" ? "#000000" : FIRST_RUN_BACKGROUND_COLOR }
      : {}),
    show: false,
    // The window menu duplicates in-app surfaces (Settings covers the
    // daemon actions); Alt still reveals it for shortcuts/devtools.
    autoHideMenuBar: true,
    title: "AgenC",
    webPreferences: {
      preload: join(__dirname, "../preload/index.cjs"),
      // Timeline basics stay off unless the app was started with the switch.
      additionalArguments: [`--agenc-media-key=${mediaKey}`, ...(process.env.AGENC_DESKTOP_TIMELINE === "1" ? ["--agenc-desktop-timeline"] : [])],
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Chat and terminal updates still need the renderer's frame callbacks
      // when the OS window is hidden, minimized or covered.
      backgroundThrottling: false,
    },
  });
  mainWindow = createdWindow;
  noticeTarget.reset();
  createdWindow.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
    if (mainWindow === createdWindow && mainFrame && !inPlace) noticeTarget.reset();
  });

  // Same explicit lifecycle on macOS, Linux and Windows. Minimize keeps the
  // existing app/daemon alive; this never installs a hidden background service.
  let closingRemoteDecision = false;
  createdWindow.on("close", event => {
    if (appUpdater?.keepInstallWindow(updateInstall.quitReady())) {
      event.preventDefault();
      return;
    }
    if (desktopQuitting || !bridge.hasDesktopRemoteConnections) return;
    event.preventDefault();
    if (closingRemoteDecision) return;
    closingRemoteDecision = true;
    void dialog.showMessageBox(createdWindow, {
      type: "question", title: "Telegram agents are running",
      message: "Keep AgenC running for your Telegram agents?",
      detail: "Minimizing keeps this app and its Core online. Stopping turns off the Telegram agents started here. Quitting AgenC stops them too.",
      buttons: ["Keep running", "Stop agents and close", "Cancel"], defaultId: 0, cancelId: 2,
    }).then(async result => {
      if (createdWindow.isDestroyed()) return;
      if (result.response === 0) createdWindow.minimize();
      if (result.response === 1) { await bridge.stopDesktopRemoteConnections(); createdWindow.close(); }
    }).catch(() => {
      if (!createdWindow.isDestroyed()) void dialog.showMessageBox(createdWindow, { type: "error", message: "The Telegram agents could not be stopped. Try again from Connections, or quit AgenC." });
    }).finally(() => { closingRemoteDecision = false; });
  });

  showWhenReady(createdWindow);

  // Chromium reports the unthrottled document as visible. Publish the native
  // state for UI effects that only run on screen, including voice capture.
  watchWindowVisibility(createdWindow, process.platform, (visible) => {
    if (createdWindow.isDestroyed() || createdWindow.webContents.isDestroyed()) return;
    browserPane.setWindowVisible(visible);
    createdWindow.webContents.send("agenc:windowVisibilityChanged", visible);
  });

  // macOS removes its traffic-light controls while a window is fullscreen.
  // The renderer uses this state to reclaim that titlebar space for the
  // sidebar toggle. Keep the source of truth in BrowserWindow rather than
  // inferring it from viewport dimensions, which also change on maximize.
  const publishFullscreenState = (): void => {
    if (
      createdWindow.isDestroyed() ||
      createdWindow.webContents.isDestroyed()
    ) {
      return;
    }
    createdWindow.webContents.send(
      "agenc:windowFullscreenChanged",
      createdWindow.isFullScreen(),
    );
  };
  createdWindow.on("enter-full-screen", publishFullscreenState);
  createdWindow.on("leave-full-screen", publishFullscreenState);

  // Shells outlive nothing: closing the window they belong to kills them.
  const windowId = createdWindow.id;
  createdWindow.on("closed", () => {
    closeNativeMarketSessions();
    browserMcp.revokeWindow(windowId);
    bridge.resetDesktopToolBindings();
    desktopControl.dispose();
    browserPane.destroy();
    terminalHost.killForWindow(windowId);
    if (mainWindow === createdWindow) mainWindow = null;
  });

  browserPane.attach(
    createdWindow,
    (state) => {
      if (!createdWindow.webContents.isDestroyed()) {
        createdWindow.webContents.send("agenc:browserState", state);
      }
    },
    (text) => {
      if (!createdWindow.webContents.isDestroyed()) {
        createdWindow.webContents.send("agenc:browserContext", { text });
      }
    },
    (path) => {
      if (!createdWindow.webContents.isDestroyed()) {
        createdWindow.webContents.send("agenc:browserContext", { image: path });
      }
    },
  );
  browserPane.onCover((still) => {
    if (!createdWindow.webContents.isDestroyed()) {
      createdWindow.webContents.send("agenc:browserCover", still);
    }
  });

  installVoicePermission(createdWindow.webContents, shellUrl);

  // The shell window never navigates away from the app. Without this a
  // file dragged onto the window (or any stray link) replaces the whole
  // UI with a file listing — which reads as a full crash.
  createdWindow.webContents.on("will-navigate", (event, url) => {
    if (url !== shellUrl) event.preventDefault();
  });

  // Links go to the OS browser, never an in-app Electron shell, unless the
  // user asked for the browser panel to catch them.
  createdWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (browserPane.openLinksInPanel && /^https?:\/\//i.test(url)) {
      browserPane.setVisible(true);
      void browserPane.navigate(url).catch(() => {});
    } else {
      const target = httpsLink(url);
      if (target) void shell.openExternal(target);
    }
    return { action: "deny" };
  });

  void createdWindow.loadURL(shellUrl);
}

const noticeTarget = marketNoticeTarget(async () => {
  await createWindow();
  if (!mainWindow || mainWindow.isDestroyed()) {
    noticeTarget.reset();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}, job => mainWindow?.webContents.send(MARKET_OPEN_CHANNEL, job));

function createWindow(): Promise<void> {
  if (mainWindow !== null && !mainWindow.isDestroyed()) {
    return Promise.resolve();
  }
  if (windowCreationInFlight !== null) return windowCreationInFlight;

  const operation = createWindowOnce().finally(() => {
    if (windowCreationInFlight === operation) windowCreationInFlight = null;
  });
  windowCreationInFlight = operation;
  return operation;
}

function buildMenu(shortcuts?: MenuShortcuts): Menu {
  return Menu.buildFromTemplate(
    buildApplicationMenuTemplate({
      platform: process.platform,
      appName: app.name,
      shortcuts,
      actions: {
        newSession: () => mainWindow?.webContents.send("menu:new-session"),
        modelPicker: () => mainWindow?.webContents.send("menu:model-picker"),
        reconnect: () => { void updateWorkGate.run(() => bridge.reconnect()).catch(() => {}); },
        reloadDaemon: () => { void updateWorkGate.run(() => bridge.reloadDaemon()).catch(() => {}); },
        openAbout: () =>
          void shell.openExternal("https://github.com/tetsuo-ai/agenc-core"),
        openNotices: () => mainWindow?.webContents.send("menu:open-notices"),
      },
    }),
  );
}

const gotLock = macLock ?? app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  try { clearPreviousHolds(join(desktopUserDataPath, "wallet", "mainnet")); }
  catch { console.warn("market: could not clear an earlier update hold"); }
  // Launching the app again surfaces the existing window (or recreates
  // it if it somehow got lost) instead of a silent no-op.
  app.on("second-instance", (_event, argv) => {
    stayOpenAfterAll();
    // The running process keeps its original keyring and profile.
    if (hostedMarketLaunch(process.platform, argv) && !app.commandLine.hasSwitch("use-mock-keychain")) {
      void noticeTarget.open().catch(() => console.warn("Could not open Market in the running app"));
      return;
    }
    if (mainWindow === null || mainWindow.isDestroyed()) {
      void createWindow();
      return;
    }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  void app.whenReady().then(() => {
    configureSystemHostResolver(app, process.platform);
    keepPageToItsFolder(session.defaultSession, shellUrl);
    protocol.handle(MEDIA_SCHEME.scheme, mediaHandler(mediaKey, mediaFiles, resolvePluginLogo));
    // BrowserWindow's `icon` is ignored on macOS. Keep the running Dock icon
    // legible in both native appearances and cover electron-vite development,
    // where no application bundle exists to provide an icon.
    if (process.platform === "darwin") {
      try {
        const stopSynchronizingDockIcon = synchronizeDockIcon({
          dock: app.dock,
          appearance: nativeTheme,
          darkIcon: darkAppIcon,
          lightIcon: lightAppIcon,
        });
        app.once("will-quit", stopSynchronizingDockIcon);
      } catch {
        // A missing dock (headless CI) is not worth failing startup over.
      }
    }
    Menu.setApplicationMenu(buildMenu());
    // The renderer pushes the user's configured accelerators on boot and
    // whenever they change in Settings → Shortcuts.
    ipcMain.handle(
      "agenc:setMenuShortcuts",
      (event, shortcuts: MenuShortcuts) => {
        event.sender.setIgnoreMenuShortcuts(shortcuts.suspended === true);
        if (shortcuts.suspended !== true) Menu.setApplicationMenu(buildMenu(shortcuts));
      },
    );
    ipcMain.handle("agenc:firstRunState", () => getFirstRunStore().state());
    ipcMain.handle("agenc:runtimeReadiness", () => bridge.runtimeReadiness);
    ipcMain.handle("agenc:completeFirstRun", async (event) => {
      const readinessGeneration = bridge.captureRuntimeReadiness();
      if (readinessGeneration === null) {
        throw new Error("AgenC Core is still preparing its local runtime");
      }
      // Setup waits for Core only. The speech model is downloaded later, when
      // the person asks for it (Settings, or the note where voice is offered).
      const shouldExpand = (await getFirstRunStore().state()).needsOnboarding;
      // Persistence is the commit point. If it fails, leave both renderer and
      // native window in first-run mode so the action can be retried safely.
      await getFirstRunStore().complete();
      if (!bridge.runtimeReadinessIsCurrent(readinessGeneration)) {
        await getFirstRunStore().revokeCompletion();
        throw new Error("AgenC Core lost readiness while setup was finishing");
      }
      if (!shouldExpand) return;

      const window = BrowserWindow.fromWebContents(event.sender);
      if (window === null || window.isDestroyed()) return;
      const workArea = screen.getDisplayMatching(window.getBounds()).workArea;
      expandWindowAfterFirstRun(window, workArea);
    });
    // Setup's way out when Core cannot start (a Windows Core launcher this app
    // cannot run, for one): setup ends without Core, the window takes its full
    // size, and the app opens where the reconnect rescue and Settings are.
    ipcMain.handle("agenc:openAnywayFirstRun", async (event) => {
      if (!(await getFirstRunStore().state()).needsOnboarding) return;
      await getFirstRunStore().openAnyway();
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window === null || window.isDestroyed()) return;
      expandWindowAfterFirstRun(window, screen.getDisplayMatching(window.getBounds()).workArea);
    });
    registerIpc(bridge, browserPane, updateWorkGate, trustedMainWindow, outsideChats, () => terminalHost.openFolders(), async (question, signal) => {
      if (mainWindow === null || mainWindow.isDestroyed()) return null;
      const { response } = await dialog.showMessageBox(mainWindow, { type: "question", noLink: true, signal, ...worktreeSetupQuestion(question) });
      return response === 0;
    });
    registerLegalNoticesIpc(trustedMainWindow);
    // Handing work to another agent as a Market job (AGENC_DESKTOP_TIMELINE=1 only; nothing exists with it off).
    if (delegationEnabled() && process.platform !== "win32") {
      const delegation = createDelegationHost({ bridge, outside: outsideChats, marketHost, userDataPath: app.getPath("userData"), isTrustedSender: trustedMainWindow });
      browserMcp.setDelegationHost(delegation);
      app.once("will-quit", () => delegation.dispose());
    }
    // Windows routes toast notifications through the shortcut's AppUserModelID,
    // which electron-builder sets to the appId on the installed shortcuts.
    if (process.platform === "win32") app.setAppUserModelId("ai.tetsuo.agenc.desktop");
    const openUpdateSettings = (): void => {
      // Opening the app from a notice keeps it open, even while its quit waited for a paid job.
      stayOpenAfterAll();
      if (mainWindow === null || mainWindow.isDestroyed()) return;
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      mainWindow.webContents.send("agenc:openSettings", "general");
    };
    // One log for the updater and its notices: updates.log tells the whole story.
    const updatesLog = createUpdaterLog(join(desktopUserDataPath, "updates.log"));
    const updater = marketHost.prepareUpdateCapability().then(() => createAppUpdater({ installationBlocked: updateInstallationBlocked,
      prepareInstall: prepareUpdateInstall, recoverInstall: recoverUpdateInstall, launch: LAUNCH_SNAPSHOT, log: updatesLog,
      observe: createUpdateNotifier(electronNotificationPort(), openUpdateSettings,
        join(desktopUserDataPath, "update-notifications.json"), message => updatesLog.info(message)) }));
    registerAppUpdateIpc(updater, trustedMainWindow);
    void updater.then(controller => {
      appUpdater = controller;
      if (desktopQuitting) controller.dispose();
      else controller.start();
    });
    registerTerminalIpc(terminalHost, updateWorkGate, undefined, (windowId, sessionId) => {
      if (mainWindow?.id !== windowId || mainWindow.isDestroyed()) return null;
      const session = bridge.snapshot.sessions.find(entry => entry.sessionId === sessionId);
      return session?.cwd && session.status !== "closed" ? { windowId, sessionId, cwd: session.cwd } : null;
    });
    // The shell document owns local-model tools and the Market wallet.
    registerLocalModelsIpc(trustedMainWindow);
    peerNetworkChanged = registerMarketIpc(marketHost, trustedMainWindow, () => {
      if (marketHost.state.status === "ready") void notifyMarket?.catchUp();
    });
    marketHost.onWalletReplaced=()=>marketConnections?.walletReplaced("mainnet");
    marketHost.onKeysOpened = () => bridge.invalidateCliReads();
    registerMarketConnectIpc(marketConnections, trustedMainWindow);
    void marketConnections?.renewEntries();
    registerOutsideAgentsIpc({
      launcher: outsideAgents,
      customAgents,
      chats: outsideChats,
      signIn: pickSignIn,
      ...(process.env.AGENC_DESKTOP_TIMELINE === "1" ? { makeWorktree: (cwd, hint, checkPath) => bridge.prepareOutsideWorktree(cwd, hint, checkPath) } : {}),
      // A chat with no project: a private empty folder of its own, beside Desktop's folder (privateChats.ts).
      privateFolder: (chat, check) => makePrivateChatFolder(privateChatsRoot(desktopUserDataPath), chat, { check }),
      detect: detectAgent,
      askProjectSettings: async (windowId, project) => {
        const window = BrowserWindow.fromId(windowId);
        if (window === null || window.isDestroyed()) return "cancel";
        const { response } = await dialog.showMessageBox(window, { type: "question", noLink: true, ...projectSettingsQuestion(project) });
        return (["use", "without", "cancel"] as const)[response] ?? "cancel";
      },
      trustedWindow: event => mainWindow && trustedMainWindow(event) ? mainWindow.id : null,
    });
    // A delivery, a hire waiting for a yes and pay that came in are announced
    // even with the window in the background. Clicking one opens Market.
    ipcMain.handle("agenc:market:openReady", event => {
      if (trustedMainWindow(event)) noticeTarget.subscribed();
    });
    notifyMarket = createMarketNotifier({
      port: electronMarketNoticePort(),
      reviewWarnings: reviewWarningsEnabled,
      call: (method, params) => marketHost.call(method, params),
      offerAsks: () => marketHost.offers.asks(),
      offerOutcome: id => marketHost.offers.notice(id),
      awaitingPublication: () => marketHost.offers.awaitingPublication(),
      readInbox: async () => {
        const response=await marketHost.call("jobs.inbox",{});
        if (!response.ok) throw new Error(response.error.message);
        return (response.result as {actions:import("./../vendor/agenc-wallet/business.js").JobAction[]}).actions;
      },
      openMarket: job => {
        stayOpenAfterAll();
        void noticeTarget.open(job).catch(() => console.warn("Could not open Market from a notification"));
      },
      appFocused: () => mainWindow !== null && !mainWindow.isDestroyed() && mainWindow.isFocused(),
      historyFile: join(desktopUserDataPath, "wallet", "notices.json"),
    });
    app.once("will-quit",()=>{ notifyMarket?.dispose(); roomResults.dispose(); });
    if(marketHost.state.status==="ready") void notifyMarket.catchUp();
    // A wallet that already holds real money keeps working without the panel
    // being opened: approvals arrive, unstarted jobs are cancelled, deposits return.
    if (marketSecretExists(desktopUserDataPath) && readMarketNetwork(desktopUserDataPath) === "mainnet") {
      void marketHost.ensureStarted();
    }
    desktopControl.register();
    terminalHost.onRequestOpen((kind) => {
      mainWindow?.webContents.send(
        kind === "pane" ? "agenc:terminalOpen" : "agenc:terminalNewTab",
      );
    });
    if (startInMarket) {
      void noticeTarget.open().catch(() => console.warn("Could not open Market at startup"));
    } else {
      void createWindow();
    }
    // The agent reaches the browser pane through a loopback MCP server;
    // publish its registration before Core reads config for the first session.
    // Browser MCP remains optional: failure is reported and daemon startup
    // continues so the rest of Desktop stays usable.
    const runtimeStartup = startDesktopRuntime({
      browserMcp,
      bridge,
      report: (message) => console.log(message),
      stillWanted: () => !desktopQuitting,
    });
    void runtimeStartup.then(() => {
      // The cold start already registered before the first connection. Install
      // this listener afterwards so only real reconnects repeat registration;
      // doing it on the first connection would reopen the same config race.
      bridge.onConnected(() => {
        void browserMcp.registerWithDaemon().catch(() => {});
      });
    });

    app.on("activate", () => {
      if (stayOpenAfterAll() && mainWindow !== null && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
        return;
      }
      if (BrowserWindow.getAllWindows().length === 0) void createWindow();
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  // Keep the paid job's dependencies alive until the wallet reaches its checkpoint.
  const tearDown = async (): Promise<void> => {
    const { stopCore, release } = await marketHost.beforeCoreShutdown();
    appUpdater?.dispose();
    terminalHost.killAll();
    void outsideChats?.dispose();
    outsideAgents?.dispose();
    marketConnections?.dispose();
    browserMcp.revokeMarketOnly();
    browserPane.destroy();
    for (const window of BrowserWindow.getAllWindows()) window.hide();
    // Market goes last: a wallet in the background gives its agents their
    // Earns back only once Core's daemon is down, so no new job's Core session
    // starts in a daemon that is stopping (marketHost.stop).
    const stopAll = Promise.allSettled([stopCore && bridge.stop(), browserMcp.stop(), desktopAuthority.dispose()])
      .then(() => marketHost.stop());
    // Also bounds a daemon this app is still starting, which needs time to
    // come up before it can be shut down.
    const deadline = new Promise((resolveDone) => setTimeout(resolveDone, 15_000));
    void Promise.race([stopAll, deadline]).finally(() => {
      // Still starting at the deadline: stop the daemon that start brought up.
      if (stopCore && bridge.startInFlight) bridge.terminateStartingDaemon();
      // A new Desktop clears previous holds when it gets this lock.
      try { release(); } finally {
        app.releaseSingleInstanceLock();
        app.exit(0);
      }
    });
  };
  // A paid job runs its Core session in Core's daemon, and a wallet this app
  // runs ends with it: while an agent may be doing one, in this app's wallet
  // or in the background, the windows go and the app, Core's daemon included,
  // keeps running until the job is done (marketHost.finishPaidJobs, a little
  // over the longest job at most), said once in a notification. Opening the app again
  // keeps it open.
  const quitting = createPaidJobQuit({
    hideWindows: () => {
      for (const window of BrowserWindow.getAllWindows()) window.hide();
    },
    finishPaidJobs: (waiting, cancelled) => marketHost.finishPaidJobs(waiting, cancelled),
    notify: (onClick) => electronMarketNoticePort()?.show(EARNING_WORDS.quitTitle, EARNING_WORDS.quitBody, onClick),
    tearDown,
    resume: () => marketHost.resumeAfterQuit(),
    show: () => {
      desktopQuitting = false;
      if (mainWindow === null || mainWindow.isDestroyed()) {
        void createWindow();
        return;
      }
      mainWindow.show();
      mainWindow.focus();
    },
  });
  paidJobQuit = quitting;
  // System termination skips the interactive quit. Teardown keeps Core
  // available until the wallet reaches its paid checkpoint.
  endWithSystem(quitting, {
    whenReady: () => app.whenReady(),
    onShutdown: (listener) => powerMonitor.on("shutdown", listener),
  });
  app.on("before-quit", (event) => {
    if (appUpdater?.keepInstallWindow(updateInstall.quitReady())) {
      event.preventDefault();
      return;
    }
    desktopQuitting = true;
    if (updateInstall.quitReady()) {
      // Let Squirrel/AppImage finish its native install/relaunch. app.exit()
      // here would bypass the updater's own quit lifecycle.
      appUpdater?.dispose();
      terminalHost.killAll();
      void outsideChats?.dispose();
      outsideAgents?.dispose();
      marketConnections?.dispose();
      browserPane.destroy();
      void desktopAuthority.dispose().catch(() => {});
      void marketHost.stop().catch(() => {});
      return;
    }
    // A second quit while it waits for a paid job or tears down must not exit
    // early; the teardown's own completion or deadline makes the final exit.
    event.preventDefault();
    quitting.quit();
  });
}
