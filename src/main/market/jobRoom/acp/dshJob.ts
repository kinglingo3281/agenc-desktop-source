import { BRIDGE_SERVER_NAME } from "../../../../shared/outsideAgents.js";

/** What DeepSeek Harness in its room is set to (guest/dsh/room.yml): it keeps its own history within this context. */
export const dshJob = { model: "deepseek-flash", context: 131072, tool: `mcp__${BRIDGE_SERVER_NAME}__room_bash` } as const;

// A paid session has no seller or wallet bridge. Its only Market tool redeems
// a single command ticket with the guest supervisor.
export const dshMarketBridge = {
  name: BRIDGE_SERVER_NAME,
  command: "/usr/bin/python3",
  args: ["-I", "/agent/market.py"],
  env: [],
};
