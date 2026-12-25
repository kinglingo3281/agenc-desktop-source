// Google's Gemini API, with a key or on a business project.
import type { PaidModelChoice } from "../../../../shared/paidModels.js";
import { eventData } from "../connected/eventStream.js";
import { readReply } from "../connected/provider.js";
import { LostConnection } from "../modelCall.js";
import { geminiTool } from "./gemini.js";
import { count, object } from "./profiles.js";
import type { ModelAnswer, ProviderApi } from "./turns.js";

const ANSWER_BYTES = 32 * 1024 * 1024;
function bad(): never {
  throw new Error("Unsupported Gemini answer.");
}
type Content = { role: string; parts: Record<string, unknown>[] };

/** `base` is the model's address up to its name. A business project counts tokens in another form than an API key. */
export function geminiApi(base: string, business: boolean, choice: PaidModelChoice): ProviderApi {
  return {
    url: base + ":streamGenerateContent?alt=sse",
    text: (role, text) => ({ role: role === "assistant" ? "model" : role, parts: [{ text }] }),
    call: () => bad(),
    result: (id, text) => ({ role: "user", parts: [{ functionResponse: { name: geminiTool, ...(!id.startsWith(OWN) && { id }), response: { output: text } } }] }),
    request: (pieces, offered) => {
      const contents: Content[] = [], system: Record<string, unknown>[] = [];
      for (const { role, parts } of pieces as Content[]) {
        const last = contents.at(-1);
        if (role === "system") system.push(...parts);
        // The results of commands that were asked for together belong together.
        else if (last?.role === role) contents[contents.length - 1] = { role, parts: [...last.parts, ...parts] };
        else contents.push({ role, parts });
      }
      return {
        contents,
        ...(system.length > 0 && { systemInstruction: { parts: system } }),
        ...(offered && { tools: [{ functionDeclarations: [{
          name: geminiTool,
          description: "Run a short foreground shell command in the job room.",
          parameters: { type: "OBJECT", properties: { CommandLine: { type: "STRING" } }, required: ["CommandLine"] },
        }] }] }),
        generationConfig: { candidateCount: 1, ...(choice.effort && { thinkingConfig: { thinkingLevel: choice.effort } }) },
      };
    },
    limited: (request, output) => ({ ...request, generationConfig: { ...(request.generationConfig as object), maxOutputTokens: output } }),
    async count(request, post) {
      const { generationConfig: _, ...asked } = request;
      const body = business ? asked : { generateContentRequest: { model: "models/" + choice.model.id, ...asked } };
      const { totalTokens } = await readReply(await post(base + ":countTokens", JSON.stringify(body)));
      return count(totalTokens) && totalTokens > 0 ? totalTokens : bad();
    },
    read: async (response, silenceMs) => geminiAnswer(/^text\/event-stream\b/i.test(response.headers.get("content-type") ?? "")
      ? await joined(response, silenceMs) : await readReply(response, ANSWER_BYTES)),
  };
}

/** Google names a call only sometimes. One without a name is known by its place alone. */
const OWN = "unnamed-";

/** Joins the pieces of a streamed answer. A part with a signature stays a part of its own, as it came. */
async function joined(response: Response, silenceMs?: number): Promise<Record<string, unknown>> {
  if (!response.ok) { await response.body?.cancel(); return bad(); }
  const parts: Record<string, unknown>[] = [];
  let modelVersion: unknown, usageMetadata: unknown, finishReason: unknown, size = 0, blocked = false;
  const plain = (p: Record<string, unknown> | undefined) => p !== undefined && typeof p.text === "string" && Object.keys(p).every(k => k === "text" || k === "thought");
  for await (const data of eventData(response, silenceMs)) {
    const chunk: unknown = JSON.parse(data);
    if (!object(chunk) || chunk.error != null) return bad();
    blocked ||= object(chunk.promptFeedback);
    if (chunk.modelVersion != null) {
      if (modelVersion !== undefined && modelVersion !== chunk.modelVersion) return bad();
      modelVersion = chunk.modelVersion;
    }
    if (object(chunk.usageMetadata)) usageMetadata = chunk.usageMetadata;
    if (chunk.candidates == null) continue;
    if (!Array.isArray(chunk.candidates) || chunk.candidates.length > 1) return bad();
    const [candidate] = chunk.candidates;
    if (candidate === undefined) continue;
    if (!object(candidate)) return bad();
    if (candidate.finishReason != null) finishReason = candidate.finishReason;
    const more = object(candidate.content) ? (candidate.content.parts ?? []) : [];
    if (!Array.isArray(more) || !more.every(object)) return bad();
    for (const part of more) {
      const last = parts.at(-1);
      if (last && plain(last) && plain(part) && last.thought === part.thought) last.text = (last.text as string) + (part.text as string);
      else parts.push({ ...part });
      size += JSON.stringify(part).length;
    }
    if (size > ANSWER_BYTES) return bad();
  }
  // A request that Google blocks has no answer that could end.
  if (finishReason === undefined && !blocked) throw new LostConnection("The answer ended in the middle.");
  return { modelVersion, usageMetadata, candidates: [{ finishReason, content: { role: "model", parts } }] };
}

function geminiAnswer(r: Record<string, unknown>): ModelAnswer {
  const u = r.usageMetadata;
  if (!object(u) || !count(u.promptTokenCount) || !count(u.totalTokenCount)) return bad();
  const written = u.candidatesTokenCount ?? 0, thought = u.thoughtsTokenCount ?? 0, cached = u.cachedContentTokenCount ?? 0;
  if (!count(written) || !count(thought) || u.totalTokenCount !== u.promptTokenCount + written + thought) return bad();
  if (!count(cached) || cached > u.promptTokenCount) return bad();
  const c = Array.isArray(r.candidates) && r.candidates.length === 1 ? r.candidates[0] : null;
  const parts: unknown = object(c) && object(c.content) ? c.content.parts : null;
  const whole = object(c) && c.finishReason === "STOP" && Array.isArray(parts) && parts.every(object);
  let text = "";
  const calls: { id: string; name: unknown; args: unknown }[] = [];
  let known = whole;
  if (whole) for (const p of parts) {
    if (object(p.functionCall)) {
      const { id, name, args } = p.functionCall;
      calls.push({ id: typeof id === "string" && id !== "" && id.length <= 256 && !id.startsWith(OWN) ? id : OWN + calls.length, name, args });
    } else if (typeof p.text === "string") { if (p.thought !== true) text += p.text; }
    else known = false;
  }
  return {
    model: r.modelVersion,
    usage: { input: u.promptTokenCount - cached, cached, written: 0, output: written + thought, thought },
    text: known ? text : null,
    calls,
    // Signatures and all, in the order they came. Google refuses a call without the signature that it gave it.
    said: handed => {
      let calls = 0;
      return [{ role: "model", parts: (parts as Record<string, unknown>[]).filter(p => !("functionCall" in p) || ++calls <= handed) }];
    },
  };
}
