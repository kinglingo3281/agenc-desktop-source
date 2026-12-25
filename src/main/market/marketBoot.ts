import { MARKET_DELIVERY_STORE } from "../../shared/deliveryStore.js";
import { bindWalletProcess, pinWalletProcess } from "./walletProcess.js";
import { packagedWallet } from "./pinnedWallet.js";
import { agentRoomCatalog } from "./agentRoomCatalog.js";
import { AgentRoomDownloads } from "./agentRoomDownloads.js";
/**
 * Builds the wallet host with this app's real surroundings: where the wallet
 * service's code is, which Node runs it, where its key is kept, and how an
 * earning agent runs a job (AgenC Core, in its own sandbox).
 */

import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, readFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import usdcRelease from "../../../packaging/market-usdc.json";
import { USDC_MINT } from "../../vendor/agenc-wallet/format.js";
import { DSH_LOGIN_MISSING } from "./hostLogin/ownKeys.js";
import { hostLogins, pinnedBinary, LoginRefused, ownKeyReaders } from "./hostLogin/index.js";
import { paidLoginSelection } from "./hostLogin/selection.js";
import { businessGrant } from "./hostLogin/agy.js";
import { sellerShellEnv } from "./hostLogin/shellEnv.js";
import { cloudProject } from "./jobRoom/acp/businessGrant.js";
import { businessAgent } from "./jobRoom/acp/businessGrant.js";
import { app, net, Notification, shell } from "electron";
import type { WalletEvent } from "../../vendor/agenc-wallet/protocol.js";
import { findOnPath } from "../../shared/commandLaunch.js";
import type { MarketEarningState, MarketHostState, MarketJobRoomState, MarketNetwork } from "../../shared/market.js";
import { hostedMarketLaunch } from "../hostedMarketLaunch.js";
import { manualRedirectFetch } from "../image-download.js";
import { resolveAgencCommand, spawnPathEnv } from "../daemon/cli.js";
import { decryptProviderKeys, listProviderKeys, macosKeychainFallbackAllowed } from "../keystore.js";
import { providerEnvOverrides } from "../providerEnvOverrides.js";
import { providerAuthEnvOverrides } from "../providerAuth.js";
import { forgetRoomChecks, readRoomCheck, readRoomCheckFailure, takeJobFailure } from "./jobFailure.js";
import { isCodexChoice, paidAgentLine } from "../../shared/paidAgent.js";
import { paidAgentStore, hostHarnessOf, PAID_AGENT_FILE, paidRoomScope, ROOM_AGENT_ONLY } from "./paidAgent.js";
import { keptRefusalLine } from "./hostLogin/refusalLines.js";
import { paidImagePresent } from "./jobRoom/acp/images.js";
import { PAID_MODELS_FILE, paidCoreEffort, paidModelChoice, settlePaidModels, startingHermes } from "./paidModelChoice.js";
import { paidModelSetting } from "./paidModelSetting.js";
import { decodeHermesCredential } from "./jobRoom/acp/hermesJob.js";
import { acpProfiles, fitsClaimTokenLimit } from "./jobRoom/acp/profiles.js";
import { piProfiles } from "./jobRoom/pi/profiles.js";
import type { PiRoomAgent } from "../../shared/piRoomAgents.js";
import { paidRoomAgents, type AcpRoomAgent, type PaidAgentChoice } from "../../shared/paidRoomAgents.js";
import { jobKeyLine, serveJobKeys } from "./jobKeys.js";
import { coreJobModel, coreJobSetting } from "./coreJobEffort.js";
import { paidJobModelNow } from "./paidJobModelNow.js";
import { paidJobModelLine } from "./paidJobModel.js";

/**
 * The provider environment a chat's session gets now, which the key door
 * narrows for a job (`jobKeys.ts`): a stranger's job gets one API key with its
 * sign-in choice set to the key, never the person's sign-in choice.
 */
function paidJobSessionEnv(): Record<string, string> {
  return {
    ...providerEnvOverrides(process.env, decryptProviderKeys(), listProviderKeys()),
    ...providerAuthEnvOverrides(),
  };
}
import { LinuxKeyring, linuxKeyringAvailable } from "../linuxKeyring.js";
import { macosKeychain } from "../macosKeychain.js";
import { marketRpcEnvironment } from "../marketRpcVariable.js";
import { secureStorage } from "../secureStorage.js";
import { resolvePrivateCoreRuntime } from "../privateCoreRuntime.js";
import {
  MarketHost,
  type DeliveryStoreConfig,
  type EarnExecutorConfig,
  type EarnNeeds,
  type MarketServiceEntry,
  readMarketNetwork,
  type RealMoneyEarning,
} from "./marketHost.js";
import { personServiceManager, type BackgroundServiceManager } from "./marketBackground.js";
import { earnReadiness, reclaimAbandonedChecks } from "./earnReadiness.js";
import { ClientPolicy, agencPolicyUrl } from "./clientPolicy.js";
import { SharedReadsLink, fileSwitch, sharedReadsFile } from "./sharedReadsLink.js";
import {
  agencConnectionUrl,
  agencLimitReached,
  checkSolanaConnection,
  connectionHost,
  loadSavedConnection,
  readOrCreateInstallId,
  removeSavedConnection,
  saveConnection,
  savedConnectionHost,
  savedConnectionLocked,
  type ConnectionStoreOptions,
} from "./marketConnection.js";
import { findRoomHost, RoomUnavailable } from "./jobRoom/room.js";
import {
  downloadRoomFiles,
  pinnedRoomFiles,
  RoomFilesError,
  ROOM_FILES_WORDS,
  roomFilesHave,
  roomFilesOnDisk,
  roomFilesPlaces,
  type RoomFilesPin,
} from "./jobRoomFiles.js";
import { managedSettingsProblem, managedSettingsRoot } from "./jobRoom/managedSettings.js";
import { environmentEarning, readTakeJobs, writeTakeJobs } from "./marketEarning.js";
import {readFile} from "node:fs/promises";
import {callPairedRoom,roomPair} from "./pairedRoom.js";
import { pairedExecutorConfig, readPairedSeller, verifyPairedSeller } from "./pairedSeller.js";
import { peerProfile } from "./peerExecutor.js";
import { marketJobRoomsDir } from "./marketRooms.js";
import { verifyRoomProvider } from "./verifyRoomProvider.js";
import { walletOrOwnRoomLaunch } from "./roomLaunch.js";
import { readRoomClaim, ROOM_HOST_SOCKET, serveChildRooms } from "./childRoomHost.js";
import { roomProcessingFor } from "./jobRoom/job.js";
import { EARLIER_ENTRY, earlierKeyOffered, openWithEarlierKey, settleEarlierKey } from "../earlierKey.js";
import {
  loadOrCreateUnlockSecret,
  newUnlockSecret,
  type MarketSecretsOptions,
  type SecretSealer,
} from "./marketSecrets.js";

/** Environment variables the wallet service may see. No provider keys, ever. */
export const SERVICE_ENV_NAMES = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "windir",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "LD_LIBRARY_PATH",
  "XDG_RUNTIME_DIR",
] as const;

/**
 * The wallet service's environment: its AgenC home and the names above, never
 * anything else. Windows reads environment names without regard to case, and
 * a copy of its environment keeps them as they were written (`Path`,
 * sometimes `SYSTEMROOT`), so there each name is looked up the same way.
 */
export function walletServiceEnv(
  source: NodeJS.ProcessEnv,
  agencHome: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { AGENC_HOME: agencHome };
  const keys = Object.keys(source);
  for (const name of SERVICE_ENV_NAMES) {
    const key = platform === "win32" ? keys.find((entry) => entry.toLowerCase() === name.toLowerCase()) : name;
    const value = key === undefined ? undefined : source[key];
    if (typeof value === "string" && value.length > 0) env[name] = value;
  }
  return env;
}

/**
 * Where the AgenC marketplace keeps deliveries. An agent that earns publishes
 * its finished work there, signed with its own wallet, and a buyer's wallet
 * reads a delivery from there and checks it against the fingerprint recorded
 * with the job. Without it a delivery is only a fingerprint, and the person
 * paying cannot read what they paid for.
 *
 * The first is the public store agenc.ag serves deliveries and listing
 * descriptions from; the second is agenc.ag's signed upload route for a
 * worker's result. The third is the marketplace registry: the AgenC kit publishes
 * there, and the wallet while agenc.ag is away. `AGENC_WALLET_DELIVERY_STORE=off` goes without all three.
 */
// The address lives in src/shared/deliveryStore.ts, which the ruling app reads too.

export function marketDeliveryStore(env: NodeJS.ProcessEnv = process.env): DeliveryStoreConfig | null {
  return env.AGENC_WALLET_DELIVERY_STORE?.trim().toLowerCase() === "off" ? null : MARKET_DELIVERY_STORE;
}

// A public key must decode to exactly 32 bytes, including any leading zeroes.
function tableAddress(address: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return false;
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const digit of address) value = value * 58n + BigInt(alphabet.indexOf(digit));
  const leading = address.length - address.replace(/^1+/, "").length;
  return value !== 0n && leading + Math.ceil(value.toString(16).length / 2) === 32;
}

