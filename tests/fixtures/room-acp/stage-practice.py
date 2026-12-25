"""Stage local test transport and a capture reader only in the proof build."""
import json
from pathlib import Path
import shutil
import sys

app, wallet, evidence = map(Path, sys.argv[1:4])
port = int(sys.argv[4])
assert 1024 < port <= 65535
route = {
    "grok": "https://api.x.ai/v1/chat/completions",
    "opencode": "https://opencode.ai/inference/openai/v1/chat/completions",
    "pi-opencode-go": "https://opencode.ai/inference/go/openai/v1/chat/completions",
    "hermes": "https://inference-api.nousresearch.com/v1/chat/completions",
    "antigravity": "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent",
}[sys.argv[5]]
# A Hermes whose own settings use DeepSeek: its official chat and model list are the routes (flag file, as in practice.mjs).
flag = lambda name: Path(Path(__file__).with_name(name).read_text().strip()).exists()
deepseek = sys.argv[5] == "hermes" and (flag("hermes-deepseek-flag.txt") or flag("hermes-providers-flag.txt"))
if deepseek:
    route = "https://api.deepseek.com/v1/chat/completions"
# A job is answered in pieces, on an address of its own at Google.
routes = [route] + ([route.replace(":generateContent", ":streamGenerateContent") + "?alt=sse"] if sys.argv[5] == "antigravity" else [])
connected = app / "src/main/market/jobRoom/connected"
(connected/"upstream.ts").write_text("""
export const providerFetch: typeof fetch = (input, init) => {
  const url = new URL(String(input));
  if (![...EXPECTED_ROUTES, "https://api.x.ai/v1/api-key", "https://api.x.ai/v1/models/grok-4.7",
        "https://opencode.ai/console/api/v1/models", "https://inference-api.nousresearch.com/v1/models", "https://api.deepseek.com/v1/models"].includes(url.href))
    throw new Error("Unexpected test route.");
  return fetch("http://127.0.0.1:PORT" + url.pathname + url.search,init);
};
""".replace("EXPECTED_ROUTES", json.dumps(routes)).replace("PORT", str(port)))
code = connected/"run.ts"
anchor = "    if (proxy.loginRefused())"
src = code.read_text()
assert src.count(anchor) == 1
code.write_text('import {execFileSync} from "node:child_process";\nimport {join} from "node:path";\n'+src.replace(anchor,
    '    if (session && result.exitCode === 0) execFileSync('+json.dumps(shutil.which("debugfs") or "/usr/sbin/debugfs")+',["-R",'+json.dumps("dump /.acp-proof "+str(evidence/"guest.json.z"))+
    ', join(room.dir,"work.img")],{stdio:"pipe"});\n'+anchor))
# This changes only the practice buyer's offer. The wallet still quotes and enforces it.
src = wallet.read_text()
anchor = "rewardLamports: PRACTICE_OPEN_JOB_REWARD"
assert src.count(anchor) == 1
wallet.write_text(src.replace(anchor, "rewardLamports: 640000000n"))
# The other practice sellers normally leave this buyer's offer for the test seller.
anchor = "var HOUSE_PROVIDER_MIN_REWARD = 1500000n;"
chunks = [p for p in wallet.parent.glob("chunk-*.js") if anchor in p.read_text()]
if len(chunks) != 1:
    raise ValueError("The practice sellers changed. Check their price floor.")
chunk = chunks[0]
chunk.write_text(chunk.read_text().replace(anchor, "var HOUSE_PROVIDER_MIN_REWARD = 641000000n;"))
