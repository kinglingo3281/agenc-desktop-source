import { describe, expect, it, vi } from "vitest";
import { coreModels } from "./helpers/core-model-list.js";
import { discoverOllamaCloudModels } from "../src/main/ollama-cloud-discovery.js";
import { resolveProviderModelDiscoveryTarget } from "../src/main/provider-model-discovery-policy.js";
import { providerEnvOverrides, scrubProviderSecrets } from "../src/main/providerEnvOverrides.js";
import { parseOllamaCloudModels } from "../src/shared/ollamaCloudProvider.js";
import { OLLAMA_CLOUD_MODELS } from "../src/shared/ollamaCloudModels.js";
import { modelsForPicker } from "../src/renderer/src/modelPickerModels.js";
import { catalogVision, catalogContextWindow, isModelUnavailable, modelsForProvider } from "../src/renderer/src/modelCatalog.js";
import { providerMeta } from "../src/renderer/src/providerCatalog.js";
import { effortLevelsFor } from "../src/renderer/src/effort.js";

const endpoint = "https://ollama.com/v1";
const fixture = () => ({ data: OLLAMA_CLOUD_MODELS.map(m => ({ id: m.model })) });

describe("Ollama Cloud account", () => {
  it("uses the standard cloud key flow separately from local Ollama", () => {
    expect(providerMeta("ollama-cloud")).toMatchObject({kind:"cloud",envVar:"OLLAMA_API_KEY",listModelsUrl:endpoint,featured:true});
    expect(providerMeta("ollama")).toMatchObject({kind:"local",localUrl:"http://127.0.0.1:11434"});
    expect(providerEnvOverrides({OLLAMA_API_KEY:"launched"},{OLLAMA_API_KEY:"stored"})).toEqual({OLLAMA_API_KEY:"stored"});
    expect(providerEnvOverrides({OLLAMA_API_KEY:"launched"},{},["OLLAMA_API_KEY"])).toEqual({});
    expect(scrubProviderSecrets({OLLAMA_API_KEY:"private",PATH:"path"})).toEqual({PATH:"path"});
    expect(resolveProviderModelDiscoveryTarget("ollama-cloud",endpoint,"OLLAMA_API_KEY")).toMatchObject({baseUrl:endpoint,authEnvVar:"OLLAMA_API_KEY"});
    for(const url of ["http://ollama.com/v1","https://attacker.invalid/v1","https://ollama.com.evil.invalid/v1"]) {
      expect(()=>resolveProviderModelDiscoveryTarget("ollama-cloud",url,"OLLAMA_API_KEY")).toThrow();
    }
    expect(()=>resolveProviderModelDiscoveryTarget("ollama-cloud",endpoint,"OPENAI_API_KEY")).toThrow();
  });

  it("loads every real model id and respects an empty or changed catalog", async () => {
    const fetchImpl=vi.fn<typeof fetch>().mockResolvedValue(Response.json(fixture()));
    const result=await discoverOllamaCloudModels("fixture-secret",fetchImpl);
    expect(result).toEqual({ok:true,models:OLLAMA_CLOUD_MODELS.map(m=>m.model)});
    expect(fetchImpl).toHaveBeenCalledWith(endpoint+"/models",expect.objectContaining({headers:{Authorization:"Bearer fixture-secret"},redirect:"error",credentials:"omit"}));
    const curated=modelsForProvider("ollama-cloud").map(m=>({id:m.model,label:m.label}));
    expect(modelsForPicker({providerId:"ollama-cloud",curated,discovered:[],discoveryCurrent:true})).toEqual([]);
    expect(modelsForPicker({providerId:"ollama-cloud",curated,discovered:["future-model:cloud","gpt-oss:20b"],discoveryCurrent:true}).map(m=>m.id)).toEqual(["future-model:cloud","gpt-oss:20b"]);
    expect(parseOllamaCloudModels({data:[{id:"gpt-oss:20b"},{id:"gpt-oss:20b"}]})).toEqual(["gpt-oss:20b"]);
  });

  it("keeps context, images and effort specific to each model", () => {
    expect(modelsForProvider("ollama-cloud").map((row) => row.model).sort()).toEqual(coreModels("ollama-cloud"));
    for (const [model, efforts] of [
      ["inkling-2-small", ["none", "low", "medium", "high", "max"]],
      ["kimi-k3.1-pro", ["none", "low", "medium", "high", "max"]],
      ["mimo-v2.6-flash", ["none", "high"]],
      ["mimo-v2.6-pro", ["none", "high"]],
    ] as const) {
      expect(catalogVision(model, "ollama-cloud")).toBe(true);
      expect(catalogContextWindow(model, "ollama-cloud")).toBe(1048576);
      expect(effortLevelsFor(model, "ollama-cloud").map(e => e.value)).toEqual(efforts);
    }
    expect(catalogVision("deepseek-v4.1-flash","ollama-cloud")).toBe(true);
    expect(catalogVision("deepseek-v4-pro:0813","ollama-cloud")).toBe(false);
    expect(catalogContextWindow("deepseek-v4.1-flash","ollama-cloud")).toBe(1048576);
    expect(catalogContextWindow("gpt-oss:20b","ollama-cloud")).toBe(131072);
    // Core 0.19.38 follows /api/show: none turns thinking off.
    expect(effortLevelsFor("deepseek-v4.1-flash","ollama-cloud").map(e=>e.value)).toEqual(["none","low","high","max"]);
    expect(effortLevelsFor("gpt-oss:20b","ollama-cloud").map(e=>e.value)).toEqual(["low","medium","high"]);
    expect(effortLevelsFor("mistral-large-3:675b","ollama-cloud")).toEqual([]);
    expect(effortLevelsFor("new-model","ollama-cloud")).toEqual([]);
  });

  it("offers Core 0.19.38's rows without the models Ollama retired", () => {
    const ids = modelsForProvider("ollama-cloud").map(row => row.model);
    for (const added of ["deepseek-v4.1-flash:1017", "beam", "minimax-m3.1-flash", "mistral-large-4", "muse-spark-open"]) {
      expect(ids).toContain(added);
    }
    // POST /api/show answers 410 for each: retired on September 25 (Core hides
    // these) and on November 9, 2026 (after Core took its list).
    for (const retired of ["deepseek-v4-flash:0731", "glm-5.1", "qwen3.5:397b", "minimax-m2.7", "mistral-large-3:675b", "nemotron-3-nano:30b"]) {
      expect(ids).not.toContain(retired);
      expect(isModelUnavailable(retired, "ollama-cloud")).toBe(true);
    }
    expect(ids[0]).toBe("deepseek-v4.1-flash");
  });

  it.each([401,403,429,500])("surfaces HTTP %i without reflecting secrets", async status => {
    const fetchImpl=vi.fn<typeof fetch>().mockResolvedValue(new Response("fixture-secret",{status}));
    const result=await discoverOllamaCloudModels("fixture-secret",fetchImpl);
    expect(result.ok).toBe(false);expect(result.models).toEqual([]);expect(JSON.stringify(result)).not.toContain("fixture-secret");
  });

  it("rejects missing credentials, malformed catalogs and oversized bodies", async () => {
    const absent=vi.fn<typeof fetch>();expect((await discoverOllamaCloudModels(null,absent)).ok).toBe(false);expect(absent).not.toHaveBeenCalled();
    for(const body of [{models:[]},{data:[{id:4}]},{data:[{id:"bad\nmodel"}]}]) {
      expect((await discoverOllamaCloudModels("private",vi.fn<typeof fetch>().mockResolvedValue(Response.json(body)))).ok).toBe(false);
    }
    const large=new Response("x".repeat(1048577));
    expect((await discoverOllamaCloudModels("private",vi.fn<typeof fetch>().mockResolvedValue(large))).ok).toBe(false);
    const fail=vi.fn<typeof fetch>().mockRejectedValue(new Error("private"));
    expect(JSON.stringify(await discoverOllamaCloudModels("private",fail))).not.toContain("private");
  });
});
