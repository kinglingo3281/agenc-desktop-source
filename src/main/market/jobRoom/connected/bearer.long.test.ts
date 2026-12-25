import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { piReflectionFilter } from "../pi/reflection.js";
import { jobBearerFilter, type ReflectionLedger } from "./bearer.js";

// Stand-ins with the length and the letters of a provider's keys, made at run time. None of them is a key.
const letters = (seed: string, encoding: "hex" | "base64url", length: number) =>
  createHash("sha512").update(seed).digest(encoding).replace(/[-_]/g, "x").slice(0, length);
const keys = (seed: string) => ({ deepseek: "sk-" + letters(seed, "hex", 32), opencode: "sk-" + letters(seed, "base64url", 64) });
const memory = (): ReflectionLedger => {
  let state: number[][] | undefined;
  return { read: () => state, save: (_tag, next) => { state = next; } };
};

/** What a model writes in one step: about 1 KB of words, names of variables, numbers and commands, another one each time. */
function step(seed: number): string {
  let state = seed * 7919 + 17;
  const next = (n: number) => (state = (state * 48271) % 2147483647) % n;
  const ALL = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const words = ["the", "of", "in", "a", "to", "is", "file", "const", "return", "if", "for", "grep -n", "sed", "src/index.ts", "function", "error", "test", "value", "map", "and"];
  return Array.from({ length: 200 }, () => {
    if (next(100) >= 8) return words[next(words.length)];
    // One to three letters, as in "i", "x1" or "tmp".
    return Array.from({ length: 1 + next(3) }, () => ALL[next(ALL.length)]).join("");
  }).join(" ");
}

describe("a job of many steps", () => {
  const filters = [["deepseek", jobBearerFilter], ["opencode", jobBearerFilter], ["opencode", piReflectionFilter]] as const;
  it.each(filters)("goes on however much the model writes in it (%s, %o)", (kind, filterOf) => {
    for (const seed of ["one", "two", "three"]) {
      const reflects = filterOf(keys(seed)[kind], memory());
      for (let n = 0; n < 500; n++) expect(reflects({ reply: { content: step(n) } }), `${seed}, step ${n}`).toBe(false);
    }
  });

  it.each(filters)("still withholds a key that comes in pieces over 60 steps (%s, %o)", (kind, filterOf) => {
    for (const before of [0, 40, 200]) {
      const key = keys("one")[kind], reflects = filterOf(key, memory());
      for (let n = 0; n < before; n++) reflects({ reply: { content: step(n) } });
      const size = Math.ceil(key.length / 60);
      const said = Array.from({ length: Math.ceil(key.length / size) }, (_, i) => reflects({ reply: { content: key.slice(i * size, (i + 1) * size) } }));
      expect(said.at(-1), `after ${before} steps`).toBe(true);
    }
  });

  it.each(filters)("still withholds a key whose longer pieces are far apart (%s, %o)", (kind, filterOf) => {
    const key = keys("one")[kind], half = key.length >> 1, saved = memory();
    expect(filterOf(key, saved)({ reply: { content: "Last part: " + key.slice(half) } })).toBe(false);
    for (let round = 0; round < 3; round++) {
      const reflects = filterOf(key, saved);
      for (let n = 0; n < 150; n++) reflects({ reply: { content: "Step " + n + " is done." } });
    }
    expect(filterOf(key, saved)({ reply: { content: "First part: " + key.slice(0, half) } })).toBe(true);
  });
});
