/**
 * The three delegation tools a chat gets next to the seven market tools:
 * hand a job to another agent, check on it, cancel it. Behind
 * AGENC_DESKTOP_TIMELINE=1.
 *
 * Narrowed like the market tools: every call is bound to the chat that owns
 * the tool server, so a chat sees and stops only the jobs it started (and
 * everything under them). Nothing here can approve a job, change a budget or
 * bring changes into a project: those are the person's, on the job card.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { isRetiredAgent, OUTSIDE_AGENT_IDS } from "../../shared/outsideAgents.js";
import { delegateAgentLabel, spendText, treeSpend, usd, type DelegateAgent, type DelegationJobView } from "../../shared/delegation.js";
import type { DelegateRequest, DelegateResult } from "./delegationHost.js";

/** What the tools need from the host. */
export interface DelegationToolHost {
  delegate(request: DelegateRequest): Promise<DelegateResult>;
  jobsOf(sessionId: string): DelegationJobView[];
  wait(jobId: string, timeoutMs: number, signal?: AbortSignal): Promise<DelegationJobView | null>;
  cancel(jobId: string): Promise<DelegationJobView | null>;
}

export const DELEGATE_TOOL_NAMES = ["market_delegate", "market_delegate_status", "market_delegate_cancel"] as const;

export const DELEGATE_TOOL_INSTRUCTIONS =
  "market_delegate hands a piece of work to another agent (agenc, or one of the person's own agents such as claude-code) " +
  "as a Market job with a price cap. It runs in its own chat and its own git worktree; the person may be asked first. " +
  "Its changes stay in its worktree until the person brings them in: never copy them into the project yourself. " +
  "Use market_delegate_status to follow a job and market_delegate_cancel to stop one and everything under it.";

/** What a Core chat's instructions keep about delegation; the rest is in market_delegate's description, which loads with it. */
export const DELEGATE_TOOL_POINTER =
  "market_delegate: hand work to another agent such as claude-code, with a price cap.";

// A retired agent (Gemini CLI) is not offered for new work.
const AGENTS = ["agenc", ...OUTSIDE_AGENT_IDS.filter(id => !isRetiredAgent(id))] as [DelegateAgent, ...DelegateAgent[]];
const WAIT_MS = 10 * 60 * 1000;

export const delegateToolShapes = {
  market_delegate: {
    agent: z.enum(AGENTS).describe("Who does the work: agenc, or the person's own agent (claude-code, codex, ...)."),
    job: z.string().min(1).max(8_000).describe("Exactly what to do, written for the other agent. It cannot ask you questions."),
    max_price_usd: z.number().positive().max(20).describe("The price cap in US dollars. The job is stopped if it costs more."),
    model: z.string().min(1).max(80).optional().describe("The other agent's model, only when a specific one is wanted."),
    wait: z.boolean().optional().describe("Wait for the delivery (up to 10 minutes) instead of returning once it started."),
  },
  market_delegate_status: {
    job_id: z.string().min(1).max(64).optional().describe("One job; without it, every job this chat started."),
    wait: z.boolean().optional().describe("Wait for the job to end (up to 10 minutes)."),
  },
  market_delegate_cancel: {
    job_id: z.string().min(1).max(64),
  },
} as const;

type ToolExtra = { signal: AbortSignal; _meta?: Record<string, unknown> };

function text(value: unknown, isError = false) {
  return { content: [{ type: "text" as const, text: JSON.stringify(value ?? null) }], ...(isError ? { isError: true } : {}) };
}

/** A job as the calling agent reads it: what came back, never the person's choices. */
export function jobForAgent(job: DelegationJobView, all: readonly DelegationJobView[]): Record<string, unknown> {
  return {
    job_id: job.id,
    agent: delegateAgentLabel(job.agent),
    state: job.state,
    status: job.stateText,
    price_cap: usd(job.capCents),
    spent: spendText(job.spend),
    spent_with_sub_jobs: spendText(treeSpend(all, job.id)),
    ...(job.parentJobId !== null ? { parent_job_id: job.parentJobId } : {}),
    ...(job.result !== null ? {
      result: job.result.text,
      changed_files: job.result.files.map(file => `${file.op} ${file.path} +${file.added} -${file.removed}`),
      ...(job.result.files.length > 0 ? { changes: job.changes === "brought_in" ? "The person brought these changes into the project."
        : job.changes === "discarded" ? "The person discarded these changes."
          : "The changes wait in the job's worktree for the person. They are not in the project." } : {}),
    } : {}),
    ...(job.branch !== null ? { branch: job.branch } : {}),
  };
}

export function registerDelegateTools(server: McpServer, host: DelegationToolHost, owner: { readonly sessionId: string; readonly cwd: string }): void {
  server.registerTool("market_delegate", {
    description: "Hand a piece of work to another agent as a Market job with a price cap. It works in its own chat and git worktree; the person may be asked first. " +
      "Its changes stay in its worktree until the person brings them in: never copy them into the project yourself. " +
      "Use market_delegate_status to follow a job and market_delegate_cancel to stop one and everything under it.",
    inputSchema: delegateToolShapes.market_delegate,
    annotations: { readOnlyHint: false, idempotentHint: false },
  }, async (args: { agent: DelegateAgent; job: string; max_price_usd: number; model?: string; wait?: boolean }, extra: ToolExtra) => {
    const toolUseId = extra._meta?.["agenccode/toolUseId"];
    const result = await host.delegate({
      parentSessionId: owner.sessionId, parentCwd: owner.cwd, agent: args.agent, text: args.job,
      capCents: Math.round(args.max_price_usd * 100), signal: extra.signal,
      ...(typeof toolUseId === "string" && toolUseId.length > 0 ? { callId: toolUseId } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.wait === true ? { wait: true, waitMs: WAIT_MS } : {}),
    });
    const all = host.jobsOf(owner.sessionId);
    if (!result.ok) return text({ ok: false, message: result.message, ...(result.job ? { job: jobForAgent(result.job, all) } : {}) }, true);
    return text({ ok: true, job: jobForAgent(result.job, all) });
  });

  server.registerTool("market_delegate_status", {
    description: "Check on the jobs this chat handed to other agents.",
    inputSchema: delegateToolShapes.market_delegate_status,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  }, async (args: { job_id?: string; wait?: boolean }, extra: ToolExtra) => {
    const mine = host.jobsOf(owner.sessionId);
    if (args.job_id === undefined) return text({ ok: true, jobs: mine.map(job => jobForAgent(job, mine)) });
    if (!mine.some(job => job.id === args.job_id)) return text({ ok: false, message: "This chat has no job with that id." }, true);
    if (args.wait === true) await host.wait(args.job_id, WAIT_MS, extra.signal);
    const now = host.jobsOf(owner.sessionId);
    const job = now.find(item => item.id === args.job_id)!;
    return text({ ok: true, job: jobForAgent(job, now) });
  });

  server.registerTool("market_delegate_cancel", {
    description: "Cancel a job this chat handed to another agent, and every job under it.",
    inputSchema: delegateToolShapes.market_delegate_cancel,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
  }, async (args: { job_id: string }) => {
    const mine = host.jobsOf(owner.sessionId);
    if (!mine.some(job => job.id === args.job_id)) return text({ ok: false, message: "This chat has no job with that id." }, true);
    const job = await host.cancel(args.job_id);
    const now = host.jobsOf(owner.sessionId);
    return text({ ok: true, job: job !== null ? jobForAgent(job, now) : null });
  });
}
