/**
 * Settings search (product decision, 2026-11-22): the field at the top of the Settings
 * nav finds a setting by its label, its description or a plain word for it.
 *
 * The rows are the index. Every file that draws settings rows names them with
 * settingRows(), next to the rows, and each row takes its label and its
 * description from that entry and carries it as `data-setting`. A row drawn
 * without one fails tests/settings-search-index.test.ts, so a row added later
 * is found by the search or the suite says it is missing. Text that is not a
 * setting of its own (a loading line, a notice) says so with
 * `data-setting-note`.
 */
import { createContext, useContext } from "react";

import type { SettingsSection } from "./components/SettingsView.js";

export interface SettingRow {
  /** `<section>.<name>`: the row renders it as `data-setting`. */
  readonly key: string;
  readonly section: SettingsSection;
  /** The row's label. A row whose label changes with its state shows its own, and this one is searched. */
  readonly name: string;
  /** The row's description, as it reads in its usual state. */
  readonly desc?: string;
  /** Plain words a person may type for it. */
  readonly also?: readonly string[];
  /**
   * A row shown only in some states (a project open, a setting on): the key of
   * the row to land on when it is not on screen.
   */
  readonly under?: string;
}

export interface SettingRowSpec<Name extends string = string> {
  readonly name: string;
  readonly desc?: string;
  readonly also?: readonly string[];
  /** The name of another row of the same section. */
  readonly under?: Name;
}

/** Names a section's rows. Call it at module level, next to the rows it describes. */
export function settingRows<Name extends string>(
  section: SettingsSection,
  rows: { readonly [Key in Name]: SettingRowSpec<NoInfer<Name>> },
): { readonly [Key in Name]: SettingRow } {
  const named = {} as Record<Name, SettingRow>;
  for (const name of Object.keys(rows) as Name[]) {
    const spec = rows[name];
    named[name] = {
      key: `${section}.${name}`,
      section,
      name: spec.name,
      ...(spec.desc === undefined ? {} : { desc: spec.desc }),
      ...(spec.also === undefined ? {} : { also: spec.also }),
      ...(spec.under === undefined ? {} : { under: `${section}.${spec.under}` }),
    };
  }
  return named;
}

/** The attribute that ties a drawn row to its entry. */
export function settingAttrs(row: SettingRow): { readonly "data-setting": string } {
  return { "data-setting": row.key };
}

/** Marks text that is not a setting of its own, such as a loading line. */
export const SETTING_NOTE = { "data-setting-note": "" } as const;

/** What the search goes through: the sections themselves, then every row. */
export interface SearchEntry {
  readonly key: string;
  readonly section: SettingsSection;
  readonly sectionLabel: string;
  readonly name: string;
  readonly desc?: string;
  readonly also?: readonly string[];
  readonly under?: string;
  /** A section of the nav rather than a row in it. */
  readonly isSection: boolean;
}

export interface SearchSection {
  readonly id: SettingsSection;
  readonly label: string;
  readonly also?: readonly string[];
}

/** One entry per section, then the rows in the order they are drawn. */
export function searchEntries(
  sections: readonly SearchSection[],
  rows: readonly SettingRow[],
): SearchEntry[] {
  const labels = new Map(sections.map((section) => [section.id, section.label]));
  const entries: SearchEntry[] = sections.map((section) => ({
    key: section.id,
    section: section.id,
    sectionLabel: section.label,
    name: section.label,
    ...(section.also === undefined ? {} : { also: section.also }),
    isSection: true,
  }));
  for (const row of rows) {
    const sectionLabel = labels.get(row.section);
    // A section the nav does not show (Whisper without its engine) is not offered either.
    if (sectionLabel === undefined) continue;
    entries.push({ ...row, sectionLabel, isSection: false });
  }
  return entries;
}

/** Lowercase words without accents or punctuation: "config.toml" is "config" and "toml". */
export function searchWords(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
}

