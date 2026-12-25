import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { paidAgentStore, markPaidAgentRefused } from "../../../src/main/market/paidAgent.js";
import { walletRoomLaunch } from "../../../src/main/market/roomLaunch.js";
import { verificationFetch } from "../room-acp/verify-standin.mjs";
import { verifyRoomProvider } from "../../../src/main/market/verifyRoomProvider.js";
import { serveJobKeys } from "../../../src/main/market/jobKeys.js";
import { paidImagePresent } from "../../../src/main/market/jobRoom/acp/images.js";
import { piRoomAgents, type PiRoomAgent } from "../../../src/shared/piRoomAgents.js";

const assets = process.env.AGENC_PI_ADMISSION;
it.skipIf(!assets)(
  "admits the selected Pi image and login only for supported jobs",
  async () => {
    const folder = await mkdtemp(join(tmpdir(), "pi-ready-"));
    const store = paidAgentStore(folder, {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s),
      decryptString: (b) => b.toString(),
    });
    const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}),
    readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, resolve("vendor/agenc-job-room.mjs"), folder),
    verifyProvider: (id, version, token, stop) => verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, verificationFetch(join(folder, "verify-routes"))),
  });
    const fake = "practice-pi-credential-for-readiness";
    async function ready(kind: string) {
      let output = "";
      try {
        const result = await promisify(execFile)(
          process.execPath,
          [resolve("vendor/agenc-job-room.mjs"), "self-test", assets!, folder, "room-model-admission-v1", "admit", "external", kind],
          { timeout: 90000 },
        );
        output = result.stdout;
      } catch (error) {
        output = (error as { stdout: string }).stdout;
      }
      expect(output).not.toContain(fake);
      return JSON.parse(output);
    }
    try {
      expect(paidImagePresent(assets!, "pi-openai")).toBe(true);
      for (const id of Object.keys(piRoomAgents) as PiRoomAgent[]) {
        const key = (id === "pi-anthropic" ? "sk-ant-api03-" : "") + fake + id;
        store.save(id, key);
        expect(await ready("public")).toMatchObject({ ok: true });
        for (const kind of ["private", "service"]) expect((await ready(kind)).ok).toBe(false);
        markPaidAgentRefused(folder, store.roomLogin()!.version!, key);
        expect((await ready("public")).ok).toBe(false);
      }
    } finally {
      await door.close();
      await rm(folder, { recursive: true, force: true });
    }
  },
  180000,
);
