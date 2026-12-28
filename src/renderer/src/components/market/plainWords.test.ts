import { describe, expect, it } from "vitest";

import { durationWords } from "./plainWords.js";

describe("durationWords", () => {
  it("rounds fractional seconds before choosing the unit", () => {
    expect(durationWords(0)).toBe("0 seconds");
    expect(durationWords(0.49)).toBe("0 seconds");
    expect(durationWords(0.5)).toBe("1 second");
    expect(durationWords(1.5)).toBe("2 seconds");
    expect(durationWords(3599.5)).toBe("1 hour");
  });

  it("uses singular and plural whole-hour wording", () => {
    expect(durationWords(3600)).toBe("1 hour");
    expect(durationWords(7200)).toBe("2 hours");
  });

  it("keeps the 24-hour convention for one day and uses days above it", () => {
    expect(durationWords(86400)).toBe("24 hours");
    expect(durationWords(172800)).toBe("2 days");
  });

  it("uses rounded seconds for an interval not divisible by a larger unit", () => {
    expect(durationWords(5401)).toBe("5401 seconds");
    expect(durationWords(5400.5)).toBe("5401 seconds");
  });
});
