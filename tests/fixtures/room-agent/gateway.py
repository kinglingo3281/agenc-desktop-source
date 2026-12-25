"""Exercise the guest HTTP parser over loopback with a recording channel."""
from http.client import HTTPConnection
from http.server import HTTPServer
from pathlib import Path
from unittest.mock import Mock
import json
import runpy
import sys
import threading

codex = sys.argv[1:] == ["codex"]
driver = Path(__file__).resolve().parents[3] / "src/main/market/jobRoom/guest/agent" / ("codex.py" if codex else "run.py")
target = "/v1/responses" if codex else "/v1/messages"


def probe(server, path, extra=(), length=2, body=b"{}"):
    client = HTTPConnection(*server.server_address, timeout=5)
    before = server.channel.exchange.call_count
    try:
        client.putrequest("POST", path, skip_host=True)
        client.putheader("Host", "127.0.0.1:18321")
        client.putheader("Authorization", "Bearer room-placeholder")
        client.putheader("Content-Length", str(length))
        for name, value in extra:
            client.putheader(name, value)
        client.endheaders(body)
        status = client.getresponse().status
        return [status, server.channel.exchange.call_count - before]
    finally:
        client.close()


with HTTPServer(("127.0.0.1", 0), runpy.run_path(str(driver))["Gateway"]) as server:
    server.channel = Mock()
    server.longest = 512 * 1024
    server.channel.exchange.return_value = {"status": 200, "body": "{}", "type": "application/json"}
    thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.01})
    thread.start()
    try:
        results = [probe(server, target)]
        for header in [("Host", "other.invalid"), ("Authorization", "other"),
                       ("Content-Length", "2"), ("Transfer-Encoding", "chunked")]:
            results.append(probe(server, target, extra=[header]))
        # The size limit must produce a response before the client sends any body.
        results.append(probe(server, target, length=512 * 1024 + 1, body=None))
        for path in [target + "?beta=true", "/" + target, target + "/"]:
            results.append(probe(server, path))
    finally:
        server.shutdown()
        thread.join()
    print(json.dumps(results))