function wordMatches(word: string, token: string): boolean {
  if (word.startsWith(token)) return true;
  // "keys" finds "key", "prefixes" finds "prefix".
  if (token.length > 3 && token.endsWith("s") && word.startsWith(token.slice(0, -1))) return true;
  return token.length > 4 && token.endsWith("es") && word.startsWith(token.slice(0, -2));
}

function bestIn(words: readonly string[], token: string, first: number, rest: number): number {
  let best = 0;
  words.forEach((word, index) => {
    if (wordMatches(word, token)) best = Math.max(best, index === 0 ? first : rest);
  });
  return best;
}

interface Prepared {
  readonly name: readonly string[];
  readonly also: readonly string[];
  readonly desc: readonly string[];
  readonly section: readonly string[];
}

const preparedEntries = new WeakMap<SearchEntry, Prepared>();

function prepare(entry: SearchEntry): Prepared {
  let prepared = preparedEntries.get(entry);
  if (prepared === undefined) {
    prepared = {
      name: searchWords(entry.name),
      also: searchWords((entry.also ?? []).join(" ")),
      desc: searchWords(entry.desc ?? ""),
      section: searchWords(entry.sectionLabel),
    };
    preparedEntries.set(entry, prepared);
  }
  return prepared;
}

/**
 * How well `entry` answers `query`, or 0 when it does not. Every word typed
 * must match the start of a word of the entry: in its label (worth most),
 * its plain words, its section's name or its description (worth least). A row
 * needs at least one of them in its own label, words or description, so a
 * section's name alone lists the section, not each of its rows. A section's
 * plain words count for less than a row's: "dark" is the theme before it is
 * Appearance. Several words that are one of a row's plain words as they stand
 * ("paid jobs") name that row, before a row that only has them in its label.
 */
export function scoreEntry(entry: SearchEntry, query: string): number {
  const tokens = searchWords(query);
  if (tokens.length === 0) return 0;
  const prepared = prepare(entry);
  let score = 0;
  let own = false;
  for (const token of tokens) {
    const name = bestIn(prepared.name, token, 10, 8);
    const also = entry.isSection ? bestIn(prepared.also, token, 4, 4) : bestIn(prepared.also, token, 6, 6);
    const desc = bestIn(prepared.desc, token, 2, 2);
    const section = entry.isSection ? 0 : bestIn(prepared.section, token, 3, 3);
    const best = Math.max(name, also, desc, section);
    if (best === 0) return 0;
    if (Math.max(name, also, desc) > 0) own = true;
    score += best;
  }
  if (!own) return 0;
  const typed = tokens.join(" ");
  const label = prepared.name.join(" ");
  if (label === typed) score += 20;
  else if (label.startsWith(typed)) score += 12;
  else if (tokens.length > 1 && !entry.isSection && entry.also?.some((words) => searchWords(words).join(" ") === typed)) score += 6;
  // A section comes before its own rows when both match as well.
  return entry.isSection ? score + 1 : score;
}

/** How many results the nav shows at once. */
export const SEARCH_LIMIT = 8;

/** The best matches, best first; ties keep the order of the nav and its rows. */
export function searchSettings(
  entries: readonly SearchEntry[],
  query: string,
  limit: number = SEARCH_LIMIT,
): SearchEntry[] {
  if (searchWords(query).length === 0) return [];
  return entries
    .map((entry, index) => ({ entry, index, score: scoreEntry(entry, query) }))
    .filter((match) => match.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, limit)
    .map((match) => match.entry);
}

/** The row a search picked, so a part that hides rows (a tab, a short list) can show it. */
export interface SettingReveal {
  readonly key: string;
  /** Changes with every pick, also of the same row. */
  readonly seq: number;
}

export const SettingRevealContext = createContext<SettingReveal | null>(null);

/** The row Settings is taking the person to, or null. */
export function useSettingReveal(): SettingReveal | null {
  return useContext(SettingRevealContext);
}
