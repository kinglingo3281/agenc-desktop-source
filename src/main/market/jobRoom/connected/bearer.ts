import { createHash } from "node:crypto";

export interface ReflectionLedger {
  read(tag: string): number[][] | undefined;
  save(tag: string, state: number[][]): void;
}

function strings(value: unknown, out: string[]): void {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const item of value) strings(item, out);
  else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      strings(key, out);
      strings(item, out);
    }
  }
}

// Each field may encode a different slice of the same bytes. Decode it before
// carrying matches to the next field. The raw spelling still covers partial quanta.
function fieldBytes(field: string): Buffer[] {
  const forms = [Buffer.from(field)];
  if (/^[0-9a-f]+$/i.test(field) && field.length % 2 === 0)
    forms.push(Buffer.from(field, "hex"));
  if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(field) && field.replace(/=+$/, "").length % 4 !== 1)
    forms.push(Buffer.from(field, "base64url"));
  if (/%[0-9a-f]{2}/i.test(field)) {
    const bytes: number[] = [];
    for (const part of field.match(/%[0-9a-f]{2}|[^]/giu) ?? []) {
      if (part.length === 3 && part.startsWith("%")) bytes.push(parseInt(part.slice(1), 16));
      else for (const b of Buffer.from(part)) bytes.push(b);
    }
    forms.push(Buffer.from(bytes));
  }
  return forms;
}

const MIN_PIECE = 4;
const HASH_BASE = 257;
/** HASH_BASE to the power MIN_PIECE, modulo 2^32: the weight of the byte that leaves the window. */
const HASH_TOP = Array.from({ length: MIN_PIECE }).reduce<number>(h => Math.imul(h, HASH_BASE), 1);

/**
 * Whether an answer shows the credential, whole or as the last piece of it. Pieces of four bytes or more are matched across the
 * whole claim, and shorter ones across any `memory` answers in a row: 64, which was all that a claim could hold until its calls
 * were limited by money and time alone. For longer they say nothing: single letters and numbers come in every order when a job
 * runs for hours, and in the end they spell anything.
 */
export function jobBearerFilter(
  token: string,
  ledger?: ReflectionLedger,
  memory = 64,
): (message: object, providerFields?: object) => boolean {
  const tag = createHash("sha256").update(token).digest("hex");
  // Two memories, one begun so many answers after the other. The older one goes when it has seen twice as many.
  let older = pieces(token, ledger?.read(tag)), newer = pieces(token, older.long()), answers = 0;
  return (message, providerFields = message) => {
    if (answers > 0 && answers % memory === 0) [older, newer] = [newer, pieces(token, older.long())];
    answers++;
    if (older.shows(message, providerFields) || newer.shows(message, providerFields)) return true;
    ledger?.save(tag, older.state());
    return false;
  };
}

