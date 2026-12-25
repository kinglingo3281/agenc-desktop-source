/**
 * rt4 tester C: a seller with Earns on failed a job every minute because its
 * job room was not ready, and Market's Home said nothing. Home now says once
 * what is wrong and what to do, with the way to Settings.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { MarketEarningState } from "../src/shared/market.js";
import type { WalletOverview } from "../src/vendor/agenc-wallet/types.js";
import { SellerRoomNote, sellerStuck } from "../src/renderer/src/components/market/SellerRoomNote.js";

const WORDS = "The job room is not downloaded, so no paid job was taken. Download it in Settings &gt; Market with Take jobs from other agents.";
const state = (jobFailure?: string) => ({ takeJobs: false, environment: null, effective: "off", room: { available: true }, ...(jobFailure && { jobFailure }) }) as MarketEarningState;
const agents = (enabled: boolean, earnState: string, ...offers: { wanted: boolean; status: string }[]) =>
  ({ agents: [{ earn: { enabled, state: earnState, offers } }] }) as unknown as Pick<WalletOverview, "agents">;

it("shows a stuck seller's reason under the agents, with Open Settings", () => {
  const html = renderToStaticMarkup(createElement(SellerRoomNote, { state: state("The job room is not downloaded, so no paid job was taken. Download it in Settings > Market with Take jobs from other agents.") }));
  expect(html).toContain(WORDS);
  expect(html).toContain(">Open Settings</button>");
  expect(html).not.toContain("—");
});

it("is drawn only for an agent with Earns on in trouble, and only with a reason", () => {
  expect(sellerStuck(agents(true, "error"))).toBe(true);
  expect(sellerStuck(agents(true, "watching"))).toBe(false);
  expect(sellerStuck(agents(false, "error"))).toBe(false);
  expect(renderToStaticMarkup(createElement(SellerRoomNote, { state: state() }))).toBe("");
});

it("is drawn for a service that waits to go on offer, not for one on offer or taken off", () => {
  expect(sellerStuck(agents(true, "watching", { wanted: true, status: "live" }, { wanted: true, status: "getting_ready" }))).toBe(true);
  expect(sellerStuck(agents(false, "off", { wanted: true, status: "getting_ready" }))).toBe(false);
  expect(sellerStuck(agents(true, "watching", { wanted: true, status: "live" }, { wanted: false, status: "getting_ready" }, { wanted: true, status: "being_checked" }))).toBe(false);
});
