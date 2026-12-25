import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it, type TestContext } from "vitest";
import { WALLET_CAPABILITIES } from "../../../src/vendor/agenc-wallet/types.js";
import { paidAgentStore, markPaidAgentRefused } from "../../../src/main/market/paidAgent.js";
import { walletRoomLaunch } from "../../../src/main/market/roomLaunch.js";
import { verificationFetch } from "../room-acp/verify-standin.mjs";
import { verifyRoomProvider } from "../../../src/main/market/verifyRoomProvider.js";
import { serveJobKeys } from "../../../src/main/market/jobKeys.js";
import { acpProfiles } from "../../../src/main/market/jobRoom/acp/profiles.js";
import type { AcpRoomAgent } from "../../../src/shared/paidRoomAgents.js";
const assets = process.env.AGENC_ACP_ADMISSION;
async function fixture({ onTestFinished }: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), "acp-admit-"));
  const fake = "practice-credential-for-ready-room";
  const sealer = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  };
  const store = paidAgentStore(folder, sealer);
  const door = await serveJobKeys({ folder, roomAgent: store.doorLogin, lease: store.lease, sessionEnv: () => ({}),
    readLaunch: socket => walletRoomLaunch(socket, process.pid, process.execPath, resolve("vendor/agenc-job-room.mjs"), folder),
    verifyProvider: (id, version, token, stop) => verifyRoomProvider(folder, id, version, token, stop, store.freshLogin, verificationFetch(join(folder, "verify-routes"))),
  });
  const check = (kind: string, modern = true) =>
    new Promise<{ ok: boolean; failure?: string }>((yes, no) => {
      execFile(
        process.execPath,
        [
          resolve("vendor/agenc-job-room.mjs"),
          "self-test",
          assets!,
          folder,
          ...(modern ? ["room-model-admission-v1"] : []),
          "admit",
          "external",
          kind,
        ],
        { timeout: 90000 },
        (err, stdout, stderr) => {
          if ((stdout + stderr).includes(fake))
            return no(new Error("The readiness report exposed a credential."));
          try {
            yes(JSON.parse(stdout));
          } catch {
            no(new Error("No readiness report. Exit " + err?.code));
          }
        },
      );
    });
  onTestFinished(async () => {
    await door.close();
    await rm(folder, { recursive: true, force: true });
  });
  return { store, check, fake, folder };
}

it.skipIf(!assets)(
  "requires a calling wallet that knows the chosen model's price",
  async (ctx) => {
    const { store, check, fake } = await fixture(ctx);
    store.save("grok", fake);
    expect(await check("public", false)).toMatchObject({
      ok: false,
      failure: expect.stringContaining("Market update"),
    });
  },
  90000,
);

it.skipIf(!assets)(
  "checks a new login with the provider before a signed claim",
  async (ctx) => {
    const { store, check, fake } = await fixture(ctx);
    store.save("grok", fake + "-revoked");
    const advertised = (WALLET_CAPABILITIES as readonly string[]).includes("room-model-admission-v1");
    expect
      .soft(await check("public", advertised))
      .toMatchObject({ ok: false, failure: expect.stringContaining("verify") });
    expect(store.credential() === null).toBe(true);
  },
  90000,
);

it.skipIf(!assets)(
  "checks the selected ready image and login for each profile before a public claim",
  async (ctx) => {
    const { store, check, fake, folder } = await fixture(ctx);
    for (const id of Object.keys(acpProfiles) as AcpRoomAgent[]) {
      if (id === "dsh") continue; // Its separate image has no saved key. See AGENC_DSH_NATIVE.
      const value =
        id === "antigravity-business"
          ? "vertex." +
            Buffer.from(
              JSON.stringify({ project: "test-project", access: fake, expires: Date.now() + 300000 }),
            ).toString("base64url")
          : fake + "-" + id;
      store.save(id, value);
      for (const kind of ["service", "private"])
        expect(await check(kind)).toMatchObject({ ok: false, failure: expect.stringContaining("Core") });
      const report = await check("public");
      expect(report, id + " " + (report.failure ?? "")).toMatchObject(id.startsWith("antigravity")
        ? {ok:false, failure:expect.stringContaining("token limit")} : {ok:true});
      markPaidAgentRefused(folder, store.roomLogin()!.version!, value, undefined, id);
      expect(await check("public")).toMatchObject({ ok: false, failure: expect.stringContaining("login") });
    }
  },
  200000,
);


it.skipIf(!assets)("parks a known xAI entitlement refusal before another provider check", async ctx => {
  const {store, check, fake, folder} = await fixture(ctx);
  store.save("grok", fake + "-no-chat");
  expect(await check("public")).toMatchObject({ok:false, failure:expect.stringContaining("verify")});
  expect(await check("public")).toMatchObject({ok:false, failure:expect.stringContaining("login")});
  expect(await readFile(join(folder, "verify-routes"), "utf8")).toBe("/v1/api-key\n");
});