/** What was seen of the credential so far: from `previous` on, as `state` gives it. `long` is what stays of it for the whole claim. */
function pieces(token: string, previous: number[][] | undefined) {
  const bytes = Buffer.from(token);
  const spellings = new Set<string>();
  // The first and last base64 digit may include neighboring bytes.
  for (const padding of [0, 1, 2]) {
    const data = Buffer.concat([Buffer.alloc(padding), bytes]);
    const start = Math.ceil((padding * 8) / 6),
      end = Math.floor((data.length * 8) / 6);
    for (const encoding of ["base64", "base64url"] as const)
      spellings.add(data.toString(encoding).slice(start, end));
  }
  const patterns = [token, bytes.toString("hex"), ...spellings];
  if (
    previous &&
    (!Array.isArray(previous) || (previous.length < patterns.length || previous.length > patterns.length + 4))
  )
    throw new Error("Invalid claim reflection state.");
  const progress = patterns.map((pattern, i) => {
    const offsets = previous?.[i] ?? [];
    if (
      !Array.isArray(offsets) ||
      !offsets.every(
        (n) =>
          Number.isSafeInteger(n) &&
          n > 0 &&
          n < (i === 0 ? 3 : 1) * pattern.length,
      )
    )
      throw new Error("Invalid claim reflection state.");
    return new Set(offsets);
  });
  const positions = previous?.[patterns.length] ?? [...progress[0]!].filter(n => n % 3 === 0).map(n => n / 3);
  if (!Array.isArray(positions) || !positions.every(n => Number.isSafeInteger(n) && n > 0 && n < bytes.length))
    throw new Error("Invalid claim reflection state.");
  const decoded = new Set(positions);
  // A position counts matching bits. Keep a separate decoder for each alphabet.
  // At field boundaries a complete byte can also continue in another encoding.
  const bitStates = [4, 6].map((width, index) => {
    const saved = previous?.[patterns.length + 1 + index] ?? [];
    if (!Array.isArray(saved) || !saved.every(n => Number.isSafeInteger(n) && n > 0 && n < bytes.length * 8))
      throw new Error("Invalid claim reflection state.");
    return {width, positions:new Set(saved)};
  });
  // Pieces can arrive in any order. Remember which bytes of the credential any
  // run of MIN_PIECE or more matching bytes has shown, wherever it sat.
  const savedCover = previous?.[patterns.length + 3] ?? [];
  if (!Array.isArray(savedCover) || !savedCover.every(n => Number.isSafeInteger(n) && n >= 0 && n < bytes.length))
    throw new Error("Invalid claim reflection state.");
  const covered = new Set<number>(savedCover);
  const windows = new Map<number, number[]>();
  for (let start = 0; start + MIN_PIECE <= bytes.length; start++) {
    let hash = 0;
    for (let k = 0; k < MIN_PIECE; k++) hash = (Math.imul(hash, HASH_BASE) + bytes[start + k]!) | 0;
    windows.set(hash, [...(windows.get(hash) ?? []), start]);
  }
  const percent = Array.from(bytes, (b) => b.toString(16).padStart(2, "0"));

  const state = (): number[][] =>
    [...progress.map(offsets => [...offsets]), [...decoded], ...bitStates.map(s => [...s.positions]), [...covered]];
  const long = (): number[][] => state().map((row, i, all) => i === all.length - 1 ? row : []);
  const shows = (message: object, providerFields: object): boolean => {
    const fields: string[] = [];
    strings(message, fields);
    // Provider-controlled text that the reply does not show still counts: pieces of the credential
    // can be passed in fields the guest never sees and completed later.
    const hidden: string[] = [];
    strings(providerFields, hidden);
    const visible = new Set(fields);
    for (const field of new Set(hidden)) if (!visible.has(field)) fields.push(field);
    let work = 0;
    const scan = (forms: Iterable<Buffer>) => {
      const found = new Set<number>();
      for (const form of forms) {
        if (bytes.length >= MIN_PIECE) {
          // Each window of MIN_PIECE bytes that equals one of the credential's windows covers those bytes.
          // A rolling hash makes this cost the form's length, and it is not part of the work budget.
          let hash = 0;
          for (let i = 0; i < form.length; i++) {
            hash = (Math.imul(hash, HASH_BASE) + form[i]!) | 0;
            if (i >= MIN_PIECE) hash = (hash - Math.imul(form[i - MIN_PIECE]!, HASH_TOP)) | 0;
            if (i < MIN_PIECE - 1) continue;
            for (const start of windows.get(hash) ?? []) {
              let same = true;
              for (let k = 0; same && k < MIN_PIECE; k++) same = form[i - MIN_PIECE + 1 + k] === bytes[start + k];
              if (same) for (let k = 0; k < MIN_PIECE; k++) covered.add(start + k);
            }
          }
          if (covered.size === bytes.length) return true;
        }
        let active = new Set(decoded);
        let next = new Set<number>();
        for (const b of form) {
          active.add(0);
          for (const pos of active) {
            if (++work > 16_000_000) return true;
            if (b === bytes[pos]) {
              if (pos + 1 === bytes.length) return true;
              next.add(pos + 1);
            }
          }
          active.clear();
          [active, next] = [next, active];
        }
        for (const pos of active) found.add(pos);
      }
      for (const pos of found) decoded.add(pos);
      return false;
    };
    const scanRun = (run: string) => {
      for (const {width, positions} of bitStates) {
        const digits = run.replace(/=+$/, "");
        if (width === 4 ? !/^[0-9a-f]+$/i.test(run) : !/^[A-Za-z0-9+/_-]+={0,2}$/.test(run)) continue;
        let active = new Set([...positions, ...Array.from(decoded, pos => pos * 8), 0]);
        for (const ch of digits) {
          const value = width === 4 ? parseInt(ch,16) :
            "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".indexOf(ch === "-" ? "+" : ch === "_" ? "/" : ch);
          const next = new Set<number>();
          for (const pos of active) {
            if (++work > 16_000_000) return true;
            const size = Math.min(width, bytes.length * 8 - pos);
            const word = bytes[pos >>> 3]! * 256 + (bytes[(pos >>> 3) + 1] ?? 0);
            const expected = (word >>> (16 - (pos % 8) - size)) & ((1 << size) - 1);
            if ((value >>> (width - size)) !== expected) continue;
            if (pos + size === bytes.length * 8) return true;
            next.add(pos + size);
          }
          active = next;
          if (!active.size) break;
        }
        for (const pos of active) {
          if (!run.endsWith("=")) positions.add(pos);
          if (pos >= 8) decoded.add(Math.floor(pos / 8));
        }
      }
      return scan(fieldBytes(run));
    };
    const scanPercent = (field:string) => {
      const remembered = progress[0]!;
      let active = new Set([...remembered, ...Array.from(decoded, n => 3*n)]);
      for (const ch of field) {
        active.add(0);
        const next = new Set<number>();
        for (const pos of active) {
          if (++work > 16_000_000) return true;
          const byte = Math.floor(pos / 3), phase = pos % 3;
          if (phase === 0 && ch.charCodeAt(0) === bytes[byte]) next.add(pos + 3);
          if ((phase === 0 && ch === "%") || (phase > 0 && ch.toLowerCase() === percent[byte]![phase-1])) next.add(pos+1);
        }
        if (next.has(3*bytes.length)) return true;
        active = next;
      }
      for (const pos of active) {
        remembered.add(pos);
        if (pos % 3 === 0) decoded.add(pos/3);
      }
      return false;
    };
    for (const original of fields) {
      const compact = original.replace(/\s+/gu, "");
      if (!compact) continue;
      if (scanPercent(compact) || scanRun(compact)) return true;
      // A padding character ends one encoded run even if the next run has no separator.
      // Inspect both spellings so a line break can wrap a run or separate two of them.
      for (const source of original === compact ? [original] : [original,compact]) {
        for (const [run] of source.matchAll(/[A-Za-z0-9+/_-]+={0,2}/g)) {
          if (run !== compact && scanRun(run)) return true;
        }
      }
    }
    for (const [index, pattern] of patterns.entries()) {
      if (index === 0) continue;
      const remembered = progress[index]!;
      const limit = pattern.length;
      for (const value of fields) {
        if (!value) continue;
        const raw = value.replace(/\s+/gu, "");
        const field = index === 1 ? raw.toLowerCase() : raw;
        // The guest may choose which fields to join. Only a match reaching a
        // field boundary can continue in another field or another response.
        let active = new Set(remembered);
        let next = new Set<number>();
        for (const ch of field) {
          active.add(0);
          for (const pos of active) {
            if (++work > 16_000_000) return true;
            if (ch === pattern[pos]) next.add(pos + 1);
          }
          if (next.has(limit)) return true;
          active.clear();
          [active, next] = [next, active];
        }
        for (const pos of active) remembered.add(pos);
      }
    }
    return false;
  };
  return { shows, state, long };
}
