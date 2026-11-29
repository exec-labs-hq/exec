import json
import os
import pathlib
import subprocess

ws = pathlib.Path("/workspace")
status = pathlib.Path("/proc/self/status").read_text()
cap_eff = [
    line.split(":", 1)[1].strip()
    for line in status.splitlines()
    if line.startswith("CapEff:")
][0]
assert cap_eff == "0000000000000000", f"expected zero CapEff, got {cap_eff}"
assert not pathlib.Path("/home/sandbox/.ssh").exists(), "host ssh must not exist"
assert os.environ.get("ANTHROPIC_API_KEY", "").startswith("sbx_tok_"), "expected proxy token"

src_file = ws / "src" / "sandbox.ts"
src_file.write_text(src_file.read_text() + "\nexport const VERIFIED_IN_PODMAN = true;\n")
(ws / "docs").mkdir(exist_ok=True)
(ws / "docs" / "architecture-audit.md").write_text("# Verified inside Rootless Podman\nCapEff=0\n")

proc = subprocess.Popen(
    ["/usr/local/bin/exec-mcp"],
    stdin=subprocess.PIPE,
    stdout=subprocess.PIPE,
    stderr=subprocess.PIPE,
    text=True,
    bufsize=1,
)
req_seq = 0


def rpc(method, params=None):
    global req_seq
    req_seq += 1
    msg = {"jsonrpc": "2.0", "id": req_seq, "method": method}
    if params is not None:
        msg["params"] = params
    proc.stdin.write(json.dumps(msg) + "\n")
    proc.stdin.flush()
    while True:
        line = proc.stdout.readline()
        if not line:
            raise RuntimeError("exec-mcp EOF: " + proc.stderr.read())
        resp = json.loads(line)
        if resp.get("id") == req_seq:
            return resp


def call_tool(name, arguments):
    resp = rpc("tools/call", {"name": name, "arguments": arguments})
    assert "error" not in resp, f"{name} rpc error: {resp}"
    res = resp["result"]
    assert not res.get("isError"), f"{name} tool error: {res}"
    txt = next((c["text"] for c in res.get("content", []) if c.get("type") == "text"), "{}")
    return json.loads(txt), res.get("content", [])


init = rpc(
    "initialize",
    {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {"name": "sandbox-agent", "version": "1.0.0"},
    },
)
assert "result" in init, f"init failed: {init}"
proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
proc.stdin.flush()

denied = rpc(
    "tools/call",
    {"name": "user_mcp__linear__delete_issue", "arguments": {"id": "ISS-1"}},
)
assert "error" in denied and denied["error"]["code"] == -32600, f"expected -32600, got {denied}"

mem_found, _ = call_tool(
    "memory_retrieve", {"query": "Podman drops ALL capabilities", "scope": "all"}
)
assert "Podman" in json.dumps(mem_found), f"expected seeded memory note, got {mem_found}"

prior_mem, _ = call_tool("memory_retrieve", {"query": "Verified Sandbox Canvas Architecture", "scope": "project"})
is_continuation = "Verified Sandbox Canvas Architecture" in json.dumps(prior_mem)
if not is_continuation:
    call_tool(
        "memory_remember",
        {
            "scope": "project",
            "title": "Verified Sandbox Canvas Architecture",
            "lines": [
                "Audited gateway.ts and sandbox.ts inside Rootless Podman with CapEff=0.",
                "Rendered Exec SSH architecture diagram via headless Studio Yjs + Skia.",
            ],
            "labels": ["ssh", "sandbox"],
            "decision": {"action": "new"},
        },
    )

