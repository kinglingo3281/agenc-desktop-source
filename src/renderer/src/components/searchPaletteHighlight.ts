export type SearchPaletteRow<Chat, Model> =
  | { readonly kind: "chat"; readonly id: string; readonly chat: Chat }
  | { readonly kind: "model"; readonly id: string; readonly model: Model };

export interface SearchPaletteHighlight {
  readonly query: string;
  readonly index: number;
  readonly key: string | null;
}

export const initialSearchPaletteHighlight: SearchPaletteHighlight = {
  query: "",
  index: 0,
  key: null,
};

export function searchPaletteRows<
  Chat extends { readonly sessionId: string },
  Model extends { readonly id: string },
>(
  chats: readonly Chat[],
  models: readonly Model[],
): SearchPaletteRow<Chat, Model>[] {
  return [
    ...chats.map((chat) => ({ kind: "chat" as const, id: chat.sessionId, chat })),
    ...models.map((model) => ({ kind: "model" as const, id: model.id, model })),
  ];
}

export function searchPaletteRowKey(row: { readonly kind: string; readonly id: string }): string {
  return `${row.kind}:${row.id}`;
}

export function searchPaletteHighlightIndex(
  state: SearchPaletteHighlight,
  rows: readonly SearchPaletteRow<unknown, unknown>[],
  query: string,
): number {
  if (rows.length === 0) return 0;
  if (state.query !== query) return 0;
  if (state.key !== null) {
    const found = rows.findIndex((row) => searchPaletteRowKey(row) === state.key);
    if (found >= 0) return found;
  }
  return Math.min(Math.max(state.index, 0), rows.length - 1);
}

export function searchPaletteHighlightAt(
  query: string,
  rows: readonly SearchPaletteRow<unknown, unknown>[],
  index: number,
): SearchPaletteHighlight {
  if (rows.length === 0) return { query, index: 0, key: null };
  const clamped = Math.min(Math.max(index, 0), rows.length - 1);
  return { query, index: clamped, key: searchPaletteRowKey(rows[clamped]!) };
}

function sameSearchPaletteHighlight(a: SearchPaletteHighlight, b: SearchPaletteHighlight): boolean {
  return a.query === b.query && a.index === b.index && a.key === b.key;
}

export function reconcileSearchPaletteHighlight(
  state: SearchPaletteHighlight,
  rows: readonly SearchPaletteRow<unknown, unknown>[],
  query: string,
): SearchPaletteHighlight {
  if (rows.length === 0) {
    if (state.query !== query) return { query, index: 0, key: null };
    return state.index >= 0 ? state : { ...state, index: 0 };
  }
  const index = searchPaletteHighlightIndex(state, rows, query);
  const next = searchPaletteHighlightAt(query, rows, index);
  return sameSearchPaletteHighlight(state, next) ? state : next;
}

export function moveSearchPaletteHighlight(
  state: SearchPaletteHighlight,
  rows: readonly SearchPaletteRow<unknown, unknown>[],
  query: string,
  delta: number,
): SearchPaletteHighlight {
  if (rows.length === 0) return reconcileSearchPaletteHighlight(state, rows, query);
  const index = searchPaletteHighlightIndex(state, rows, query);
  const next = searchPaletteHighlightAt(query, rows, index + delta);
  return sameSearchPaletteHighlight(state, next) ? state : next;
}

export function searchPaletteRowAt<Chat, Model>(
  rows: readonly SearchPaletteRow<Chat, Model>[],
  index: number,
): SearchPaletteRow<Chat, Model> | null {
  return index >= 0 ? rows[index] ?? null : null;
}

export function activateSearchPaletteRow<Chat, Model>(
  row: SearchPaletteRow<Chat, Model> | null,
  onChat: (chat: Chat) => void,
  onModel: (model: Model) => void,
): boolean {
  if (row === null) return false;
  if (row.kind === "chat") {
    onChat(row.chat);
    return true;
  }
  onModel(row.model);
  return true;
}
