"""Report ordinary work with a sparse output larger than the escrow budget."""
import json
from pathlib import Path
import subprocess

workspace = Path("/workspace")
(workspace / "export-recovery-note.txt").write_text(
    "Completed work remains in the sandbox.\n", encoding="utf-8"
)
studio = workspace / ".exec" / "studio"
studio.mkdir(parents=True, exist_ok=True)
with (studio / "recovery-fixture.bin").open("wb") as output:
    output.truncate(512 * 1024 * 1024 + 1)

with subprocess.Popen(
    ["/usr/local/bin/exec-mcp"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    text=True,
) as tools:
    def send(message):
        tools.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        tools.stdin.flush()

    def rpc(request_id, method, params):
        send({"id": request_id, "method": method, "params": params})
        for line in tools.stdout:
            response = json.loads(line)
            if response.get("id") == request_id:
                assert "error" not in response, response
                return response["result"]
        raise RuntimeError("Exec MCP closed before the response")

    try:
        rpc(1, "initialize", {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "sandbox-export-recovery-fixture", "version": "1"},
        })
        send({"method": "notifications/initialized"})
        result = rpc(2, "tools/call", {
            "name": "loop_report",
            "arguments": {
                "status": "achieved",
                "summary": "Saved the completed work and a sparse preview fixture.",
                "report": "The sandbox can settle after creating both output files.",
            },
        })
        assert not result.get("isError"), result
        data = next(item["text"] for item in result["content"] if item["type"] == "text")
        assert json.loads(data)["accepted"], data
    finally:
        tools.terminate()
