import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseChartSpec } from "../src/renderer/src/chartSpec.js";
import { parseRichChart } from "../src/renderer/src/richChart.js";
import { parseRichDiagram } from "../src/renderer/src/richDiagram.js";
import { DESKTOP_RICH_RENDERER_CLIENT } from "../src/shared/rendererContract.js";

describe("Desktop renderer capability ingress", () => {
  it("uses the exact versioned Core capability", () => {
    expect(DESKTOP_RICH_RENDERER_CLIENT).toBe("agenc-desktop-rich-v1");
  });

  it("advertises the fixed capability in both fresh sessions and canonical cold resumes", () => {
    const source = readFileSync(new URL("../src/main/daemon.ts", import.meta.url), "utf8");
    const environments = [...source.matchAll(/const envOverrides: Record<string, string> = \{([\s\S]*?)\n    \};/g)].map((match) => match[1]);
    expect(environments).toHaveLength(2);
    for (const environment of environments) {
      expect(environment).toContain("AGENC_AGENT_SDK_CLIENT_APP: DESKTOP_RICH_RENDERER_CLIENT");
      expect(environment).not.toContain("AGENC_AGENT_SDK_CLIENT_APP: process.env");
    }
    expect(source).toContain("resumeSessionId: resumeId");
    expect(source).toContain("deferInitialTurn: true");
    expect(source).not.toMatch(/instructions:\s*DESKTOP_RICH_RENDERER_CLIENT/);
  });
});

/**
 * What Core tells a Desktop chat about charts and diagrams: a short form with every request, the full formats once with
 * a message that asks for one. Core's own words, copied from the file `source` names; copy them again when they change.
 */
const CORE_TEXT = JSON.parse(readFileSync(new URL("./fixtures/core-rendering-text.json", import.meta.url), "utf8")) as { everyRequest: string; onRequest: string };
const draws = (source: string) => (JSON.parse(source).kind === "timeseries" ? parseChartSpec(source) : parseRichChart(source)).ok;

it("draws the forms that ride on every request", () => {
  const example = /Chart: (\{.*?\]\}), type bar, line or area/u.exec(CORE_TEXT.everyRequest)![1]!;
  expect(draws(example)).toBe(true);
  for (const type of ["bar", "line", "area"]) expect(draws(example.replace('"bar"', `"${type}"`)), type).toBe(true);
  const point = /series of (\{"x".*?\})/u.exec(CORE_TEXT.everyRequest)![1]!;
  for (const type of ["line", "area", "scatter"]) {
    expect(draws(`{"version":1,"kind":"xy","title":"Samples","series":[{"type":"${type}","name":"A","data":[${point}]}]}`), type).toBe(true);
  }
  const slices = /Kind pie: ("slices":\[.*?\])/u.exec(CORE_TEXT.everyRequest)![1]!;
  expect(draws(`{"version":1,"kind":"pie","title":"Share",${slices}}`)).toBe(true);
  expect(CORE_TEXT.everyRequest).toContain("flowchart or graph with A[Text], B(Text), C{Text}, --> and -->|label|");
  for (const head of ["flowchart TD", "graph LR"]) {
    expect(parseRichDiagram(`${head}\nA[Text] --> B(Text)\nB -->|label| C{Text}`).ok, head).toBe(true);
  }
});

it("tells a chat only the chart and diagram examples and number formats it can draw", () => {
  const examples = [...CORE_TEXT.onRequest.matchAll(/```chart\n(.*?)\n```/gs)].map((match) => match[1]!);
  expect(examples).toHaveLength(3);
  for (const example of examples) expect(draws(example), example).toBe(true);
  for (const phrase of ["source and as-of date", "{time,open,high,low,close}", "precision"]) expect(CORE_TEXT.onRequest).toContain(phrase);
  expect(CORE_TEXT.everyRequest).toContain("draw it with text characters");
  // "number|percent|currency|unit" read as a word to write, and a chart with "format":"currency" is refused.
  const formats = [...CORE_TEXT.onRequest.matchAll(/\{"style":[^}]*\}/g)].map((match) => JSON.parse(match[0]) as { readonly style: string });
  expect(formats.map((format) => format.style)).toEqual(["number", "percent", "currency", "unit"]);
  const bars = (extra: object) => draws(JSON.stringify({ version: 1, kind: "category", title: "Totals", categories: ["Jan"],
    series: [{ type: "bar", name: "Total", data: [120] }], ...extra }));
  for (const format of formats) {
    expect(bars({ format }), format.style).toBe(true);
    expect(bars({ format: format.style }), format.style).toBe(false);
  }
  for (const extra of [{ stacked: true }, { orientation: "horizontal" }, { xLabel: "Month", yLabel: "USD", subtitle: "Source: sales.csv, 2026-09-23" }]) {
    expect(bars(extra), JSON.stringify(extra)).toBe(true);
  }
  const diagram = /takes the same as JSON: (\{.*?\}\]\});/u.exec(CORE_TEXT.onRequest)![1]!;
  expect(parseRichDiagram(diagram, "diagram")).toMatchObject({ ok: true, diagram: { nodes: [{}, {}], edges: [{}] } });
});
