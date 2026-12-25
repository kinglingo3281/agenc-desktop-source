import type { MarketEarningState } from "../../../../shared/market.js";
import type { WalletOverview } from "../../../../vendor/agenc-wallet/types.js";
import { openTakeJobsSettings } from "../../market.js";

/**
 * An agent with Earns on whose paid jobs cannot run (its wallet state "error",
 * such as a job room that is not ready) and the reason the app knows
 * (`MarketEarningState.jobFailure`): one line under the agents with the way
 * to Settings > Market, said once, not once a minute (rt4 tester C). The same
 * for a service the person put on offer that waits for paid jobs to run.
 */
export function sellerStuck(overview: Pick<WalletOverview, "agents">): boolean {
  return overview.agents.some(({ earn }) => earn.enabled &&
    (earn.state === "error" || earn.offers.some((offer) => offer.wanted && offer.status === "getting_ready")));
}

export function SellerRoomNote({ state }: { readonly state: MarketEarningState }) {
  if (state.jobFailure === undefined) return null;
  return (
    <div className="market-earning-off" role="note">
      <span className="market-muted">{state.jobFailure}</span>
      <button type="button" className="market-link" onClick={openTakeJobsSettings}>
        Open Settings
      </button>
    </div>
  );
}
