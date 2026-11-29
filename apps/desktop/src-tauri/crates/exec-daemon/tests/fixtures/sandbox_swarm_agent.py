"""An ordinary sandbox parent delegates a read-only check of its working tree."""
import json
import pathlib
import subprocess
import time

WORKER_PATH = "/root/snapshot_check"
WORKER_RESULT = "Read the parent snapshot from a read-only sandbox workspace."
PARENT_NOTE = "parent work appears in the child snapshot\n"


def require(condition, phase):
    if not condition:
        print(f"Fixture failed at {phase}.", flush=True)
        raise AssertionError(phase)


workspace = pathlib.Path("/workspace")
marker = workspace / "swarm-parent-observation.txt"
worker = marker.is_file()
mount = next(
    fields
    for line in pathlib.Path("/proc/self/mountinfo").read_text().splitlines()
    if (fields := line.split())[4] == "/workspace"
)
require(
    ("ro" if worker else "rw") in mount[5].split(","),
    "worker mount mode" if worker else "parent mount mode",
)

with subprocess.Popen(
    ["/usr/local/bin/exec-mcp"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    text=True,
) as tools:
    sequence = 0

    def send(message):
        tools.stdin.write(json.dumps({"jsonrpc": "2.0", **message}) + "\n")
        tools.stdin.flush()

    def rpc(method, params):
        global sequence
        sequence += 1
        send({"id": sequence, "method": method, "params": params})
        for line in tools.stdout:
            response = json.loads(line)
            if response.get("id") == sequence:
                assert "error" not in response, response
                return response["result"]
        raise RuntimeError("Exec MCP closed before the response")

    def call(name, arguments):
        print(f"Fixture calls {name}.", flush=True)
        result = rpc("tools/call", {"name": name, "arguments": arguments})
        if result.get("isError"):
            print("Fixture tool failure:", result.get("structuredContent", {}).get("code"), flush=True)
        assert not result.get("isError"), result
        data = next(item["text"] for item in result["content"] if item["type"] == "text")
        value = json.loads(data)
        if "code" in value:
            print("Fixture refusal:", value["code"], flush=True)
        assert "code" not in value, value
        return value

    def wait_for_worker_done():
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            status = call("orchestration_status", {"include": ["roster"]})
            state = next(
                (row["state"] for row in status["roster"] if row["path"] == WORKER_PATH),
                None,
            )
            if state == "done":
                print("Fixture verified the worker finished.", flush=True)
                return
            require(state not in {"failed", "stopped", "expired"}, "worker terminal success")
            time.sleep(0.5)
        require(False, "waiting for worker settlement")

    rpc("initialize", {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {"name": "sandbox-swarm-fixture", "version": "1"},
    })
    send({"method": "notifications/initialized"})

    if worker:
        require(marker.read_text() == PARENT_NOTE, "worker snapshot contents")
        call("orchestration_send", {
            "to": "parent",
            "kind": "result",
            "outcome": "ok",
            "text": WORKER_RESULT,
            "key": "sandbox-worker-observation",
        })
        print("Sandbox worker completed the snapshot check.", flush=True)
    else:
        marker.write_text(PARENT_NOTE)
        delegated = call("orchestration_delegate", {
            "items": [{
                "name": "snapshot_check",
                "role": "reviewer",
                "task": "Read the parent observation from the sandbox snapshot and report it.",
            }],
        })
        require(delegated["receipts"][0]["path"] == WORKER_PATH, "worker receipt")
        wake = call("orchestration_wait", {"timeoutMs": 30_000, "kinds": ["result"]})
        require(wake["reason"] == "message", "waiting for worker result")
        inbox = call("orchestration_status", {"include": ["inbox"]})["inbox"]
        require(
            any(
                entry["kind"] == "result"
                and entry["from"].get("path") == WORKER_PATH
                and entry["outcome"] == "ok"
                and entry["text"] == WORKER_RESULT
                for entry in inbox["entries"]
            ),
            "worker result identity and text",
        )
        print("Fixture verified the scoped worker result.", flush=True)
        wait_for_worker_done()
        response = call("loop_report", {
            "status": "achieved",
            "summary": "A scoped sandbox worker read the parent snapshot.",
            "report": "The delegated reviewer reported a read-only sandbox mount.",
        })
        require(response["accepted"], "Run report acceptance")
    tools.terminate()
