import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, vi } from "vitest";
import { buildSync } from "esbuild";
import { roomClaim } from "../../../../../tests/fixtures/room-agent/claim.js";

it.skipIf(process.platform === "win32")(
  "cancels a count in a detached job when its wallet exits",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-pipe-"));
    const mark = join(dir, "count"),
      stopped = join(dir, "stopped");
    const room = join(dir, "room.mjs");
    const life = fileURLToPath(new URL("../walletLife.ts", import.meta.url));
    const provider = fileURLToPath(new URL("./provider.ts", import.meta.url));
    buildSync({
      stdin: {
        contents: `
    import {walletLife} from ${JSON.stringify(life)};
    import {createProviderProxy,PLACEHOLDER} from ${JSON.stringify(provider)};
    import {writeFileSync} from "node:fs";
    const life=walletLife(process.env.AGENC_JOB_WALLET_PID);
    const send=async(url,init)=>{
      if (!url.endsWith("count_tokens")) {writeFileSync(${JSON.stringify(mark)},"paid");throw Error();}
      writeFileSync(${JSON.stringify(mark)},"count");
      await new Promise(resolve=>init.signal.addEventListener("abort",resolve,{once:true}));
      return Response.json({input_tokens:1});
    };
    const p=createProviderProxy("fake-wallet-pipe-credential",10,life.signal,send,{current:life.current});
    const r=await p.request({host:"127.0.0.1:18321",path:"/v1/messages",method:"POST",authorization:"Bearer "+PLACEHOLDER,
      body:{model:"claude-haiku-4-5-20251001",messages:[{role:"user",content:"test"}],max_tokens:2}});
    writeFileSync(${JSON.stringify(stopped)},String(r.status)); life.close();
  `,
        resolveDir: dir,
      },
      platform: "node",
      format: "esm",
      bundle: true,
      outfile: room,
    });
    const wallet = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {spawn} from "node:child_process"; spawn(process.execPath,[process.argv[1]],{stdio:["ignore","ignore","ignore","pipe"],detached:true,env:{AGENC_JOB_WALLET_PID:String(process.pid)}});setInterval(()=>{},1000);',
        room,
      ],
      { stdio: "ignore" },
    );
    try {
      await vi.waitFor(() => expect(existsSync(mark)).toBe(true), {
        timeout: 3000,
      });
      wallet.kill("SIGKILL");
      await vi.waitFor(() => expect(existsSync(stopped)).toBe(true), {
        timeout: 3000,
      });
      expect(readFileSync(mark, "utf8")).toBe("count");
      expect(readFileSync(stopped, "utf8")).toBe("502");
    } finally {
      wallet.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

// The wallet reads what its job prints. With the wallet gone, the job's next line was an error nobody took: the program
// ended there, with its agent still running and its claim marked as in use for good.
it.skipIf(process.platform === "win32")(
  "lets a job that still prints give up its claim when its wallet exits",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "wallet-gone-"));
    const claim = roomClaim(dir, 10, 10, "core");
    const active = join(claim.round, "../.agent-active");
    const room = join(dir, "room.mjs");
    const life = fileURLToPath(new URL("../walletLife.ts", import.meta.url));
    const spend = fileURLToPath(new URL("./claimSpend.ts", import.meta.url));
    buildSync({
      stdin: {
        contents: `
    import {walletLife} from ${JSON.stringify(life)};
    import {takeClaimReservation} from ${JSON.stringify(spend)};
    import {setTimeout as ends} from "node:timers/promises";
    const life=walletLife(process.env.AGENC_JOB_WALLET_PID);
    const claim=takeClaimReservation(${JSON.stringify(claim)},10,"core");
    life.signal.addEventListener("abort",async()=>{
      for (const line of ["command 1: stopped","removed what Core kept of the job"]) {process.stderr.write(line+"\\n");await ends(20);}
      claim.close();
    });
  `,
        resolveDir: dir,
      },
      platform: "node",
      format: "esm",
      bundle: true,
      outfile: room,
    });
    const wallet = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        'import {spawn} from "node:child_process"; const room=spawn(process.execPath,[process.argv[1]],{stdio:["ignore","pipe","pipe","pipe"],detached:true,env:{AGENC_JOB_WALLET_PID:String(process.pid)}});room.stdout.resume();room.stderr.resume();setInterval(()=>{},1000);',
        room,
      ],
      { stdio: "ignore" },
    );
    try {
      await vi.waitFor(() => expect(existsSync(active)).toBe(true), {
        timeout: 3000,
      });
      wallet.kill("SIGKILL");
      await vi.waitFor(() => expect(existsSync(active)).toBe(false), {
        timeout: 3000,
      });
    } finally {
      wallet.kill();
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
