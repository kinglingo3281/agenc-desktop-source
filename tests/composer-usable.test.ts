import { afterEach, describe, expect, it, vi } from "vitest";
import { composerUsable } from "../src/renderer/src/startTimes.js";

const overlaySelector = '.startup-loading[aria-busy="true"]';
const composerSelector = ".composer textarea";

type Rect = { left: number; top: number; width: number; height: number };

function createField(rect: Rect = { left: 10, top: 20, width: 30, height: 40 }) {
  return {
    disabled: false,
    readOnly: false,
    checkVisibility: vi.fn(() => true),
    getBoundingClientRect: vi.fn(() => rect),
  };
}

function stubDocument({ overlay = false, missingField = false, hit, rect }: {
  overlay?: boolean;
  missingField?: boolean;
  hit?: unknown;
  rect?: Rect;
} = {}) {
  const field = createField(rect);
  const hitElement = hit === undefined ? field : hit;
  const selectors: string[] = [];
  const points: Array<{ x: number; y: number }> = [];
  vi.stubGlobal("document", {
    querySelector: (selector: string) => {
      selectors.push(selector);
      if (selector === overlaySelector) return overlay ? {} : null;
      if (selector === composerSelector) return missingField ? null : field;
      return null;
    },
    elementFromPoint: (x: number, y: number) => {
      points.push({ x, y });
      return hitElement;
    },
  });
  return { field, points, selectors };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("composerUsable", () => {
  it("is unusable while the window is hidden", () => {
    const { field, points, selectors } = stubDocument();

    expect(composerUsable(false)).toBe(false);
    expect(selectors).toEqual([]);
    expect(field.checkVisibility).not.toHaveBeenCalled();
    expect(points).toEqual([]);
  });

  it("is unusable while a startup overlay is busy", () => {
    const { field, points, selectors } = stubDocument({ overlay: true });

    expect(composerUsable(true)).toBe(false);
    expect(selectors).toEqual([overlaySelector]);
    expect(field.checkVisibility).not.toHaveBeenCalled();
    expect(points).toEqual([]);
  });

  it("is unusable when the composer field is not mounted", () => {
    const { field, points, selectors } = stubDocument({ missingField: true });

    expect(composerUsable(true)).toBe(false);
    expect(selectors).toEqual([overlaySelector, composerSelector]);
    expect(field.checkVisibility).not.toHaveBeenCalled();
    expect(points).toEqual([]);
  });

  it.each(["disabled", "readOnly"] as const)("is unusable when the composer field is %s", property => {
    const { field, points, selectors } = stubDocument();
    field[property] = true;

    expect(composerUsable(true)).toBe(false);
    expect(selectors).toEqual([overlaySelector, composerSelector]);
    expect(field.checkVisibility).not.toHaveBeenCalled();
    expect(points).toEqual([]);
  });

  it("is unusable when the composer field is hidden", () => {
    const { field, points, selectors } = stubDocument();
    field.checkVisibility.mockReturnValue(false);

    expect(composerUsable(true)).toBe(false);
    expect(selectors).toEqual([overlaySelector, composerSelector]);
    expect(field.checkVisibility).toHaveBeenCalledWith({ opacityProperty: true, visibilityProperty: true });
    expect(points).toEqual([]);
  });

  it("is unusable when another element is at the composer midpoint", () => {
    const coveringElement = { name: "synthetic covering element" };
    const { points } = stubDocument({ hit: coveringElement });

    expect(composerUsable(true)).toBe(false);
    expect(points).toEqual([{ x: 25, y: 40 }]);
  });

  it.each([
    { rect: { left: 1, top: 2, width: 3, height: 5 }, point: { x: 2.5, y: 4.5 } },
    { rect: { left: -20, top: 7.5, width: 9, height: 5 }, point: { x: -15.5, y: 10 } },
    { rect: { left: 100, top: 200, width: 1, height: 1 }, point: { x: 100.5, y: 200.5 } },
  ])("hit-tests the exact composer midpoint", ({ rect, point }) => {
    const { points } = stubDocument({ rect });

    expect(composerUsable(true)).toBe(true);
    expect(points).toEqual([point]);
  });

  it("is usable when the composer field is unobstructed", () => {
    const { field, points, selectors } = stubDocument();

    expect(composerUsable(true)).toBe(true);
    expect(selectors).toEqual([overlaySelector, composerSelector]);
    expect(field.checkVisibility).toHaveBeenCalledWith({ opacityProperty: true, visibilityProperty: true });
    expect(points).toEqual([{ x: 25, y: 40 }]);
  });
});
