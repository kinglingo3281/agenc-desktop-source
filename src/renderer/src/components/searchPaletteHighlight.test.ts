import { describe, expect, it } from "vitest";

import {
  activateSearchPaletteRow,
  initialSearchPaletteHighlight,
  moveSearchPaletteHighlight,
  reconcileSearchPaletteHighlight,
  searchPaletteHighlightAt,
  searchPaletteHighlightIndex,
  searchPaletteRowAt,
  searchPaletteRows,
} from "./searchPaletteHighlight.js";

const chat = (sessionId: string) => ({ sessionId, cwd: `/fixture/${sessionId}` });
const model = (id: string) => ({ id, label: `Model ${id}` });

describe("search palette highlight reconciliation", () => {
  it("preserves the highlighted chat identity when live results reorder", () => {
    const before = searchPaletteRows([chat("alpha"), chat("beta"), chat("gamma")], []);
    const state = searchPaletteHighlightAt("live", before, 2);

    const after = searchPaletteRows([chat("gamma"), chat("alpha")], []);

    const reconciled = reconcileSearchPaletteHighlight(state, after, "live");

    expect(reconciled).toMatchObject({ index: 0, key: "chat:gamma" });
    expect(searchPaletteRowAt(after, searchPaletteHighlightIndex(reconciled, after, "live")))
      .toMatchObject({ kind: "chat", id: "gamma" });
  });

  it("preserves the highlighted model identity when rows move across the chat boundary", () => {
    const before = searchPaletteRows([chat("alpha")], [model("sonnet"), model("opus")]);
    const state = searchPaletteHighlightAt("live", before, 2);

    const after = searchPaletteRows([chat("alpha"), chat("beta"), chat("gamma")], [model("opus"), model("sonnet")]);

    const reconciled = reconcileSearchPaletteHighlight(state, after, "live");

    expect(reconciled).toMatchObject({ index: 3, key: "model:opus" });
    expect(searchPaletteRowAt(after, searchPaletteHighlightIndex(reconciled, after, "live")))
      .toMatchObject({ kind: "model", id: "opus" });
  });

  it("clamps to a valid row when the highlighted identity is removed", () => {
    const before = searchPaletteRows([chat("alpha"), chat("beta"), chat("gamma")], []);
    const state = searchPaletteHighlightAt("live", before, 2);

    const after = searchPaletteRows([chat("alpha"), chat("beta")], []);

    const reconciled = reconcileSearchPaletteHighlight(state, after, "live");

    expect(reconciled).toMatchObject({ index: 1, key: "chat:beta" });
    expect(searchPaletteRowAt(after, searchPaletteHighlightIndex(reconciled, after, "live")))
      .toMatchObject({ kind: "chat", id: "beta" });
  });

  it("keeps ArrowDown out of negative indexes on an empty list and gives Enter no row", () => {
    const empty = searchPaletteRows([], []);
    const state = moveSearchPaletteHighlight(initialSearchPaletteHighlight, empty, "", 1);
    const highlight = searchPaletteHighlightIndex(state, empty, "");

    expect(state).toBe(initialSearchPaletteHighlight);
    expect(state.index).toBe(0);
    expect(highlight).toBe(0);
    const activatedRow = searchPaletteRowAt(empty, highlight);
    let activations = 0;
    expect(activatedRow).toBeNull();
    expect(activateSearchPaletteRow(
      activatedRow,
      () => { activations += 1; },
      () => { activations += 1; },
    )).toBe(false);
    expect(activations).toBe(0);
  });

  it("repairs a negative highlight instead of carrying it through empty ArrowDown", () => {
    const empty = searchPaletteRows([], []);
    const state = moveSearchPaletteHighlight({ query: "live", index: -1, key: null }, empty, "live", 1);

    expect(state).toMatchObject({ query: "live", index: 0, key: null });
    expect(searchPaletteHighlightIndex(state, empty, "live")).toBe(0);
  });

  it("restores a highlighted identity that returns after zero results", () => {
    const before = searchPaletteRows([chat("alpha"), chat("beta")], []);
    const selected = searchPaletteHighlightAt("live", before, 1);
    const empty = searchPaletteRows([], []);
    const emptyState = reconcileSearchPaletteHighlight(selected, empty, "live");
    const afterEmptyArrow = moveSearchPaletteHighlight(emptyState, empty, "live", 1);

    const fresh = searchPaletteRows([chat("gamma"), chat("beta")], []);
    const freshState = reconcileSearchPaletteHighlight(afterEmptyArrow, fresh, "live");

    expect(emptyState).toBe(selected);
    expect(afterEmptyArrow).toBe(selected);
    expect(freshState).toMatchObject({ index: 1, key: "chat:beta" });
    expect(searchPaletteRowAt(fresh, searchPaletteHighlightIndex(freshState, fresh, "live")))
      .toMatchObject({ kind: "chat", id: "beta" });
  });

  it("clamps fresh results after zero results when the old identity is absent", () => {
    const before = searchPaletteRows([chat("alpha"), chat("beta"), chat("gamma"), chat("delta")], []);
    const selected = searchPaletteHighlightAt("live", before, 3);
    const empty = searchPaletteRows([], []);
    const emptyState = reconcileSearchPaletteHighlight(selected, empty, "live");
    const afterEmptyArrow = moveSearchPaletteHighlight(emptyState, empty, "live", 1);

    const fresh = searchPaletteRows([chat("epsilon"), chat("zeta")], []);
    const freshState = reconcileSearchPaletteHighlight(afterEmptyArrow, fresh, "live");
    const highlight = searchPaletteHighlightIndex(freshState, fresh, "live");

    expect(freshState).toMatchObject({ index: 1, key: "chat:zeta" });
    expect(highlight).toBe(1);
    expect(searchPaletteRowAt(fresh, highlight)).toMatchObject({ kind: "chat", id: "zeta" });
  });

  it("moves keyboard activation across the chat and model boundary", () => {
    const rows = searchPaletteRows([chat("alpha"), chat("beta")], [model("sonnet"), model("opus")]);
    let state = searchPaletteHighlightAt("q", rows, 0);

    state = moveSearchPaletteHighlight(state, rows, "q", 1);
    expect(searchPaletteRowAt(rows, searchPaletteHighlightIndex(state, rows, "q")))
      .toMatchObject({ kind: "chat", id: "beta" });

    state = moveSearchPaletteHighlight(state, rows, "q", 1);
    const modelHighlight = searchPaletteHighlightIndex(state, rows, "q");
    expect(modelHighlight).toBe(2);
    const activatedRow = searchPaletteRowAt(rows, modelHighlight);
    expect(activatedRow).toMatchObject({ kind: "model", id: "sonnet", model: model("sonnet") });
    const pickedChats: string[] = [];
    const pickedModels: string[] = [];
    expect(activateSearchPaletteRow(
      activatedRow,
      (picked) => { pickedChats.push(picked.sessionId); },
      (picked) => { pickedModels.push(picked.id); },
    )).toBe(true);
    expect(pickedChats).toEqual([]);
    expect(pickedModels).toEqual(["sonnet"]);

    state = moveSearchPaletteHighlight(state, rows, "q", 1);
    state = moveSearchPaletteHighlight(state, rows, "q", 1);
    expect(searchPaletteRowAt(rows, searchPaletteHighlightIndex(state, rows, "q")))
      .toMatchObject({ kind: "model", id: "opus" });

    state = moveSearchPaletteHighlight(state, rows, "q", -1);
    expect(searchPaletteRowAt(rows, searchPaletteHighlightIndex(state, rows, "q")))
      .toMatchObject({ kind: "model", id: "sonnet" });
  });

  it("uses the first row again when the query changes", () => {
    const rows = searchPaletteRows([chat("alpha"), chat("beta")], []);
    const state = searchPaletteHighlightAt("old", rows, 1);

    expect(reconcileSearchPaletteHighlight(state, rows, "new"))
      .toMatchObject({ index: 0, key: "chat:alpha" });
  });
});
