import { reviewedModels } from "../../../../../shared/paidModels.js";

/** What a paid job on an OpenAI API key (`codex-api`) starts with: the dated snapshot the API serves. */
export const MODEL = "gpt-5.4-mini-2026-03-17";
/**
 * The models a seller can choose with an OpenAI key or a ChatGPT plan login (`codex-plan`). A plan has only those that its
 * own catalog lists: the room's check before a claim looks there for the chosen one (`planRefusal`), and that claim's job
 * runs on that model only.
 */
export const PLAN_MODELS: readonly string[] = reviewedModels.openai.map((model) => model.id);
export type PlanModel = string;
export const isPlanModel = (v: unknown): v is PlanModel => typeof v === "string" && PLAN_MODELS.includes(v);
