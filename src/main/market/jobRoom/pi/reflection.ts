import { jobBearerFilter, type ReflectionLedger } from "../connected/bearer.js";

// A reply may finish a previous field in a different encoding.
// Keep decoded alternatives next to each field. The ledger stores only match lengths.
export function piReflectionFilter(key: string, ledger?: ReflectionLedger) {
  const check = jobBearerFilter(key, ledger);
  return (value: object) => {
    const fields: string[] = [];
    // Each word of an answer can be a field of its own, and each answer stands in its reply twice.
    const fieldLimit = 262_144;
    function decode(part: string) {
      // The shared filter reads a short word in each encoding by itself. Decoded here too, every word of a text would add a random byte.
      if (part.length < 6) return;
      if (/^(?:[\da-f]{2})+$/i.test(part)) fields.push(Buffer.from(part, "hex").toString("latin1"));
      if (/^[\w+/-]+={0,2}$/.test(part) && part.length % 4 !== 1)
        fields.push(Buffer.from(part, "base64url").toString("latin1"));
    }
    function visit(v: unknown) {
      if (fields.length > fieldLimit) return;
      if (typeof v === "number") fields.push(String(v));
      else if (typeof v === "string") {
        const raw = v.replace(/\s+/gu, "");
        fields.push(raw);
        const plain = raw.replace(/%([\da-f]{2})|\\(?:u00|x)([\da-f]{2})/gi, (_m, p, u) =>
          String.fromCharCode(Number.parseInt(p ?? u, 16)),
        );
        if (plain !== raw) fields.push(plain);
        decode(plain);
        // A labelled or quoted fragment can still complete a previous reply.
        for (const [part] of v.matchAll(/[\w+/-]+={0,2}/g)) {
          if (part !== plain) decode(part);
          if (fields.length > fieldLimit) return;
        }
      } else if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === "object") {
        for (const [name, child] of Object.entries(v)) {
          visit(name);
          visit(child);
        }
      }
    }
    visit(value);
    return fields.length > fieldLimit || check(fields);
  };
}
