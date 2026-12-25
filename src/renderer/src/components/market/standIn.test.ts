import { createElement, useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { AGENC_LIMIT_LINE } from "../../../../shared/market.js";
import { ReviewLimit } from "./JobReview.js";
import { MarketPane } from "./MarketPane.js";
import { marketConnectionAwayLine } from "./MarketSettings.js";

const { panel } = vi.hoisted(() => ({ panel: vi.fn() }));
vi.mock("../../market.js", async load => ({ ...await load<typeof import("../../market.js")>(), useMarketPanel: panel }));
vi.mock("./MarketHome.js", () => ({ MarketHome: () => createElement("i", {}, `limited ${useContext(ReviewLimit)}`) }));
vi.mock("./MarketHire.js", () => ({ MarketHire: () => null, useServices: () => ({}) }));
vi.mock("./MarketJobs.js", () => ({ MarketJobs: () => null, isOpenJob: () => false }));
vi.mock("./WaitingForYou.js", () => ({ useWaitingRows: () => ({ rows: [], count: 0 }) }));

function show(overview: object, network = "mainnet", host: object = {}) {
  panel.mockReturnValue({
    host: { network, status: "ready", ...host },
    data: { overview: { network, offline: false, main: { address: "fixture" }, agents: [], ...overview }, buying: [], working: [] }, loadError: null,
  });
  return renderToStaticMarkup(createElement(MarketPane)).replaceAll("&#x27;", "'");
}

it.each([
  "AgenC's connection steps in because your own one does not answer.",
  "Solana's public connection steps in because AgenC's own one does not answer.",
])("says under the heading that another connection steps in, and nothing of it otherwise: %s", message => {
  const steppedIn = show({ standIn: { message } });
  expect(steppedIn).toContain(message);
  expect(steppedIn).not.toMatch(/>(?:Busy|Offline)</);
  expect(steppedIn).not.toContain("Hire agents, track jobs and manage spending.");
  expect(show({})).toContain("Hire agents, track jobs and manage spending.");
  expect(show({ standIn: { message } }, "sandbox")).not.toContain(message);
  // A read that failed all the same says so.
  const offline = show({ offline: true, standIn: { message } });
  expect(offline).toContain(">Offline<");
  expect(offline).not.toContain(message);
});

it("says who steps in when the day's calls on AgenC's connection are used up, and no longer how to wait for tomorrow", () => {
  const message = "Solana's public connection steps in because today's calls on AgenC's own one are used up.";
  const limited = show({}, "mainnet", { agencLimitReached: true });
  expect(limited).toContain(AGENC_LIMIT_LINE);
  // The costs of a decision are read by themselves again.
  expect(limited).toContain("limited true");
  const steppedIn = show({ standIn: { message } }, "mainnet", { agencLimitReached: true, refreshesSlower: true });
  expect(steppedIn).toContain(message);
  expect(steppedIn).not.toContain(AGENC_LIMIT_LINE);
  expect(steppedIn).toContain("limited false");
});

it("says in Settings who goes on while the connection in use does not answer", () => {
  const agenc = "If it does not answer, Market goes on through Solana's public connection until it does.";
  expect(marketConnectionAwayLine({ saved: null, environment: null })).toBe(agenc);
  expect(marketConnectionAwayLine({ saved: "mainnet.helius-rpc.com", environment: null })).toBe("If it does not answer, Market goes on through AgenC's connection until it does.");
  // An address from the environment, one that does not open, and a form that is being filled in say something else.
  for (const state of [null, { saved: null, environment: "rpc.example" }, { saved: "rpc.example", environment: "rpc.example" }, { saved: "rpc.example", environment: null, locked: { earlierKey: true } }])
    expect(marketConnectionAwayLine(state)).toBeNull();
  expect(marketConnectionAwayLine({ saved: null, environment: null }, true)).toBeNull();
});
