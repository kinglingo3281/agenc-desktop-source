import { appendFileSync } from "node:fs";
// Host-side verification transport with fixed test responses.
export const verificationFetch = (routeFile) => async (input, init) => {
  const url = String(input);
  if (routeFile) appendFileSync(routeFile, new URL(url).pathname + "\n");
  const headers = new Headers(init.headers);
  const bearer = headers.get("authorization")?.slice(7);
  const secret = bearer ?? headers.get("x-goog-api-key") ?? headers.get("x-api-key");
  if (secret === "room-verification-invalid" || secret?.includes("revoked")) return Response.json({}, {status:401});
  if (secret && !/^(?:sk-ant-api03-)?practice-(?:credential-|pi-)/.test(secret)) throw Error("Expected a test login");
  switch (url) {
    case "https://api.x.ai/v1/api-key":
      return Response.json({api_key_blocked:false,api_key_disabled:false,team_blocked:false,acls:secret?.endsWith("-no-chat") ? ["api-key:model:*"] : ["api-key:model:*","api-key:endpoint:*"]});
    case "https://api.openai.com/v1/models/gpt-6-luna": return Response.json({id:"gpt-6-luna"});
    case "https://api.anthropic.com/v1/models/claude-haiku-4-5-20251001": return Response.json({id:"claude-haiku-4-5-20251001"});
    case "https://api.openai.com/v1/responses":
      if (init.body !== "{}") throw Error("Expected a validation request without model input");
      return Response.json({error:{type:"invalid_request_error",param:"model",message:"Model is required"}},{status:400});
    case "https://api.x.ai/v1/models/grok-4.7": return Response.json({id:"grok-4.7"});
    case "https://opencode.ai/console/api/v1/models": {
      const models = {"deepseek-v4.1-flash":{id:"deepseek-v4.1-flash"},hy4:{id:"hy4"}};
      return Response.json({opencode:{models},"opencode-go":{models}});
    }
    case "https://opencode.ai/inference/openai/v1/chat/completions":
    case "https://opencode.ai/inference/go/openai/v1/chat/completions":
    case "https://inference-api.nousresearch.com/v1/chat/completions":
      if (init.body !== "{}") throw Error("Expected a validation request without model input");
      return Response.json({error:{type:"invalid_request_error",param:"model",message:"Model is required"}},{status:400});
    case "https://inference-api.nousresearch.com/v1/models":
      return secret ? Response.json({data:[{id:"qwen/qwen4-35b-a3b"}]}) : Response.json({}, {status:401});
    case "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent":
    case "https://aiplatform.googleapis.com/v1/projects/test-project/locations/global/publishers/google/models/gemini-3.8-flash:generateContent":
      if (init.body !== "{}") throw Error("Expected an empty access check");
      return Response.json({error:{status:"INVALID_ARGUMENT",message:"contents are required"}}, {status:400});
    default: throw Error("Unexpected verification route");
  }
};