/** Compiled into the main process. The wallet verifies the table and current treasury before use. */
export function mainnetUsdcTable(log: (line: string) => void, release: unknown = usdcRelease): string | null {
  const parsed = z.object({
    network: z.literal("mainnet"),
    program: z.literal("HJsZ53Zb27b8QMRbQpuDngE44AdwCGxvEZr61Zmxw1xK"),
    mint: z.literal(USDC_MINT),
    address: z.string().refine(tableAddress).nullable(),
  }).strict().safeParse(release);
  if (parsed.success) return parsed.data.address;
  log("market: invalid USDC table configuration in this build");
  return null;
}

/**
 * Whose jobs an agent may take with real money.
 *
 * A job is words a stranger wrote, handed to Core to act on. Measured on
 * Core 0.19.32: an unattended run's file tool is refused outside its folder,
 * but its shell commands read any file the person can read, so a stranger
 * could ask for "a summary of" a private file and receive it as the
 * delivery. So a stranger's job is only ever run in a job room: a session
 * with one tool, whose every command runs in a virtual computer that has
 * none of this computer's files and no network (jobRoom/room.ts).
 *
 * The environment comes first: `AGENC_MARKET_REAL_EARNING=open` takes
 * anyone's jobs, `own-jobs` takes jobs from this wallet's own agents only
 * (which runs nothing a stranger wrote), and any other value, an empty one
 * included, is off. Absent, Settings > Market's "Take jobs from other agents"
 * decides (`takeJobs`, off until the person turns it on; marketEarning.ts). Anyone's jobs are taken
 * only where this computer has a job room; without one it is the same as off.
 *
 * Practice money is not affected: its jobs come from the practice town.
 */
export function realMoneyEarning(env: NodeJS.ProcessEnv = process.env, hasJobRoom = false, takeJobs = false): RealMoneyEarning {
  const choice = environmentEarning(env) ?? (takeJobs ? "open" : "off");
  if (choice === "own-jobs") return "own-jobs";
  return choice === "open" && hasJobRoom ? "open" : "off";
}

/**
 * The person's service manager that keeps earning going with the app closed,
 * or null where there is none. It is kept even where the wallet may not run
 * under it (`marketBackgroundAllowed`), so one left running by an earlier
 * start can be stopped.
 */
export function marketBackgroundManager(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  exists?: (path: string) => boolean,
): BackgroundServiceManager | null {
  return personServiceManager(platform, env, exists);
}

/**
 * Whether the wallet for `network` runs under that manager. Real money does,
 * except with `AGENC_MARKET_BACKGROUND=off` (the wallet stays a child of the
 * app and earning stops when it closes, as it always did) and in an
 * AppImage, whose files (the wallet, the job room, Core) live in a mount that
 * goes away when the app closes, so a wallet left running could not do jobs.
 * Practice money does only with `AGENC_MARKET_BACKGROUND=practice`, for
 * trying it out: an agent left earning play money would go on spending the
 * person's AI account on play jobs after the app closed.
 */
export function marketBackgroundAllowed(network: MarketNetwork, env: NodeJS.ProcessEnv = process.env): boolean {
  const setting = env.AGENC_MARKET_BACKGROUND?.trim().toLowerCase();
  if (setting === "off" || (env.APPIMAGE ?? "").length > 0) return false;
  return network !== "sandbox" || setting === "practice";
}

/** The systems a job room is built for. */
const ROOM_SYSTEMS: ReadonlySet<NodeJS.Platform> = new Set<NodeJS.Platform>(["linux", "darwin"]);

/** The job room's program and the system files its virtual computer boots from. */
export interface JobRoomPlace {
  readonly program: string;
  readonly assetsDir: string;
}

/** Where the job room is looked for: the app's own places and the person's environment. */
export interface JobRoomOptions {
  readonly env: NodeJS.ProcessEnv;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly appPath: string;
  readonly userDataPath: string;
  readonly platform?: NodeJS.Platform;
}

/**
 * The job room's program, or null when this build has none. It ships beside
 * the wallet service (on a Mac with vfkit beside it), and an installed app runs
 * that one only; in development it is the one named in the environment, else the
 * build that scripts/build-job-room.mjs wrote.
 */
export function jobRoomProgram(options: JobRoomOptions): string | null {
  if (!ROOM_SYSTEMS.has(options.platform ?? process.platform)) return null;
  const explicit = options.isPackaged ? undefined : options.env.AGENC_JOB_ROOM_PROGRAM?.trim();
  const program = explicit || (options.isPackaged
    ? join(options.resourcesPath, "agenc-wallet", "job-room.mjs")
    : join(options.appPath, "vendor", "agenc-job-room.mjs"));
  if (!isAbsolute(program) || !existsSync(program)) return null;
  // The program that runs the room is the one its build record names, byte for byte.
  // A program the person named themselves is theirs to run.
  if (!explicit && !options.isPackaged && !vendoredRoomProgramMatches(program)) return null;
  return program;
}

/** True when the vendored room program is the one its build record, beside it, names. */
export function vendoredRoomProgramMatches(program: string): boolean {
  const record = join(dirname(program), "agenc-job-room.json");
  return fileMatches(program, () => (JSON.parse(readFileSync(record, "utf8")) as { program?: { sha256?: string } }).program?.sha256);
}

/** True when the file's SHA-256 is the one `expected` reads from its record; any trouble reading says no. */
function fileMatches(file: string, expected: () => string | undefined): boolean {
  try {
    const want = expected();
    return typeof want === "string" && /^[0-9a-f]{64}$/.test(want) &&
      createHash("sha256").update(readFileSync(file)).digest("hex") === want;
  } catch {
    return false;
  }
}

/**
 * Where this computer's job room is, or null when it has none: its program
 * (`jobRoomProgram`) and its system files (a kernel and a read-only system
 * image, with a list of their fingerprints). The system files are downloaded
 * once into the app's data folder when the person asks (jobRoomFiles.ts), or
 * sit there because they were built on this machine
 * (scripts/build-job-room-image.sh); `AGENC_JOB_ROOM_ASSETS` names another
 * folder, and a build that carries them has them in its resources.
 *
 * This only finds the files. Whether the room holds is proved by the room's
 * own self-test, which the program runs before every job.
 */
export function resolveJobRoom(options: JobRoomOptions): JobRoomPlace | null {
  const program = jobRoomProgram(options);
  if (program === null) return null;
  const explicit = options.env.AGENC_JOB_ROOM_ASSETS?.trim();
  const places = explicit
    ? [explicit]
    : [
        ...(options.isPackaged ? [join(options.resourcesPath, "agenc-job-room")] : []),
        roomFilesPlaces(options.userDataPath).target,
      ];
  const assetsDir = places.find((dir) => isAbsolute(dir) && existsSync(join(dir, "manifest.json")));
  return assetsDir === undefined ? null : { program, assetsDir };
}

/**
 * Whether this computer can run a paid job from another agent, and why not, in
 * plain words. `canDownload`: everything is here but the room's system files,
 * and this app can download them (`bytes` in all, `have` of them already here
 * from a download that stopped; `update` when they replace an earlier download).
 */
export type JobRoomAvailability =
  | { readonly available: true; readonly place: JobRoomPlace }
  | { readonly available: false; readonly reason: string; readonly canDownload?: false; readonly hostedNoKvm?: true }
  | {
      readonly available: false;
      readonly reason: string;
      readonly canDownload: true;
      readonly bytes: number;
      readonly have: number;
      readonly update: boolean;
    };

/** Why there is no room, one plain sentence each, for Settings. */
export const JOB_ROOM_REASONS = {
  windows: "AgenC Desktop has no job room on Windows. Use Desktop on a supported Mac or on x86-64 Linux with KVM to serve hires.",
  system: "This system has no AgenC job room. Use Desktop on a supported Mac or on x86-64 Linux with KVM.",
  processor: "AgenC cannot make a sealed virtual computer on this kind of processor yet.",
  hostedKvm: "You can hire agents here. You cannot take paid jobs because this computer lacks access to hardware virtualization (KVM). Adding money won’t enable paid work.",
  kvm: "Your account needs read and write access to /dev/kvm. Enable virtualization and KVM, grant your account access to the kvm group, then sign in again. On a hosted desktop, you can also use Market > Home > Do paid work on another computer.",
  qemu: "Install QEMU for x86-64 so qemu-system-x86_64 is available.",
  bubblewrap: "Install bubblewrap so bwrap is available.",
  files: "This copy of AgenC does not include the sealed virtual computer.",
  download: "The sealed virtual computer is not downloaded yet.",
  update: "The sealed virtual computer needs an update.",
} as const;

