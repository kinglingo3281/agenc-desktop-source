#!/usr/bin/env python3
"""In place of the pinned Claude Code: says how it was started, and sends one request that is as long as the job asks for."""
import json
import os
import sys
import urllib.error
import urllib.request

args = sys.argv[1:]
prompt = json.loads(sys.stdin.readline())["message"]["content"]
model = args[args.index("--model") + 1]
said = {"model": model, "effort": args[args.index("--effort") + 1] if "--effort" in args else None,
        "settings": json.loads(args[args.index("--settings") + 1]), "timeout": os.environ["API_TIMEOUT_MS"], "prompt": len(prompt)}


def ask(size, text="ä"):
    # The letter is two bytes long, and would be six if somebody wrote the request anew.
    body = {"model": model.removesuffix("[1m]"), "max_tokens": 32000, "stream": True, "messages": [
        {"role": "user", "content": [{"type": "text", "text": prompt}]},
        {"role": "system", "content": "Today's date is 2026-12-23."}]}
    body["messages"][0]["content"][0]["text"] += text * ((size - len(json.dumps(body, ensure_ascii=False).encode())) // len(text.encode()))
    request = urllib.request.Request(os.environ["ANTHROPIC_BASE_URL"] + "/v1/messages?beta=true", json.dumps(body, ensure_ascii=False).encode(),
                                     {"content-type": "application/json", "authorization": "Bearer " + os.environ["ANTHROPIC_AUTH_TOKEN"]})
    try:
        with urllib.request.urlopen(request, timeout=60) as reply:
            events = [json.loads(line[6:]) for line in reply.read().decode().split("\n") if line.startswith("data: ")]
            return "".join(e["delta"]["text"] for e in events if e["type"] == "content_block_delta")
    except urllib.error.HTTPError as error:
        return json.load(error)["error"]["message"]


said["over"] = ask(6 * 1024 * 1024 + 4096)
said["answer"] = ask(3 * 1024 * 1024)
print(json.dumps({"type": "result", "subtype": "success", "is_error": False, "result": json.dumps(said)}), flush=True)
