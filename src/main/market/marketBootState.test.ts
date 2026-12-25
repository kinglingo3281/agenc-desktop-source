import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

// Building the earning state must never read or renew a host login (a Keychain dialog, a Google call, a renewal): the
// state function is synchronous and has no access to any login. Guarded at its source, since it lives in the boot closure.
it("paidAgentState never touches a host login", () => {
  const source = readFileSync(join(__dirname, "marketBoot.ts"), "utf8");
  const start = source.indexOf("    paidAgentState: () => {");
  const end = source.indexOf("    setPaidAgent: ", start);
  expect(start).toBeGreaterThan(0);
  const body = source.slice(start, end);
  for (const forbidden of ["logins.", ".current(", ".renew(", "renewHost", "hostSession", "refreshAgy", "agyProject", "fetch("])
    expect(body, forbidden).not.toContain(forbidden);
  // The background read is gone from the whole file.
  expect(source).not.toContain("refreshAgy");
});
