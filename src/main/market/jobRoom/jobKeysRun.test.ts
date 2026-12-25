// The program side: the keys from Desktop's door reach Core's session, under
// the settings every job gets, and a model call refused for its key ends the
// job with a reason that names the key and tells Desktop.
import { describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const core = vi.hoisted(() => ({
  roomCall:vi.fn(async()=>({content:[{type:'text',text:'practice output'}]})),
  inbox: [] as unknown[], prompt: vi.fn(), spawnAgent: vi.fn(async (_params: unknown) => ({ agentId: "worker" })),
  request: vi.fn(async () => ({})), stopAgent: vi.fn(async () => {}),
}));
vi.mock("../../../vendor/agenc-sdk/index.js", async original => ({
  ...await original<object>(),
  connect: async () => ({
    spawnAgent: core.spawnAgent,
    attachAgent: async () => ({ session: { sessionId: "turn", prompt: core.prompt } }),
    agentLogs: async () => ({}), request: core.request, stopAgent: core.stopAgent, close: async () => {},
  }),
}));
vi.mock("./room.js", async original => ({
  ...await original<object>(),
  readyRoomHost: async () => ({ kind: "kvm" }), loadRoomAssets: async () => ({}),
  openJobRoom: async () => ({}), closeJobRoom: async () => {},
}));
vi.mock("./coreRecord.js", async original => ({
  ...await original<object>(),
  noteJob: async () => ({ file: "unused", record: {} }), noteAgent: async () => ({}),
  settleEarlierJobs: async () => [], keptInOwnFolder: () => true, settle: async () => true,
}));
vi.mock("./probe.js", () => ({ roomSelfTest: async () => ({ ok: true, ms: 1, checks: [] }) }));
vi.mock("./toolServer.js", () => ({ ROOM_SERVER_NAME: "room", ROOM_TOOL_DISPATCH_NAME: "tool",
  startRoomToolServer: async (_room: unknown, options: { takeInbox: () => Promise<unknown> }) => ({ call:async (...call: []) => { core.inbox.push(await options.takeInbox()); return core.roomCall(...call); }, endpoint: "http://localhost", token: "test", close: async () => {}, idle: async () => {}, commandCount: () => 0 }) }));

import { coreTurnFailure, creditsRefusal, KEY_REFUSED_EXIT, keyRefusal, keyRefusalReason, noCreditsReason, noDeliveryExit, runJob, withoutMentions } from "./job.js";
import { repositoryNote } from "./repository.js";

function turnEnding(result: { finalMessage: string; stopReason: string; exitCode: number }, events: unknown[] = []) {
  core.prompt.mockImplementation(() => ({
    async *[Symbol.asyncIterator]() { for (const event of events) yield event; },
    result: async () => result,
  }));
}

/** Core's own failure of the turn, as the SDK hands it on. */
function coreFailed(message: string, code = "turn_execution_failed") {
  return { type: "session_event", event: { type: "turn_failed", payload: { turnId: "t1", code, message } } };
}

const REFUSED = "deepseek authentication failed (HTTP 401): deepseek provider requires credentials";
const DEEPSEEK = { provider: "deepseek", model: null } as const;
// Core 0.19.38's own words for a model call whose account has no credits left (LLMFundsError), as a seller's Kimi key gave them.
const NO_CREDITS = "kimi error: provider credits or billing quota exhausted";
const KIMI = { provider: "kimi", model: null } as const;

async function job(more: Partial<Parameters<typeof runJob>[0]>) {
  const dir = await mkdtemp(join(tmpdir(), "job-keys-run-"));
  try {
    return await runJob({ roomDir: dir, agencCommand: "/fake/agenc", assetsDir: dir, seconds: 60, request: "Answer",
      outboxDir: null, filesPrefix: null, payCents: 10, env: { AGENC_HOME: dir }, log() {}, ...more });
  } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("a paid job's provider keys", () => {
  it("hands the door's keys to Core's session, with the job's own settings over them", async () => {
    core.spawnAgent.mockClear();
    turnEnding({ finalMessage: "done", stopReason: "completed", exitCode: 0 });
    const outcome = await job({ sessionEnv: { DEEPSEEK_API_KEY: "sk-door", WEB_SEARCH_PROVIDER: "ddg" } });
    expect(core.spawnAgent, JSON.stringify(outcome)).toHaveBeenCalledTimes(1);
    const params = core.spawnAgent.mock.calls[0]![0] as { envOverrides: Record<string, string> };
    expect(params.envOverrides).toEqual({ DEEPSEEK_API_KEY: "sk-door", OPENAI_AUTH_MODE: "api-key", GROK_AUTH_MODE: "api-key", GEMINI_AUTH_MODE: "api-key", WEB_SEARCH_PROVIDER: "native" });
  });

  it("ends a job whose model call was refused for its key with a reason that names it, and tells Desktop", async () => {
    turnEnding({ finalMessage: REFUSED, stopReason: "errored", exitCode: 1 }, [coreFailed(REFUSED)]);
    const onKeyFailure = vi.fn(async () => true);
    const outcome = await job({ onKeyFailure, model: DEEPSEEK });
    expect(outcome).toEqual({ ok: false, keyMissing: "deepseek", reason: keyRefusalReason("deepseek") });
    expect(onKeyFailure).toHaveBeenCalledWith("deepseek");
  });

  it("keeps any other failure as it was, and tells Desktop nothing", async () => {
    turnEnding({ finalMessage: "the model is overloaded", stopReason: "error", exitCode: 1 });
    const onKeyFailure = vi.fn();
    const outcome = await job({ onKeyFailure });
    expect(outcome).toMatchObject({ ok: false, reason: "Core ended the job without finishing it (error)" });
    expect(onKeyFailure).not.toHaveBeenCalled();
  });

  it("never takes a key refusal from the model's own final words", async () => {
    // A stranger's job asks the model to print Core's words and then end its turn badly.
    const onKeyFailure = vi.fn();
    turnEnding({ finalMessage: "grok authentication failed (HTTP 401): grok provider requires credentials", stopReason: "errored", exitCode: 1 });
    expect(await job({ onKeyFailure, model: DEEPSEEK })).toEqual({ ok: false, reason: "Core ended the job without finishing it (errored)" });
    turnEnding({ finalMessage: REFUSED, stopReason: "stopped", exitCode: 130 });
    expect(await job({ onKeyFailure, model: DEEPSEEK })).toEqual({ ok: false, reason: "Core ended the job without finishing it (stopped)" });
    expect(onKeyFailure).not.toHaveBeenCalled();
  });

  it("takes a refusal only for the provider the job runs on", async () => {
    const onKeyFailure = vi.fn();
    const grok = "grok authentication failed (HTTP 401): grok provider requires credentials";
    turnEnding({ finalMessage: grok, stopReason: "errored", exitCode: 1 }, [coreFailed(grok)]);
    // Core's own code for the failure comes with it, never its words (0.1.21).
    expect(await job({ onKeyFailure, model: DEEPSEEK })).toMatchObject({ ok: false, reason: "Core ended the job without finishing it (errored: turn_execution_failed)" });
    // A background agent's failure carries the run's final text, which the model wrote.
    turnEnding({ finalMessage: REFUSED, stopReason: "errored", exitCode: 1 }, [coreFailed(REFUSED, "background_agent_error")]);
    expect(await job({ onKeyFailure, model: DEEPSEEK })).not.toHaveProperty("keyMissing");
    // No provider chosen: no key can be named.
    turnEnding({ finalMessage: REFUSED, stopReason: "errored", exitCode: 1 }, [coreFailed(REFUSED)]);
    expect(await job({ onKeyFailure })).not.toHaveProperty("keyMissing");
    expect(onKeyFailure).not.toHaveBeenCalled();
  });

  it("reads the provider from Core's words only, and only the chosen one", () => {
    expect(keyRefusal("grok authentication failed (HTTP 401)", "grok")).toBe("grok");
    expect(keyRefusal("grok authentication failed (HTTP 401)", "deepseek")).toBeNull();
    expect(keyRefusal("openai-compatible authentication failed (HTTP 403): bad key", "openai-compatible")).toBe("openai-compatible");
    expect(keyRefusal("deepseek provider requires credentials", "deepseek")).toBe("deepseek");
    expect(keyRefusal("deepseek provider requires credentials", null)).toBeNull();
    expect(keyRefusal(null, "deepseek")).toBeNull();
    expect(keyRefusal("HTTP 500 from the provider", "deepseek")).toBeNull();
    expect(coreTurnFailure(coreFailed(REFUSED))).toBe(REFUSED);
    expect(coreTurnFailure(coreFailed(REFUSED, "background_agent_error"))).toBeNull();
    expect(coreTurnFailure({ type: "message_committed", text: REFUSED })).toBeNull();
    expect(coreTurnFailure({ type: "session_event", event: { type: "agent_message", payload: { message: REFUSED } } })).toBeNull();
    expect(keyRefusalReason("deepseek")).not.toMatch(/—/);
  });

  it("runs the job on the provider and model Desktop chose, never on Core's default by chance", async () => {
    core.spawnAgent.mockClear();
    turnEnding({ finalMessage: "done", stopReason: "completed", exitCode: 0 });
    await job({ sessionEnv: { DEEPSEEK_API_KEY: "sk-door" }, model: { provider: "deepseek", model: "deepseek-v4.1-flash" } });
    expect(core.spawnAgent.mock.calls[0]![0]).toMatchObject({ provider: "deepseek", model: "deepseek-v4.1-flash" });
    core.spawnAgent.mockClear();
    await job({ sessionEnv: { DEEPSEEK_API_KEY: "sk-door" }, model: { provider: "deepseek", model: null } });
    const params = core.spawnAgent.mock.calls[0]![0] as Record<string, unknown>;
    expect(params.provider).toBe("deepseek");
    expect("model" in params).toBe(false);
  });

  it("exits so the worker gives the job up at once when the key was refused, and as before otherwise", () => {
    expect(noDeliveryExit({ ok: false, keyMissing: "grok", reason: keyRefusalReason("grok") })).toBe(KEY_REFUSED_EXIT);
    expect(noDeliveryExit({ ok: false, reason: "the job ended with no answer" })).toBe(1);
    expect(KEY_REFUSED_EXIT).not.toBe(1);
  });

  it("gives a job up at once when its key's account has no credits left, with its own reason, and leaves the key door alone", async () => {
    turnEnding({ finalMessage: "", stopReason: "errored", exitCode: 1 }, [coreFailed(NO_CREDITS)]);
    const onKeyFailure = vi.fn();
    const outcome = await job({ onKeyFailure, model: KIMI });
    expect(outcome).toEqual({ ok: false, keyMissing: "kimi", reason: noCreditsReason("kimi") });
    // 0.1.21 tried such a job three times and kept the claim (12-02, mainnet).
    expect(noDeliveryExit(outcome)).toBe(KEY_REFUSED_EXIT);
    // The key is there: Market must not ask for one.
    expect(onKeyFailure).not.toHaveBeenCalled();
  });

  it("gives the job up the same way when Core's error says the account has no credits", async () => {
    core.prompt.mockImplementation(() => ({
      async *[Symbol.asyncIterator]() { throw new Error(NO_CREDITS); },
      result: async () => ({ finalMessage: "", stopReason: "errored", exitCode: 1 }),
    }));
    expect(await job({ model: KIMI })).toEqual({ ok: false, keyMissing: "kimi", reason: noCreditsReason("kimi") });
  });

  it("takes no credits only from Core's own failure, and only for the provider the job runs on", async () => {
    const onKeyFailure = vi.fn();
    // A stranger's job asks the model to print Core's words and then end its turn badly.
    turnEnding({ finalMessage: NO_CREDITS, stopReason: "errored", exitCode: 1 });
    expect(await job({ onKeyFailure, model: KIMI })).toEqual({ ok: false, reason: "Core ended the job without finishing it (errored)" });
    const meta = "meta error: provider credits or billing quota exhausted";
    turnEnding({ finalMessage: "", stopReason: "errored", exitCode: 1 }, [coreFailed(meta)]);
    expect(await job({ onKeyFailure, model: KIMI })).toEqual({ ok: false, reason: "Core ended the job without finishing it (errored: turn_execution_failed)" });
    // A background agent's failure carries the run's final text, which the model wrote.
    turnEnding({ finalMessage: "", stopReason: "errored", exitCode: 1 }, [coreFailed(NO_CREDITS, "background_agent_error")]);
    expect(await job({ onKeyFailure, model: KIMI })).not.toHaveProperty("keyMissing");
    // No provider chosen: no account can be named.
    turnEnding({ finalMessage: "", stopReason: "errored", exitCode: 1 }, [coreFailed(NO_CREDITS)]);
    expect(await job({ onKeyFailure })).not.toHaveProperty("keyMissing");
    expect(onKeyFailure).not.toHaveBeenCalled();
  });

  it("reads each of Core 0.19.38's sentences for an account with no credits, for the chosen provider only", () => {
    expect(creditsRefusal(NO_CREDITS, "kimi")).toBe("kimi");
    expect(creditsRefusal("openai error: OpenAI says the account has no credits left or has reached its spending limit.", "openai")).toBe("openai");
    expect(creditsRefusal("grok error: xAI says the account has no credits left or has reached its spending limit.", "grok")).toBe("grok");
    expect(creditsRefusal("gemini error: Gemini says the Prepay credit balance is used up. Add credits to the billing account or turn on auto-reload, then try again.", "gemini")).toBe("gemini");
    expect(creditsRefusal(NO_CREDITS, "deepseek")).toBeNull();
    expect(creditsRefusal(NO_CREDITS, null)).toBeNull();
    expect(creditsRefusal(null, "kimi")).toBeNull();
    expect(creditsRefusal("provider credits or billing quota exhausted", "kimi")).toBeNull();
    expect(creditsRefusal("kimi error: 429 rate limit reached, try again later", "kimi")).toBeNull();
    // A refused key and an account with no credits stay apart.
    expect(creditsRefusal(REFUSED, "deepseek")).toBeNull();
    expect(keyRefusal(NO_CREDITS, "kimi")).toBeNull();
    expect(noCreditsReason("kimi")).toBe("the seller's AI model key has no credits left: top up the kimi account or add another key in Settings, then paid jobs can run");
    expect(noCreditsReason("kimi")).not.toMatch(/[—–]/);
    expect(noDeliveryExit({ ok: false, keyMissing: "kimi", reason: noCreditsReason("kimi") })).toBe(KEY_REFUSED_EXIT);
  });
});

it("sets the remaining dollar limit before Core can dispatch a three-cent inference",async()=>{
  const dispatch=vi.fn();
  core.spawnAgent.mockImplementationOnce(async raw=>{
    const {readFileSync}=await import("node:fs");
    const config=readFileSync((raw as {configPath:string}).configPath,"utf8");
    const ceiling=Number(/^max_budget_usd = ([0-9.]+)$/m.exec(config)?.[1] ?? Infinity);
    if (0.03<=ceiling) dispatch();
    expect(ceiling).toBe(0.01);
    return {agentId:"worker"};
  });
  turnEnding({finalMessage:"done",stopReason:"completed",exitCode:0});
  const result=await job({payCents:1});
  expect(result.ok).toBe(true);
  expect(dispatch).not.toHaveBeenCalled();
});

it("treats a fenced or wrapped room tool request as a refused call, never as the delivery",async()=>{
  const fenced="```json\n"+JSON.stringify({agenc_room:"run",arguments:{command:"echo practice"}})+"\n```";
  core.roomCall.mockClear();
  core.prompt.mockImplementation(()=>({async *[Symbol.asyncIterator](){},result:async()=>({finalMessage:fenced,stopReason:"completed",exitCode:0})}));
  const refused=await job({payCents:5});
  expect(refused.ok).toBe(false);
  expect(core.roomCall).not.toHaveBeenCalled();
  // Words around the JSON are no different; a corrected reply after one more ask goes on.
  let calls=0;
  core.prompt.mockClear();
  core.prompt.mockImplementation(()=>{
    const bare=JSON.stringify({agenc_room:"run",arguments:{command:"echo practice"}});
    const answer=++calls===1 ? "Sure: "+bare : calls===2 ? bare : "Finished.";
    return {async *[Symbol.asyncIterator](){},result:async()=>({finalMessage:answer,stopReason:"completed",exitCode:0})};
  });
  expect(await job({payCents:5})).toMatchObject({ok:true,answer:"Finished."});
});

it("asks for the form of a tool request again each time in a long job, and gives up on two in a row",async()=>{
  const bare=JSON.stringify({agenc_room:"run",arguments:{command:"echo practice"}});
  const replies=(said:readonly string[])=>{
    let calls=0;
    core.prompt.mockImplementation(()=>({async *[Symbol.asyncIterator](){},result:async()=>({finalMessage:said[calls++]!,stopReason:"completed",exitCode:0})}));
  };
  core.roomCall.mockClear();
  replies([bare,"Now the tests: "+bare,bare,bare,"```json\n"+bare+"\n```",bare,"Finished."]);
  expect(await job({payCents:5})).toMatchObject({ok:true,answer:"Finished."});
  expect(core.roomCall).toHaveBeenCalledTimes(4);
  replies([bare,"Now the tests: "+bare,"I run them: "+bare,"Finished."]);
  expect((await job({payCents:5})).ok).toBe(false);
});

it.each([[0.01,false],[0.04,true]])("tells the agent when little of the job's money is left (%d of 0.05 spent)",async(costUsd,told)=>{
  const heard:string[]=[];
  core.prompt.mockImplementation((message:string)=>{
    heard.push(message);
    const usage={type:"session_event",event:{type:"session_usage",payload:{runId:"r",totalTokens:9,modelCalls:heard.length,costUsd,hasUnknownCost:false,heldCostUsd:0}}};
    return {async *[Symbol.asyncIterator](){yield usage;},result:async()=>({finalMessage:heard.length===1 ? JSON.stringify({agenc_room:"run",arguments:{command:"ls"}}) : "Finished.",stopReason:"completed",exitCode:0})};
  });
  expect(await job({payCents:5})).toMatchObject({ok:true,answer:"Finished."});
  expect(heard.map(message=>message.includes("this job has little time or money left"))).toEqual([false,told]);
});

it("runs a capped session's local action through the same room and refuses other tools",async()=>{
  let calls=0;
  const action=(name:string)=>JSON.stringify({agenc_room:name,arguments:{command:"echo practice"}});
  core.roomCall.mockClear();
  core.prompt.mockImplementation((message:string)=>{
    expect(message).not.toContain("That tool has to be loaded");
    const answer = ++calls === 1 ? action("run") : message.includes("practice output") ? "Finished." : "";
    return {async *[Symbol.asyncIterator](){},result:async()=>({finalMessage:answer,stopReason:"completed",exitCode:0})};
  });
  expect(await job({payCents:5})).toMatchObject({ok:true,answer:"Finished."});
  expect(core.roomCall).toHaveBeenCalledWith("run",{command:"echo practice"});
  turnEnding({finalMessage:action("unknown"),stopReason:"completed",exitCode:0});
  expect((await job({payCents:5})).ok).toBe(false);
  expect(core.roomCall).toHaveBeenCalledTimes(1);
});

describe("the buyer's repository in AgenC's own room", () => {
  it("goes in with the agent's first command, once, and the agent is told after the customer's request", async () => {
    const repository = { owner: "octo", name: "hello", ref: "@scope/pkg@1.0.0", bytes: Buffer.from("an archive") };
    core.inbox.length = 0;
    const said = [JSON.stringify({ agenc_room: "run", arguments: { command: "ls" } }), JSON.stringify({ agenc_room: "run", arguments: { command: "ls" } }), "The review."], asked: string[] = [];
    core.prompt.mockImplementation((message: string) => {
      asked.push(message);
      return { async *[Symbol.asyncIterator]() {}, result: async () => ({ finalMessage: said[asked.length - 1], stopReason: "completed", exitCode: 0 }) };
    });
    expect(await job({ request: "Review my code.", repository })).toMatchObject({ ok: true, answer: "The review." });
    expect(core.inbox).toEqual([[{ name: "buyers-repository.tar.gz", bytes: repository.bytes }], []]);
    // The name of a tag can hold an at sign, which Core would read as a mention.
    expect(asked[0]).toContain("Review my code.\n----- END OF CUSTOMER REQUEST -----" + withoutMentions(repositoryNote(repository, "/work/pictures")));
    expect(asked[0]).not.toContain("@");
  });
});
