// The least one ChatGPT plan call can cost, in cents: the price of the smallest first call the room's check admits
// (`checkCodexPlan` in main/market/jobRoom/connected/codex/responses.ts), at the reviewed rate (`CODEX_PRICE`).
// What a paid job has to leave for the model is the chosen model's own price (`firstCall` in paidModels.ts).
import { CODEX_PRICE, codexMinimum } from "../vendor/agenc-wallet/codex-allowance.js";

export const PLAN_MIN_CENTS = Math.ceil(codexMinimum(true, 0, false).units / CODEX_PRICE.cent);