opened, _ = call_tool(
    "canvas_open", {"create": {"title": "Exec SSH Remote Architecture", "draft": False}}
)
cid = opened["canvas"]
jsx = (
    '<Frame name="Architecture" w={1280} h={760} bg="#0B0F19" p={48} flex="col" gap={24}>'
    '<Text size={28} weight="bold" color="#F8FAFC">Exec Bring-Your-Own SSH Architecture</Text>'
    '<Text size={15} color="#94A3B8">Detached Ubuntu 24.04 Runner  |  Rootless Podman Sandbox  |  Headless Yjs + Skia + Memory</Text>'
    '<Frame name="Board" w="fill" h={520} bg="#111827" rounded={16} p={40} flex="col" gap={72} stroke="#1E293B" strokeWidth={1}>'
    '<Frame name="TopRow" w="fill" h={176} flex="row" gap={84}>'
    '<Frame name="MacClient" w={310} h={176} bg="#1E293B" rounded={12} p={20} flex="col" gap={10} stroke="#38BDF8" strokeWidth={2}>'
    '<Text size={18} weight="bold" color="#38BDF8">Mac Desktop Client</Text>'
    '<Text w="fill" size={13} color="#E2E8F0">Astryx Host Picker &amp; Stale-Cache Fence</Text>'
    '<Text w="fill" size={12} color="#94A3B8">Ed25519 Runner PoP + Known-Hosts Pin</Text>'
    '</Frame>'
    '<Frame name="LinuxDaemon" w={310} h={176} bg="#1E293B" rounded={12} p={20} flex="col" gap={10} stroke="#34D399" strokeWidth={2}>'
    '<Text size={18} weight="bold" color="#34D399">Ubuntu execd.service</Text>'
    '<Text w="fill" size={13} color="#E2E8F0">Autonomous Loop Scheduler (SSH Closed)</Text>'
    '<Text w="fill" size={12} color="#94A3B8">ScopedSandboxProxy + ScopedMcpBridge</Text>'
    '</Frame>'
    '<Frame name="PodmanBox" w={310} h={176} bg="#1E293B" rounded={12} p={20} flex="col" gap={10} stroke="#F59E0B" strokeWidth={2}>'
    '<Text size={18} weight="bold" color="#F59E0B">Rootless Podman Run</Text>'
    '<Text w="fill" size={13} color="#E2E8F0">exec-sandbox-ubuntu24:v1 (CapEff=0)</Text>'
    '<Text w="fill" size={12} color="#94A3B8">/workspace clone + /run/exec/mcp.sock</Text>'
    '</Frame>'
    '</Frame>'
    '<Frame name="RemoteTools" w="fill" h={150} bg="#0F172A" rounded={12} p={24} flex="col" gap={12} stroke="#A78BFA" strokeWidth={2}>'
    '<Text size={18} weight="bold" color="#A78BFA">Linux Headless MCP &amp; Persistent Memory</Text>'
    '<Text w="fill" size={13} color="#E2E8F0">Studio host.mjs (Yjs + CanvasKit Skia)  |  exec-memoryd  |  Artifacts  |  Browser CDP  |  Xvfb Opt-In</Text>'
    '</Frame>'
    '</Frame>'
    '</Frame>'
)
call_tool("canvas_render_jsx", {"canvas": cid, "jsx": jsx})
read_draw, _ = call_tool("canvas_call", {"canvas": cid, "name": "read_drawing", "args": {}})
call_tool(
    "canvas_apply",
    {
        "canvas": cid,
        "name": "edit_drawing",
        "args": {
            "base_revision": read_draw["revision"],
            "operations": [
                {"op": "create", "id": "c1", "kind": "arrow", "points": [{"x": 392, "y": 284}, {"x": 480, "y": 284}], "style": {"stroke": "#38BDF8", "stroke_width": 3, "arrow_cap": "ARROW_EQUILATERAL"}},
                {"op": "create", "id": "c2", "kind": "arrow", "points": [{"x": 798, "y": 284}, {"x": 886, "y": 284}], "style": {"stroke": "#34D399", "stroke_width": 3, "arrow_cap": "ARROW_EQUILATERAL"}},
                {"op": "create", "id": "c3", "kind": "arrow", "points": [{"x": 1038, "y": 376}, {"x": 860, "y": 440}], "style": {"stroke": "#A78BFA", "stroke_width": 3, "arrow_cap": "ARROW_EQUILATERAL"}},
            ],
        },
    },
)
_, shot_content = call_tool("canvas_screenshot", {"canvas": cid, "max_side": 1400})
assert any(c.get("type") == "image" and len(c.get("data", "")) > 4000 for c in shot_content)

art, _ = call_tool("artifact_open", {"create": {"title": "SSH Sandbox Architecture Audit"}})
call_tool(
    "artifact_write",
    {
        "artifact": art["artifactId"],
        "files": {"index.html": "<!doctype html><html><body><h1>Verified Sandbox Run</h1></body></html>"},
    },
)
rep, _ = call_tool(
    "loop_report",
    {
        "status": "achieved",
        "summary": f"Verified CapEff=0, memory, artifact {art['artifactId']}, and Skia canvas {cid}.",
        "report": "All remote MCP tools succeeded inside Rootless Podman while SSH was closed.",
    },
)
assert rep.get("accepted") is True, f"loop_report not accepted: {rep}"
proc.terminate()