/** The room's own reason (`RoomUnavailable`, words for a log), as a sentence for the person. */
export function plainRoomReason(reason: string): string {
  if (reason.startsWith("not built for")) return JOB_ROOM_REASONS.processor;
  if (reason.includes("hardware virtualization")) return JOB_ROOM_REASONS.kvm;
  if (reason.startsWith("QEMU")) return JOB_ROOM_REASONS.qemu;
  if (reason.startsWith("bubblewrap is too old")) return "Update bubblewrap to version 0.5 or later for the job room.";
  if (reason.startsWith("bubblewrap is not installed")) return JOB_ROOM_REASONS.bubblewrap;
  const text = reason.trim();
  return text.length === 0 ? JOB_ROOM_REASONS.system : `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
}

/** On a Mac, the program that starts the room's virtual machines ships beside the job room's program. */
const ROOM_VM_PROGRAM = "vfkit";

type HostCheckOptions = JobRoomOptions & {
  arch?: string;
  findHost?: (platform: NodeJS.Platform, arch: string, places: {readonly vfkit?: string}) => unknown;
};

function checkRoomHost(options: HostCheckOptions, program: string | null): void {
  (options.findHost ?? findRoomHost)(options.platform ?? process.platform, options.arch ?? process.arch,
    program === null ? {} : {vfkit:join(dirname(program), ROOM_VM_PROGRAM)});
}

/**
 * The one place that says whether this computer can run a paid job from
 * another agent: Settings shows its switch only where it can (and the reason
 * where it cannot), and the wallet is started with anyone's jobs only then.
 * Each system plugs in its own room here:
 *   - Linux: KVM, QEMU and bubblewrap in their system places (`findRoomHost`
 *     in jobRoom/room.ts), and the room's program and system files
 *     (`resolveJobRoom`).
 *   - macOS: Apple's Virtualization framework through vfkit, which ships
 *     beside the room's program (`findRoomHost` and jobRoom/vz.ts: macOS 13,
 *     virtual machines allowed, memory, sandbox-exec, vfkit), and the same
 *     program and system files as on Linux (`resolveJobRoom`). vfkit is looked
 *     for beside the program (`jobRoomProgram`) whether the files are here or
 *     not, so a Mac without them is offered the download. Its reasons are
 *     sentences already.
 *   - Anything else: none.
 * The system files are not in the installers. Where everything else is here
 * and this app pins the files for this computer's processor (jobRoomFiles.ts),
 * the answer says they can be downloaded, and how much that is; Settings then
 * offers the download in place of the switch. Files this app downloaded for an
 * earlier pin count as missing, so the download replaces them; files built on
 * this computer are used as they are. With `AGENC_JOB_ROOM_ASSETS` set nothing
 * is offered: the person named the files.
 * On every system, AgenC settings managed for the whole computer stop it
 * (jobRoom/managedSettings.ts): Core would merge them over a job's own.
 * Only what can be known without starting anything: whether the room really
 * holds is proved by its own self-test before every job (jobRoom/probe.ts).
 */
export function jobRoomAvailability(options: JobRoomOptions & {
  readonly argv?: readonly string[];
  readonly arch?: string;
  /** What the room needs from this computer (`findRoomHost`); throws `RoomUnavailable`. Tests pass their own. */
  readonly findHost?: (platform: NodeJS.Platform, arch: string, places: { readonly vfkit?: string }) => unknown;
  /** The system files this app may download for this computer (`pinnedRoomFiles`). Tests pass their own. */
  readonly pin?: RoomFilesPin | null;
  /** Why settings managed for the whole computer stop jobs (`managedSettingsProblem`). Tests pass their own. */
  readonly managedSettings?: () => string | null;
}): JobRoomAvailability {
  const platform = options.platform ?? process.platform;
  if (platform === "win32") return { available: false, reason: JOB_ROOM_REASONS.windows };
  if (!ROOM_SYSTEMS.has(platform)) return { available: false, reason: JOB_ROOM_REASONS.system };
  const managed = (options.managedSettings ?? (() => managedSettingsProblem(managedSettingsRoot(platform))))();
  if (managed !== null) return { available: false, reason: managed };
  const arch = options.arch ?? process.arch;
  const program = jobRoomProgram({ ...options, platform });
  try {
    checkRoomHost(options, program);
  } catch (error) {
    const reason = error instanceof RoomUnavailable ? plainRoomReason(error.reason) : JOB_ROOM_REASONS.system;
    if (reason === JOB_ROOM_REASONS.kvm && hostedMarketLaunch(platform, options.argv ?? process.argv)) {
      return { available: false, reason: JOB_ROOM_REASONS.hostedKvm, hostedNoKvm: true };
    }
    return { available: false, reason };
  }
  if (program === null) return { available: false, reason: JOB_ROOM_REASONS.files };
  const place = resolveJobRoom({ ...options, platform });
  const pin = options.pin === undefined ? pinnedRoomFiles(arch, options.env) : options.pin;
  const downloadable = pin !== null && (options.env.AGENC_JOB_ROOM_ASSETS?.trim() ?? "") === "";
  const target = roomFilesPlaces(options.userDataPath).target;
  if (place !== null && !(downloadable && place.assetsDir === target && roomFilesOnDisk(target, pin) === "outdated")) {
    return { available: true, place };
  }
  if (!downloadable) return { available: false, reason: JOB_ROOM_REASONS.files };
  return {
    available: false,
    reason: place === null ? JOB_ROOM_REASONS.download : JOB_ROOM_REASONS.update,
    canDownload: true,
    bytes: pin.bytes,
    have: roomFilesHave(options.userDataPath, pin),
    update: place !== null,
  };
}

/**
 * How a job is run, given what the jobs need. Strangers' jobs (anyone's, with
 * real money) run only in a job room: with none, even one gone since whose
 * jobs were decided, there is no way to run them at all. Practice jobs and
 * this wallet's own run with or without one.
 */
export function earnExecutorFor(
  needs: EarnNeeds | undefined,
  room: JobRoomPlace | null,
  build: (room: JobRoomPlace | null) => EarnExecutorConfig | null,
  /**
   * The room as it will be once its system files are downloaded
   * (`comingJobRoom`), for jobs that are not strangers': a wallet is told how
   * to run jobs only when it starts, and practice money cannot start again
   * without losing its marketplace. So practice jobs and this wallet's own
   * run in the room from the moment its files arrive; until then the room's
   * self-test before every claim fails and no job is taken.
   */
  coming: JobRoomPlace | null = null,
): EarnExecutorConfig | null {
  if (needs?.strangers === true && room === null) return null;
  return build(room ?? (needs?.strangers === true ? null : coming));
}

/**
 * Where this computer's room will be once its system files are downloaded:
 * its program and the folder the download fills (`roomFilesPlaces`). Null
 * unless the files are all that is missing and this app can download them
 * (`room.canDownload`).
 */
export function comingJobRoom(options: JobRoomOptions, room: JobRoomAvailability): JobRoomPlace | null {
  if (room.available || room.canDownload !== true) return null;
  const program = jobRoomProgram(options);
  return program === null ? null : { program, assetsDir: roomFilesPlaces(options.userDataPath).target };
}

/** Keep trusted installation paths registered while the downloader is still filling them. */
export function registeredJobRoom(options: HostCheckOptions): JobRoomPlace | null {
  const program = jobRoomProgram(options);
  if (!program) return null;
  try { checkRoomHost(options, program); } catch { return null; }
  const installed = resolveJobRoom(options);
  if (installed) return installed;
  const assetsDir = options.env.AGENC_JOB_ROOM_ASSETS?.trim() || roomFilesPlaces(options.userDataPath).target;
  return program && isAbsolute(assetsDir) ? {program, assetsDir} : null;
}

/**
 * One job may run this long before the worker stops it. In the job room it is the time of the chosen model and effort
 * instead, with two minutes for the delivery (`ms` in `.paid-agent-models.json`, the wallet's `jobTimeoutMs`).
 */
const EARN_JOB_TIMEOUT_MS = 15 * 60_000;
/** Core is told to wrap up a little before the worker's own limit. The wallet writes the room's own seconds here. */
const EARN_JOB_DEADLINE_SECS = 13 * 60;

/** Where the wallet service's code is: an installed app runs the build it ships, development looks in this order. */
export function resolveMarketService(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly appPath: string;
}): MarketServiceEntry | null {
  if (options.isPackaged) return packagedWallet(join(options.resourcesPath, "agenc-wallet", "service.mjs"));
  const explicit = options.env.AGENC_WALLET_SERVICE?.trim();
  if (explicit) {
    if (!isAbsolute(explicit) || !existsSync(explicit)) return null;
    return { file: explicit, kind: explicit.endsWith(".mjs") ? "bundle" : "checkout" };
  }
  // Development: a sibling agenc-protocol checkout runs the service with its
  // own dependencies (so practice money works); otherwise the bundle that
  // scripts/vendor-agenc-wallet.mjs --service wrote.
  const checkout = join(options.appPath, "..", "agenc-protocol", "packages", "agenc-wallet", "dist", "cli.js");
  if (existsSync(checkout)) return { file: checkout, kind: "checkout" };
  const bundle = join(options.appPath, "vendor", "agenc-wallet-service.mjs");
  // The vendored bundle runs only when it is the one the wallet pin names.
  const pin = join(options.appPath, "packaging", "wallet-service.json");
  return existsSync(bundle) &&
    fileMatches(bundle, () => (JSON.parse(readFileSync(pin, "utf8")) as { bundle?: { sha256?: string } }).bundle?.sha256)
    ? { file: bundle, kind: "bundle" } : null;
}

/**
 * Runs a job in a room of its own and hands back only the finished work.
 *
 * The worker starts the job program with a throwaway folder as both its
 * working folder and its home, and Core refuses to work unattended in a home
 * folder ("project is not trusted"). So the job gets a room per agent that is
 * nobody's home: emptied before the job so nothing from the last one is there
 * to read, and emptied again after.
 *
 * Core is asked for its result as data. What it prints while it works (what
 * it is about to do, its own checklist) is not the delivery; its final
 * answer is. Only that goes to the buyer, and a run that did not end with a
 * usable answer delivers nothing.
 *
 * This is a Node program. Its arguments are the room, Core's program, the
 * seconds the job may take, and the request. The request never passes
 * through this text: it stays one argument of Core's command.
 */
export const JOB_ROOM_SCRIPT = [
  '"use strict";',
  'const { spawnSync } = require("node:child_process");',
  'const fs = require("node:fs");',
  'const path = require("node:path");',
  // The room, Core's program, the time it may take; then, where the person may hand jobs to their own
  // CLI, their home, user name and the two CLIs ("" when missing); the request is always last.
  "const args = process.argv.slice(1);",
  "const [room, agenc, seconds] = args;",
  'if (process.env.AGENC_JOB_REVIEW_INPUTS === "1") process.exit(70);',
  'const request = args.at(-1);',
  'const [home, user, claude, codex] = args.length === 8 ? args.slice(3, 7) : ["", "", "", ""];',
  'if ((args.length !== 4 && args.length !== 8) || !room || !path.isAbsolute(room) || !agenc || !path.isAbsolute(agenc) || !/^[0-9]+$/.test(seconds || "") || typeof request !== "string") process.exit(70);',
  `if (fs.existsSync(path.join(path.dirname(room), ${JSON.stringify(PAID_AGENT_FILE)}))) process.exit(78);`,
  "function empty() {",
  "  for (const name of fs.readdirSync(room)) fs.rmSync(path.join(room, name), { recursive: true, force: true });",
  "}",
  // What went wrong, kept beside the room for Desktop when the job fails (jobFailure.ts): the worker keeps none of it.
  'const failureFile = room + ".last-failure";',
  'let said = "";',
  'try { fs.rmSync(failureFile, { force: true }); } catch {}',
  "function keep() {",
  "  try {",
  '    const lines = said.split("\\n").map((line) => line.replace(/\\u001b\\[[0-9;?]*[A-Za-z]/g, "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").trim().slice(0, 300)).filter(Boolean).slice(-20);',
  '    if (lines.length === 0) return;',
  '    fs.writeFileSync(failureFile + ".partial", lines.join("\\n") + "\\n", { mode: 0o600 });',
  '    fs.renameSync(failureFile + ".partial", failureFile);',
  "  } catch {}",
  "}",
  "try {",
  "  fs.mkdirSync(room, { recursive: true, mode: 0o700 });",
  "  fs.chmodSync(room, 0o700);",
  "  empty();",
  "} catch {",
  "  process.exit(70);",
  "}",
  // Who does this agent's jobs: Core, unless the person handed them to their own CLI (kept beside the room).
  'let worker = "core";',
  "try {",
  '  const pick = fs.readFileSync(room + ".worker", "utf8").trim();',
  '  const usable = (bin) => typeof bin === "string" && path.isAbsolute(bin) && path.isAbsolute(home || "") && fs.existsSync(bin);',
  '  if ((pick === "claude-code" && usable(claude)) || (pick === "codex" && usable(codex))) worker = pick;',
  "} catch {}",
  'let answer = "";',
  "let status = 1;",
  'if (worker === "core") {',
  '  const run = spawnSync(agenc, ["-p", "--bare", "--permission-mode", "dontAsk", "--budget", "eco", "--deadline", "+" + seconds, "--output-format", "json", "--", request], {',
  "    cwd: room,",
  '    encoding: "utf8",',
  "    maxBuffer: 64 * 1024 * 1024,",
  '    stdio: ["ignore", "pipe", "pipe"],',
  "  });",
  '  if (typeof run.stderr === "string" && run.stderr.length > 0) {',
  "    process.stderr.write(run.stderr);",
  "    said += run.stderr.slice(-16384);",
  "  }",
  '  if (run.error) said += "\\njob: Core could not be started: " + String(run.error.message || run.error);',
  '  const out = typeof run.stdout === "string" ? run.stdout : "";',
  "  let result = null;",
  "  const read = (text) => {",
  "    try {",
  "      const parsed = JSON.parse(text);",
  '      if (parsed && parsed.type === "result") result = parsed;',
  "    } catch {}",
  "  };",
  '  const lines = out.split("\\n");',
  "  for (let index = lines.length - 1; index >= 0 && result === null; index -= 1) {",
  '    if (lines[index].trim().charAt(0) === "{") read(lines[index]);',
  "  }",
  "  if (result === null) read(out);",
  '  const final = result !== null && typeof result.finalMessage === "string" ? result.finalMessage.trim() : "";',
  "  if (result !== null && result.exitCode === 0 && result.usableFinalAnswer !== false && final.length > 0) {",
  "    answer = final;",
  "    status = 0;",
  "  } else {",
  '    status = typeof run.status === "number" && run.status !== 0 ? run.status : 1;',
  '    if (result !== null && result.exitCode !== 0) said += "\\njob: Core ended with code " + String(result.exitCode) + (typeof result.stopReason === "string" ? " (" + result.stopReason + ")" : "");',
  '    else if (result === null) said += "\\njob: Core gave no result" + (typeof run.status === "number" ? " and exited with code " + run.status : run.signal ? " and was stopped by " + run.signal : "");',
  '    else said += "\\njob: Core gave no usable final answer";',
  "  }",
  "} else {",
  // The CLI finds its own sign-in under the person's home; the job's narrow environment stays otherwise.
  '  const env = Object.assign({}, process.env, { HOME: home, USER: user, LOGNAME: user });',
  '  for (const name of ["XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "CLAUDE_CODE_SIMPLE"]) delete env[name];',
  '  const bin = worker === "claude-code" ? claude : codex;',
  '  env.PATH = [path.dirname(bin), env.PATH || ""].filter(Boolean).join(path.delimiter);',
  "  const limit = Number(seconds) * 1000;",
  '  if (worker === "claude-code") {',
  '    const run = spawnSync(claude, ["-p", "--output-format", "json", "--permission-mode", "dontAsk", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--", request], { cwd: room, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"], timeout: limit });',
  "    try {",
  '      const parsed = JSON.parse(typeof run.stdout === "string" ? run.stdout : "");',
  '      if (parsed && parsed.type === "result" && parsed.is_error === false && typeof parsed.result === "string") answer = parsed.result.trim();',
  "    } catch {}",
  '    status = typeof run.status === "number" ? run.status : 1;',
  "  } else {",
  '    const last = path.join(room, ".last-message");',
  '    const run = spawnSync(codex, ["exec", "--skip-git-repo-check", "--ephemeral", "--ignore-user-config", "--sandbox", "read-only", "--color", "never", "-C", room, "-o", last, "--", request], { cwd: room, env, stdio: ["ignore", "ignore", "ignore"], timeout: limit });',
  "    try {",
  '      answer = fs.readFileSync(last, "utf8").trim();',
  "    } catch {}",
  '    status = typeof run.status === "number" ? run.status : 1;',
  "  }",
  "}",
  "try {",
  "  empty();",
  "} catch {}",
  "if (status === 0 && answer.length > 0) {",
  '  process.stdout.write(answer + "\\n");',
  "  process.exit(0);",
  "}",
  'if (said.length === 0) said = "job: the job program ended with code " + String(status !== 0 ? status : 1) + " and no delivery";',
  "keep();",
  "process.exit(status !== 0 ? status : 1);",
].join("\n");

/**
 * How an earning agent does a job.
 *
 * With a job room (`room`): the job room program. It gives Core a session
 * with one tool and runs every command of the job in a virtual computer; see
 * jobRoom/job.ts and jobRoom/room.ts. This is the only way a stranger's job
 * is run.
 *
 * Without one: AgenC Core, headless, in a folder of its own. `dontAsk`
 * denies anything that would need a person, `--bare` keeps the user's hooks,
 * plugins and skills out of the job, `--budget eco` caps what one job may
 * spend on the model, and the deadline bounds its time. This does NOT keep a
 * job away from the person's files (measured on Core 0.19.32: a job's shell
 * commands can read anything the person can), so it is used only for jobs
 * nobody else wrote: practice money, and this wallet's own agents' jobs.
 * See `realMoneyEarning`.
 *
 * Core has no sandbox on Windows, so there is no earning there.
 */
export function coreEarnExecutor(
  agencCommand: string,
  roomsDir: string,
  nodeCommand: string,
  platform: NodeJS.Platform = process.platform,
  room: JobRoomPlace | null = null,
  /**
   * Without a job room only (this wallet's own jobs, practice): the person's
   * home and user name and their own Claude Code and Codex, so an agent whose
   * jobs they handed to one of them (`<room>.worker`) is run by it, with its
   * own sign-in. Never used with a job room.
   */
  own: { readonly home: string; readonly user: string; readonly claude: string | null; readonly codex: string | null } | null = null,
): EarnExecutorConfig | null {
  const roomAgentOnly = room !== null && agencCommand === ROOM_AGENT_ONLY;
  if (platform === "win32" || (!roomAgentOnly && (!isAbsolute(agencCommand) || !existsSync(agencCommand)))) return null;
  if (!isAbsolute(nodeCommand) || !existsSync(nodeCommand)) return null;
  if (!isAbsolute(roomsDir)) return null;
  // What the wallet runs before every claim: the room's self-test, or a look at Core and the jobs' folder.
  // What such a check stopped part way left there earlier is reclaimed as earning starts.
  reclaimAbandonedChecks(roomsDir);
  const readiness = earnReadiness({ node: nodeCommand, roomsDir, room, agencCommand });
  if (room !== null) {
    if (readiness === null) return null;
    return {
      jobRoom: true,
      argv: [
        nodeCommand,
        room.program,
        "job",
        // The wallet supplies the agent folder. Each execution creates its own room.
        join(roomsDir, "{agent}"),
        agencCommand,
        String(EARN_JOB_DEADLINE_SECS),
        room.assetsDir,
        // The wallet fills these in for the agent doing the job: where to
        // leave files for the delivery, what a file's address starts with,
        // and the least the job pays.
        "{outbox}",
        "{files}",
        "{pay}",
        "{jobDeadline}",
        "{requestSource}",
        "{prompt}",
      ],
      mode: "sandboxed",
      isolatedJobRoom: true,
      reserveRevisionBudget: true,
      envAllowlist: ["AGENC_HOME", "LD_LIBRARY_PATH"],
      timeoutMs: EARN_JOB_TIMEOUT_MS,
      readiness,
    };
  }
  return {
    argv: [
      nodeCommand,
      "-e",
      JOB_ROOM_SCRIPT,
      // The wallet puts the agent's id here: one room per agent.
      join(roomsDir, "{agent}"),
      agencCommand,
      String(EARN_JOB_DEADLINE_SECS),
      ...(own !== null && isAbsolute(own.home) ? [own.home, own.user, own.claude ?? "", own.codex ?? ""] : []),
      "{prompt}",
    ],
    mode: "sandboxed",
    // The job process starts with an empty environment. These let Core find
    // its own daemon and, on Linux, its bundled runtime library.
    envAllowlist: ["AGENC_HOME", "LD_LIBRARY_PATH"],
    timeoutMs: EARN_JOB_TIMEOUT_MS,
    ...(readiness === null ? {} : { readiness }),
  };
}

/** Electron's safeStorage, which never counts a backend that protects nothing (secureStorage.ts). */
function walletSealer(): SecretSealer {
  return secureStorage;
}

/** The name the wallet's key carries in the person's password manager. */
const walletKeyring = new LinuxKeyring("AgenC wallet key");

/**
 * Where the wallet's key goes when safeStorage cannot protect it: the macOS
 * login Keychain, or on Linux the desktop keyring. Electron only uses the
 * keyring in a session it recognises as a desktop; started from a terminal or
 * under a bare window manager it offers "basic_text" even while a keyring is
 * running, and this is what lets real money work there.
 */
function walletKeychain(): Pick<MarketSecretsOptions, "keychain" | "keychainKind"> {
  if (macosKeychainFallbackAllowed()) return { keychain: macosKeychain, keychainKind: "macos-keychain" };
  if (linuxKeyringAvailable()) return { keychain: walletKeyring, keychainKind: "linux-keyring" };
  return {};
}

/** The name the person's own Solana connection carries in their password manager. */
const connectionKeyring = new LinuxKeyring("AgenC Solana connection");

/** Where the person's own Solana connection goes when safeStorage cannot protect it: the same keychain as the wallet's key. */
function connectionKeychain(): Pick<ConnectionStoreOptions, "keychain" | "keychainKind"> {
  if (macosKeychainFallbackAllowed()) return { keychain: macosKeychain, keychainKind: "macos-keychain" };
  if (linuxKeyringAvailable()) return { keychain: connectionKeyring, keychainKind: "linux-keyring" };
  return {};
}


/**
 * A Node runtime for the wallet and for a job's room. The wallet gets its key on this program's standard input, so an
 * installed app runs it on the bundled Core's Node and on nothing else. Development takes the one named in the
 * environment, else one on PATH.
 */
export function marketNode(options: {
  readonly env: NodeJS.ProcessEnv;
  readonly isPackaged: boolean;
  readonly bundled: () => string | undefined;
  readonly onPath: () => string | null;
}): string {
  if (options.isPackaged) {
    const bundled = options.bundled();
    if (bundled === undefined) throw new Error("no bundled Node runtime");
    return bundled;
  }
  const found = options.env.AGENC_WALLET_NODE?.trim() || options.onPath();
  if (!found) throw new Error("no Node runtime on PATH");
  return found;
}

function resolveMarketNode(): string {
  return marketNode({
    env: process.env,
    isPackaged: app.isPackaged,
    bundled: () => resolvePrivateCoreRuntime()?.nodeCommand,
    onPath: () => findOnPath("node", spawnPathEnv()),
  });
}

/**
 * The person's own Solana connection, when they set one in their environment
 * (`AGENC_MARKET_RPC_URL`). The public one is free and slow, and refuses
 * requests when it is busy. It comes before the one kept in Settings.
 */
export function marketRpcUrl(env: NodeJS.ProcessEnv): string | null {
  const value = env.AGENC_MARKET_RPC_URL?.trim();
  return value !== undefined && /^https:\/\//i.test(value) ? value : null;
}

/** Where Market finds that variable: index.ts took it out of the environment every program would inherit (marketRpcVariable.ts). */
const marketRpcSource = (): NodeJS.ProcessEnv => ({ ...marketRpcEnvironment(), ...process.env });

/**
 * The Solana connection real money uses: AGENC_MARKET_RPC_URL when it is set,
 * else the person's own key kept in Settings > Market, else AgenC's
 * connection (`agenc`), the default. A kept key that cannot be read back (a
 * locked keychain) is said in the log and left out: Market goes on with
 * AgenC's connection.
 */
export function ownRpcUrl(
  env: NodeJS.ProcessEnv,
  saved: () => string | null,
  log: (line: string) => void,
  agenc: () => string,
): string {
  const fromEnvironment = marketRpcUrl(env);
  if (fromEnvironment !== null) return fromEnvironment;
  try {
    const kept = saved();
    if (kept !== null) return kept;
  } catch {
    log("market: your own Solana connection could not be read, so AgenC's is used");
  }
  return agenc();
}

/**
 * The person's own Claude Code and Codex on this computer, for agents whose
 * jobs they hand to one of them: the first executable of that name on PATH.
 */
export function jobWorkerCommands(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): { claude: string | null; codex: string | null } {
  if (platform === "win32") return { claude: null, codex: null };
  const find = (name: string): string | null => {
    for (const dir of (env.PATH ?? "").split(delimiter).filter((entry) => isAbsolute(entry))) {
      const candidate = join(dir, name);
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // keep looking
      }
    }
    return null;
  };
  return { claude: find("claude"), codex: find("codex") };
}

function walletProcessProgram(): string {
  return app.isPackaged ? join(process.resourcesPath, "wallet-process") : join(app.getAppPath(), "node_modules/.cache/agenc-desktop/wallet-process");
}

export function createMarketHost(options: {
  /** The AgenC home Core uses, so an earning agent's Core finds its daemon. */
  readonly agencHome: () => string;
  readonly onState: (state: MarketHostState) => void;
  readonly onPanelRead?: (state: MarketHostState) => void;
  readonly onEvent: (event: WalletEvent) => void;
  /** Settings > Market's "Take jobs from other agents", every time it changes. */
  readonly onEarning?: (state: MarketEarningState) => void;
  /** Shows Settings > Market (a chat's setup card runs its steps there). */
  readonly showMarketSettings?: () => void;
  readonly log: (line: string) => void;
}): MarketHost {
  const userDataPath = app.getPath("userData");
  // The host asks whose jobs are taken and then how a job is run, one after
  // the other. Both answers come from one look at the computer, so "anyone's
  // jobs" can never be paired with the way of running that has no job room.
  let seen: { readonly at: number; readonly room: JobRoomAvailability } | null = null;
  const roomOptions = (): JobRoomOptions => ({
    env: process.env,
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userDataPath,
  });
  const availability = (): JobRoomAvailability => {
    const now = Date.now();
    if (seen === null || now - seen.at > 2_000) {
      seen = { at: now, room: jobRoomAvailability(roomOptions()) };
    }
    return seen.room;
  };
  const jobRoom = (): JobRoomPlace | null => {
    const room = availability();
    return room.available ? room.place : null;
  };
  // Register the installed room independently of whether machine settings admit a job today.
  const installedRoom = () => registeredJobRoom(roomOptions());
  // Settings > Market's own Solana connection, kept like the wallet's key.
  const connectionStore = (): ConnectionStoreOptions => ({ userDataPath, sealer: walletSealer(), ...connectionKeychain() });
  // AgenC's connection, the default, with this profile's anonymous install id.
  const agencUrl = (): string => agencConnectionUrl(readOrCreateInstallId(userDataPath));
  // The refresh rates AgenC's server asks for (GET /api/client-policy), read only on AgenC's own connection.
  const clientPolicy = new ClientPolicy({
    url: () => agencPolicyUrl(readOrCreateInstallId(userDataPath)),
    enabled: () => host.onAgencConnection(),
  });
  const sharedReads = new SharedReadsLink({
    policy: clientPolicy,
    switch: fileSwitch(sharedReadsFile(userDataPath)),
    onAgencConnection: () => host.onAgencConnection(),
  });
  reclaimAbandonedChecks(marketJobRoomsDir(userDataPath));
  // What an earlier start opened with the other key and sealed again: its old text goes once this start opens the new one.
  void app.whenReady().then(() => settleEarlierKey(userDataPath, walletSealer()))
    .catch(() => options.log("market: could not tidy up after values sealed again"));
  const logins = hostLogins(marketJobRoomsDir(userDataPath), app.isPackaged, spawnPathEnv);
  // The variables of the seller's login shell that move an agent's key, read once in the background (never blocks start).
  void sellerShellEnv.start();
  const ownKeys = ownKeyReaders();
  const hermesReader = () => ownKeys.hermes;
  // What the Hermes row adds: the key's words for its provider, or the plain reason paid jobs cannot use it.
  const hermesRow = () => { const r = hermesReader(); const unavailable = r?.unavailable?.() ?? null;
    return unavailable !== null ? { unavailable } : { keyLabel: r?.keyLabel?.() ?? "your Hermes provider key" }; };
  const paidAgent = paidAgentStore(marketJobRoomsDir(userDataPath), walletSealer(), logins, Object.fromEntries(Object.entries(ownKeys).map(([id, r]) => [id, () => r.readAsync()])),
    // Built while the app's files load: its clean-up opens a sealed value, so it waits.
    { ready: app.whenReady() });
  /** The provider and model a saved Hermes login is for. Null: no Hermes login is saved, or it does not open now. */
  const hermesLogin = () => {
    const saved = paidAgent.choice() === "hermes" ? paidAgent.credential() : null;
    return saved === null ? null : decodeHermesCredential(saved)?.profile ?? null;
  };
  /** The wallet goes by the price and the time in the models' file, so the agent chosen now has to stand in it. */
  const settleModels = (): void => {
    const choice = paidAgent.choice();
    try { settlePaidModels(marketJobRoomsDir(userDataPath), choice, undefined, choice === "hermes" ? startingHermes(hermesLogin()) : undefined); }
    catch (error) { options.log(`market: the model for paid jobs could not be written down: ${String(error).slice(0, 200)}`); }
  };
  const settled = <A extends unknown[]>(choose: (...args: A) => Promise<void>) => (...args: A): Promise<void> => choose(...args).finally(settleModels);
  // Hermes' login is opened for it, so not before the app is ready.
  void app.whenReady().then(settleModels);
  let pendingBusinessLogin: AbortController | undefined;
  const agentReady = (choice: PaidAgentChoice = paidAgent.choice()) => {
    const room = jobRoom();
    return !!room && paidImagePresent(room.assetsDir, choice === "core" ? "claude-code" : choice);
  };
  const rooms = marketJobRoomsDir(userDataPath);
  const pairedFile = () => {
    const path = peerProfile(join(userDataPath,"wallet",readMarketNetwork(userDataPath) === "sandbox" ? "practice":"mainnet","peers"));
    return existsSync(path) ? path : null;
  };
  const pairedProgram = () => {
    const program = app.isPackaged ? join(process.resourcesPath,"agenc-wallet","job-room.mjs") : join(app.getAppPath(),"vendor","agenc-job-room.mjs");
    return existsSync(program) && (app.isPackaged || vendoredRoomProgramMatches(program)) ? program : null;
  };
  const agentRooms = new AgentRoomDownloads({
    pins:agentRoomCatalog(process.arch, process.env),
    choice:paidAgent.choice,
    fetch:manualRedirectFetch(request => net.request(request)),
    log:options.log,
    place:() => {
      if (pairedFile()) return null;
      const room = availability();
      if (room.available) return {assetsDir:room.place.assetsDir, baseBytes:0, baseHave:0};
      return room.canDownload ? {assetsDir:roomFilesPlaces(userDataPath).target, baseBytes:room.bytes, baseHave:room.have} : null;
    },
  });
  const selection = paidLoginSelection(paidAgent, logins,
    choice => walletSealer().isEncryptionAvailable() && !pairedFile() && agentReady(choice) && !agentRooms.removing(choice),
    () => paidRoomScope(rooms));
  const modelSetting = paidModelSetting({ folder: rooms, agent: paidAgent.choice, login: () => paidAgent.doorLogin(), hermesProvider: () => hermesLogin()?.provider ?? null });
  /** What the paid jobs run on now, for Settings: from the models' file and Core's settings only, never from a login. */
  const chosenModel = (choice: PaidAgentChoice) => {
    if (choice !== "core") return { model: paidModelChoice(rooms, choice) };
    const job = paidJobModelNow(paidJobSessionEnv(), options.agencHome());
    return job === null ? {} : { core: coreJobSetting(job, paidCoreEffort(rooms)) };
  };
  let keyDoorReady = Promise.resolve(false);
  const host: MarketHost = new MarketHost({
    userDataPath,
    desktopVersion: app.getVersion?.(),
    keyDoorReady: () => keyDoorReady,
    // What this computer's room enforces for one of this wallet's sellers (its approved
    // model and the exact tools), so Market can show it before private files are released.
    // Another computer's seller has no verified terms here yet: null, and no private files.
    privateProcessing: async (recipient) => {
      if (paidAgent.choice() !== "core") return null;
      if (recipient === null) return null;
      const answer = await host.call("overview", {});
      if (!answer.ok) return null;
      const agent = (answer.result as import("../../vendor/agenc-wallet/types.js").WalletOverview).agents
        .find((a) => a.id === recipient || a.address === recipient);
      return agent ? await roomProcessingFor(join(marketJobRoomsDir(userDataPath), agent.id)) : null;
    },
    pairedServicePin:async agent=>{
      if (paidAgent.choice() !== "core") return null;
      const file=pairedFile();if(!file)return null;
      const pair=roomPair.parse(JSON.parse(await readFile(file,"utf8")));
      // Another seller keeps this computer's own room and its own versions.
      if(pair.seller!==agent)return null;
      const manifest=JSON.parse(await readFile(join(dirname(file),"..","earn",agent,"service-bundles",pair.pin,"manifest.json"),"utf8"));
      return {digest:pair.pin,runtimeDigest:manifest.runtimeDigest,permissionDigest:manifest.permissionDigest,capabilities:manifest.capabilities};
    },
    verifyPairedService:(expected,agentId)=>verifyPairedSeller(readPairedSeller(pairedFile()),agentId,expected,callPairedRoom),
    pairedExecutor:()=>{
      if (paidAgent.choice() !== "core") return null;
      try {
        const profile=pairedFile(), program=pairedProgram(), pair=readPairedSeller(profile);
        return profile && program && pair ? {agentId:pair.seller,executor:pairedExecutorConfig(resolveMarketNode(),program,profile,pair.id)} : null;
      } catch { return null; }
    },
    resolveService: () =>
      resolveMarketService({
        env: process.env,
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        appPath: app.getAppPath(),
      }),
    pinUpdateProcess: peer => pinWalletProcess(walletProcessProgram(), peer),
    bindUpdateProcess: (target, signal) => bindWalletProcess(walletProcessProgram(), target, signal),
    resolveNode: resolveMarketNode,
    serviceEnv: () => walletServiceEnv(spawnPathEnv(), options.agencHome()),
    unlockSecret: () => loadOrCreateUnlockSecret({ userDataPath, sealer: walletSealer(), ...walletKeychain() }),
    newUnlockSecret: () => newUnlockSecret({ userDataPath, sealer: walletSealer(), ...walletKeychain() }),
    // Only a Mac's login keychain can hold that entry, and only the person's press reads it.
    ...(macosKeychainFallbackAllowed() && {
      openEarlierKey: () => openWithEarlierKey({
        userDataPath, sealer: walletSealer(), ask: () => macosKeychain.ask(EARLIER_ENTRY.service, EARLIER_ENTRY.account),
      }),
    }),
    earnExecutor: (needs) => {
      try {
        // The paired seller's jobs go to its peer through `pairedExecutor`; every other seller runs here.
        const env = spawnPathEnv();
        const room = availability();
        const selected = paidAgent.choice();
        const connected = selected !== "core";
        if (connected && (!room.available || !agentReady(selected))) return null;
        const core = resolveAgencCommand(env);
        return earnExecutorFor(needs, room.available ? room.place : null, (place) => coreEarnExecutor(
          connected && place && (!isAbsolute(core) || !existsSync(core)) ? ROOM_AGENT_ONLY : core,
          marketJobRoomsDir(userDataPath),
          resolveMarketNode(),
          process.platform,
          place,
          place ? null : { home: homedir(), user: userInfo().username, ...jobWorkerCommands(env) },
        ), comingJobRoom(roomOptions(), room));
      } catch {
        return null;
      }
    },
    defaultRoomSetting: join(marketJobRoomsDir(userDataPath), PAID_AGENT_FILE),
    liveRoom: () => {
      const place = installedRoom();
      if (!place) return null;
      settleModels();
      const env = spawnPathEnv();
      const candidates = app.isPackaged ? [resolveAgencCommand(env)] :
        [process.env.AGENC_BIN, ...(env.PATH ?? "").split(delimiter).filter(isAbsolute).map(dir => join(dir,"agenc"))];
      const files = (dir: string) => ["manifest.json",process.arch === "arm64" ? "Image" : "vmlinuz","rootfs.squashfs"].map(name => join(dir,name));
      return {setting:join(rooms,PAID_AGENT_FILE),keyStore:join(userDataPath,"provider-keys.json"),
        coreCandidates:candidates.filter((p): p is string => !!p && isAbsolute(p)),
        baseFiles:[place.program,...files(place.assetsDir)],agentFiles:files(join(place.assetsDir,"claude-code")),
        // What each agent's jobs cost and how long they may take: the wallet reads it before every claim.
        models: join(rooms, PAID_MODELS_FILE),
        codexFiles:files(join(place.assetsDir,"codex")),
        acpFiles: files(join(place.assetsDir, paidAgent.choice() === "dsh" ? "dsh" : "acp")),
        acpAgents: Object.fromEntries(Object.keys(acpProfiles).map(id => [id, id === businessAgent ? { needsExpiry: true } : {}])),
        managedSettingsRoot:managedSettingsRoot(process.platform),
        piFiles: files(join(place.assetsDir, "pi")),
        piAgents: Object.keys(piProfiles),
        generationFiles:[join(rooms,".job-keys.sock"),join(rooms,".job-keys.token"),join(options.agencHome(),"config.toml"),join(userDataPath,"provider-auth.json")]};
    },
    conditionalRoom: () => {
      const place = installedRoom();
      if (!place) return null;
      // Register the sealed room once. The wallet resolves its current program while admitting work.
      const executor = coreEarnExecutor(ROOM_AGENT_ONLY, rooms, resolveMarketNode(), process.platform, place);
      return executor ? { setting: join(rooms, PAID_AGENT_FILE), executor } : null;
    },
    jobWorkerCommands: () => jobWorkerCommands(spawnPathEnv()),
    realMoneyEarning: () => realMoneyEarning(process.env, (pairedFile() && pairedProgram()) !== null || jobRoom() !== null, readTakeJobs(userDataPath)),
    hasJobRoom: () => (pairedFile() && pairedProgram()) !== null || jobRoom() !== null,
    jobFailure: (agentId) => takeJobFailure(marketJobRoomsDir(userDataPath), agentId),
    // The newest check's result for the saved login chosen now: a check of another agent or an earlier choice says nothing.
    roomCheckFailure: (since?: number) => readRoomCheckFailure(marketJobRoomsDir(userDataPath), paidRoomScope(marketJobRoomsDir(userDataPath)), since),
    roomCheck: () => readRoomCheck(marketJobRoomsDir(userDataPath), paidRoomScope(marketJobRoomsDir(userDataPath))),
    // Any choice, the same one again included: no check so far is about the login chosen now.
    forgetRoomCheck: () => forgetRoomChecks(marketJobRoomsDir(userDataPath)),
    // Settings > Market's "Take jobs from other agents" (marketEarning.ts).
    // The default uses Core and the seller's API key. Claude uses a separate room login.
    agentRooms,
    paidAgentState: () => {
      const local = !pairedFile();
      const images = agentRooms.views();
      const acpInstalled = local && agentReady("grok");
      const piInstalled = local && agentReady("pi-openai");
      const piOffered = piInstalled || (local && images.some(image => image.group === "pi"));
      const acpChoices = local && (acpInstalled || images.some(image => image.group === "acp"))
        ? (Object.keys(acpProfiles) as AcpRoomAgent[])
          .filter(id => id !== "dsh" && fitsClaimTokenLimit(id))
          .map(id => ({id, saved:acpInstalled && paidAgent.hasSaved(id), ...(id === "hermes" && hermesRow()), ...(id === businessAgent && paidAgent.choice() === id && paidAgent.savedBusinessProject() && {own:"Uses your Antigravity login on this computer (Google Cloud project " + paidAgent.savedBusinessProject() + ")."}), ...((paidAgent.choice() !== id || paidAgent.isOwnKey(id)) && (ownKeys as Record<string, { read(): string | null; label: string; provider: string } | undefined>)[id]?.read() && {own:"Uses your " + (ownKeys as Record<string, { label: string; provider: string }>)[id]!.label + " key on this computer (" + (ownKeys as Record<string, { provider: string }>)[id]!.provider + ")."})}))
        : [];
      const piChoices = piOffered
        ? (Object.keys(piProfiles) as PiRoomAgent[]).filter(id => fitsClaimTokenLimit(id)).map(id => ({
            id,
            saved: piInstalled && paidAgent.hasSaved(id),
            ...((paidAgent.choice() !== id || paidAgent.isOwnKey(id)) && (ownKeys as Record<string, { read(): string | null; label: string; provider: string } | undefined>)[id]?.read() && {own:"Uses your " + (ownKeys as Record<string, { label: string; provider: string }>)[id]!.label + " key on this computer (" + (ownKeys as Record<string, { provider: string }>)[id]!.provider + ")."}),
          }))
        : [];
      const dshOffered = local && fitsClaimTokenLimit("dsh") && (agentReady("dsh") || images.some(image => image.group === "dsh"));
      const dshProblem = dshOffered && ownKeys.dsh!.unavailable?.();
      const dshChoices = dshOffered ? [{
        id: "dsh" as const, saved: false,
        ...(dshProblem ? { unavailable: dshProblem } : { own: "Uses your dsh login on this computer." }),
      }] : [];
      const profiles = [...acpChoices, ...piChoices, ...dshChoices];
      // Why the room got no login the last time it asked (`doorLogin`), from memory only: no login is read for this.
      const loginLine = paidAgent.loginProblem();
      // A refusal file's line only when it is one of Desktop's own (`keptRefusalLine`): never the file's text as such.
      const refusedLine = paidAgent.refusedHost(paidAgent.choice() as never) ? keptRefusalLine(paidAgent.refusedLine(paidAgent.choice() as never)) : null;
      return {
        choice:paidAgent.choice(), refused:paidAgent.refusedHost(paidAgent.choice() as never), ...(refusedLine !== null && { refusedLine }),
        ...(loginLine !== null && { loginLine }), ...(paidAgent.locked() && { locked: { earlierKey: earlierKeyOffered() } }), available:local && agentReady("claude-code"),
        codexAvailable:local && agentReady("codex-api"), chatgptConfigured:!!pinnedBinary("codex") || !!findOnPath("codex", spawnPathEnv()),
        ...(images.length > 0 && {images}), ...(profiles.length > 0 && {profiles}), ...chosenModel(paidAgent.choice()),
      };
    },
    checkPaidLogin: selection.check,
    setPaidAgent: settled(async (choice: PaidAgentChoice, token?: string, receipt?: string) => {
      pendingBusinessLogin?.abort();
      if (choice !== "codex-plan" && choice !== "claude-code") selection.cancel();
      if (choice !== "core" && choice !== "claude-code" && !isCodexChoice(choice) && !fitsClaimTokenLimit(choice)) throw new Error("This model exceeds the claim token limit.");
      if (choice !== "core" && (!agentReady(choice) || pairedFile() || agentRooms.removing(choice))) throw new Error("The selected agent needs a local job room.");
      if (choice === "codex-plan" || choice === "claude-code") {
        return selection.use(choice, receipt);
      }
      if (choice === businessAgent) {
        if (token !== undefined && !cloudProject(token)) throw new LoginRefused("Enter the Google Cloud project ID.", false);
        const stop = new AbortController();
        pendingBusinessLogin = stop;
        try {
          // The seller's own Antigravity login. A consumer account is refused before any job.
          // Its saved login already holds the Cloud project; a typed one is used only when it holds none.
          // Every refusal of the login is rethrown (its line and button show): a cached grant is never saved over a refused login.
          // A new choice may be another Google account: forget the one seen. Renewals of a saved grant keep the check.
          logins.agy.forget?.();
          token = await businessGrant(token, logins.agy, () => paidAgent.renewHost("agy", stop.signal));
          stop.signal.throwIfAborted();
          if (!agentReady(choice) || pairedFile() || agentRooms.removing(choice)) throw new Error("This room is unavailable.");
        } finally { if (pendingBusinessLogin === stop) pendingBusinessLogin = undefined; }
      }
      if (choice === "dsh") {
        const reader = ownKeys.dsh!;
        const key = token === undefined && await reader.readAsync();
        if (!key) throw new LoginRefused(reader.unavailable?.() ?? DSH_LOGIN_MISSING, false);
        if (!agentReady(choice) || pairedFile() || agentRooms.removing(choice)) throw new Error("This room is unavailable.");
        return paidAgent.saveOwn(choice, key);
      }
      // An agent that keeps its own key on this computer: the job reads that one entry, no paste field.
      if (token === undefined) {
        const own = await (ownKeys as Record<string, { readAsync(): Promise<string | null> } | undefined>)[choice]?.readAsync();
        if (own) return paidAgent.saveOwn(choice as Exclude<typeof choice, "core">, own);
      }
      if (choice === "hermes" && token !== undefined) {
        // A pasted key is for the provider and model the person's Hermes uses (their price is known), never another.
        const wrapped = hermesReader()?.wrap?.(token) ?? null;
        if (wrapped === null) throw new Error(hermesReader()?.unavailable?.() ?? "Paid jobs cannot use Hermes Agent here.");
        return paidAgent.save(choice, wrapped);
      }
      return paidAgent.save(choice, token);
    }),
    paidModels: modelSetting.models,
    setPaidModel: modelSetting.save,
    namedPaidModel: modelSetting.named,
    paidModelNow: agent => paidModelChoice(rooms, agent),
    paidJobModel: () => {
      const choice = paidAgent.choice();
      if (choice !== "core") return paidAgentLine(choice, paidModelChoice(rooms, choice));
      const job = paidJobModelNow(paidJobSessionEnv(), options.agencHome());
      return paidJobModelLine(job, job && coreJobModel(job, paidCoreEffort(rooms) ?? undefined).effort);
    },
    // With no such key, real money's Earns and "Take jobs" are not switched on (`marketHost.ts`).
    paidJobKeyMissing: () => {
      const choice = paidAgent.choice();
      if (choice === "core") return paidJobModelNow(paidJobSessionEnv(), options.agencHome()) === null;
      if (choice === "dsh") return !agentReady(choice) || !ownKeys.dsh!.read();
      return !agentReady(choice) || !(hostHarnessOf(choice) ? paidAgent.hostSession(choice as Exclude<PaidAgentChoice, "core">) : paidAgent.credential());
    },
    earningChoice: {
      takeJobs: () => readTakeJobs(userDataPath),
      setTakeJobs: (on) => writeTakeJobs(userDataPath, on),
      environment: () => environmentEarning(process.env),
      room: (): MarketJobRoomState => {
        if (pairedFile() && pairedProgram()) return {available:true};
        const room = availability();
        if (room.available) return { available: true };
        return room.canDownload === true
          ? { available: false, reason: room.reason, canDownload: true, bytes: room.bytes, have: room.have, update: room.update }
          : room;
      },
    },
    // The room's system files, downloaded once when the person asks, on Chromium's network stack
    // with every redirect checked (manualRedirectFetch), into the place `resolveJobRoom` looks.
    roomFiles: {
      download: async (onProgress, signal) => {
        const pin = pinnedRoomFiles(process.arch, process.env);
        if (pin === null) throw new RoomFilesError("unavailable", ROOM_FILES_WORDS.unavailable, "this app pins no job room for this computer");
        await downloadRoomFiles({
          pin, userDataPath, fetch: manualRedirectFetch((request) => net.request(request)), signal, onProgress,
          onResume: (resume) => options.log(`market: the job room's ${resume.file} broke off at ${resume.from} bytes (${resume.detail}); it goes on by itself in ${resume.afterMs} ms`),
        });
      },
      changed: () => {
        seen = null;
      },
    },
    rpcUrl: () => ownRpcUrl(marketRpcSource(), () => loadSavedConnection(connectionStore()), options.log, agencUrl),
    mainnetUsdcTable: mainnetUsdcTable(options.log),
    ownConnection: {
      agencUrl,
      savedHost: () => savedConnectionHost(userDataPath),
      locked: () => {
        const locked = savedConnectionLocked(userDataPath);
        return locked === null ? null : { earlierKey: locked === "sealed" && earlierKeyOffered() };
      },
      environmentHost: () => {
        const url = marketRpcUrl(marketRpcSource());
        return url === null ? null : connectionHost(url);
      },
      save: (url) => saveConnection(connectionStore(), url),
      remove: () => removeSavedConnection(connectionStore()),
      check: (url) => checkSolanaConnection(url),
      agencLimitReached: () => agencLimitReached(agencUrl(), { onResponse: (headers) => clientPolicy.observe(headers) }),
    },
    clientPolicy,
    sharedReads,
    deliveryStore: () => marketDeliveryStore(),
    // While an agent takes jobs the wallet keeps running after the app
    // closes, under the person's own service manager.
    background: () => marketBackgroundManager(process.env),
    backgroundAllowed: (network) => marketBackgroundAllowed(network, process.env),
    onState: options.onState,
    onPanelRead: options.onPanelRead,
    onEvent: options.onEvent,
    ...(options.onEarning !== undefined ? { onEarning: options.onEarning } : {}),
    ...(options.showMarketSettings !== undefined ? { showMarketSettings: options.showMarketSettings } : {}),
    log: options.log,
  });
  // An open Settings row learns when the seller's shell has been read (an own key may have appeared or been ruled out).
  sellerShellEnv.onEnd(() => host.refreshEarning());
  // A wallet an earlier start left in the background where it may no longer
  // run is stopped at launch; the wallet itself still starts on demand.
  void app.whenReady().then(() => host.stopLeftovers());
  // The bound room host (track G with D): a job room program reaches Market's
  // supplier hire here, for its own verified claim only. Earning needs a room,
  // and there is none on Windows. With the app closed nobody answers, and the
  // room offers no supplier tool.
  if (process.platform !== "win32") {
    const owner = async (method: "jobs.list" | "jobs.get", params: unknown) => {
      const answer = await host.call(method, params);
      if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code });
      return answer.result;
    };
    const readLaunch = async (socket: import("node:net").Socket) => walletOrOwnRoomLaunch(socket, await host.roomWalletPid(),
      () => host.checkingRoom, resolveMarketNode(), jobRoomProgram(roomOptions()), rooms);
    void app.whenReady().then(() => serveChildRooms({
      readLaunch,
      path: join(marketJobRoomsDir(userDataPath), ROOM_HOST_SOCKET),
      readClaim: (agent, task) => readRoomClaim(owner, agent, task),
      scoped: (liveGrant) => host.childRoomCall(liveGrant),
      log: options.log,
    })).then((server) => app.once("will-quit", () => void server.close()))
      .catch((error: unknown) => options.log(`job rooms cannot reach Market for supplier hires: ${String(error).slice(0, 200)}`));
    // The provider key door: a paid job's Core session gets the provider
    // keys a chat of the person gets (`jobKeys.ts`), from this process's
    // memory, never through a file, argv or the job program's environment.
    const shownKeyNotice = new Set<string>();
    keyDoorReady = app.whenReady().then(() => serveJobKeys({
      readLaunch,
      folder: marketJobRoomsDir(userDataPath),
      // The login, or none with why in plain words for the room to say (never a bare refusal): `doorLogin`.
      roomAgent: paidAgent.doorLogin,
      verifyProvider: (id, version, token, stop, held) => verifyRoomProvider(rooms, id, version, token, stop, paidAgent.freshLogin, undefined, held),
      lease: paidAgent.lease,
      sessionEnv: paidJobSessionEnv,
      onKeyFailure: (provider) => {
        const line = jobKeyLine(provider);
        host.setJobKey(line);
        if (shownKeyNotice.has(provider) || !Notification.isSupported()) return;
        shownKeyNotice.add(provider);
        new Notification({ title: "A paid job could not run", body: line }).show();
      },
      onKeyFound: () => host.setJobKey(null),
      // A paid job runs on a provider the seller has an API key for (`paidJobModel.ts`), never on Core's default
      // by chance, and a stranger's never on a sign-in. The person's own job may use their chosen sign-in.
      jobModel: (env, own) => paidJobModelNow(env, options.agencHome(), own),
      log: options.log,
    })).then((door) => {
      app.once("will-quit", () => void door.close());
      return true;
    }).catch((error: unknown) => {
      options.log(`paid jobs cannot get provider keys from Desktop: ${String(error).slice(0, 200)}`);
      return false;
    });
  }
  return host;
}
