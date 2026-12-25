/** What the wallet service is started with on the main network. Public addresses of AgenC, and the owner's own connection. */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import tokenTable from "../../../../../packaging/market-usdc.json";
import { MARKET_DELIVERY_STORE } from "../../../../shared/deliveryStore.js";
import { AGENC_CONNECTION_URL, agencConnectionUrl } from "../../../market/marketConnection.js";
import type { BotConfig, BotPaths } from "../contract.js";
import { nodeCommand, programFile, serviceFile } from "../programs.js";
import { readWhole, writeWhole } from "../store/lines.js";
import { openService, type OpenWallet, type ServiceCommand } from "./wallet.js";

/** Random, made once. The connection's limits count by it. It says nothing about the person. */
export function installId(paths: BotPaths): string {
  try {
    const kept = readFileSync(paths.installId, "utf8").trim();
    if (/^bot-[0-9a-f]{32}$/.test(kept)) return kept;
  } catch { /* the first start */ }
  const made = "bot-" + randomBytes(16).toString("hex");
  writeWhole(paths.installId, made + "\n");
  return made;
}

export const ownConnection = (paths: BotPaths): string | null => readWhole<{ url: string }>(paths.connection)?.url ?? null;

export function connectionInfo(paths: BotPaths): { own: boolean; host: string } {
  const own = ownConnection(paths);
  return { own: !!own, host: new URL(own ?? AGENC_CONNECTION_URL).host };
}

/**
 * The bot does the work itself, so the service gets a job program that never runs a job. It only answers whether the bot
 * is there, which the service asks before it takes one. The computer falls asleep without a word, so services are on
 * offer only while the bot says that it waits (sell/shop.ts).
 */
export function startLine(paths: BotPaths, network: BotConfig["network"], hand = [process.execPath, programFile(), "hand"]) {
  const own = ownConnection(paths), agenc = () => agencConnectionUrl(installId(paths));
  return {
    earn: {
      attended: true,
      chosenRoomSetting: paths.takeJobs,
      executor: {
        argv: [...hand, "job", "{agent}", "{outbox}", "{files}", "{task}", "{prompt}"],
        mode: "sandboxed", isolatedJobRoom: true, jobRoom: true, byHand: true, envAllowlist: [],
        // It only starts a small program. On a computer under load that has taken more than ten seconds.
        readiness: { argv: [...hand, "ready", paths.home], timeoutMs: 30_000 },
      },
    },
    ...(network === "mainnet" && {
      // A Grok computer gives every name an inner address. AgenC's own hosts are then known by their certificate.
      hosted: { ...MARKET_DELIVERY_STORE, innerContentHosts: true },
      usdcLookupTable: { network, address: tokenTable.address },
      rpcUrl: own ?? agenc(),
      // It steps in while the owner's own one is away. While AgenC's is away, the wallet service goes on over Solana's public one by itself.
      ...(own !== null && { standInUrl: agenc() }),
    }),
  };
}

/** Read again at every start of the service: the connection may have changed. */
export function packagedService(command: Partial<ServiceCommand> = {}): OpenWallet {
  return start => {
    const file = serviceFile();
    if (!file && !command.argv) throw new Error("This build has no wallet service.");
    return openService({ argv: nodeCommand(file!), ...command, line: { ...startLine(start.paths, start.network), ...command.line } })(start);
  };
}
