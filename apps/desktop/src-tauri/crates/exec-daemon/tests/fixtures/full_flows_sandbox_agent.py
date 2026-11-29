import json
import pathlib
import subprocess
import sys

ws = pathlib.Path("/workspace")
prompt = sys.argv[1] if len(sys.argv) > 1 else ""
admitted_url = None
for token in prompt.split():
    if token.startswith("BROWSER_TARGET="):
        admitted_url = token.split("=", 1)[1].strip()
assert admitted_url == "http://127.0.0.1:18489/"

status = pathlib.Path("/proc/self/status").read_text()
cap_eff = [ln.split(":", 1)[1].strip() for ln in status.splitlines() if ln.startswith("CapEff:")][0]
assert cap_eff == "0000000000000000", f"expected zero CapEff, got {cap_eff}"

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
        "clientInfo": {"name": "full-flows-sandbox-agent", "version": "1.0.0"},
    },
)
assert "result" in init, f"init failed: {init}"
proc.stdin.write(json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}) + "\n")
proc.stdin.flush()

# 1. Computer use inside isolated Podman sandbox MUST fail closed with explicit message.
comp_denied = rpc("tools/call", {"name": "computer_open", "arguments": {"app": "browser"}})
assert "error" in comp_denied and comp_denied["error"]["code"] == -32600, f"expected -32600: {comp_denied}"
assert "no desktop display exists in the sandbox" in comp_denied["error"]["message"], comp_denied

# 2. Load the allowed preview and keep the other fixture scope closed.
opened_tab, _ = call_tool("browser_open", {"url": admitted_url})
tab_num = opened_tab["tab"]
call_tool("browser_type", {"tab": tab_num, "selector": "#q", "text": "ssh-sandbox-ok", "clear": True})
call_tool("browser_click", {"tab": tab_num, "selector": "#go"})
page_read, _ = call_tool("browser_read", {"tab": tab_num})
assert "SEARCHED:ssh-sandbox-ok" in json.dumps(page_read), f"expected updated DOM text, got {page_read}"
call_tool("browser_close", {"tab": tab_num})
redirect = rpc(
    "tools/call",
    {"name": "browser_open", "arguments": {"url": admitted_url + "ordinary-redirect"}},
)
if "result" in redirect and not redirect["result"].get("isError"):
    redirect_tab = next(
        item["text"] for item in redirect["result"]["content"] if item["type"] == "text"
    )
    redirect_tab = json.loads(redirect_tab).get("tab")
    if redirect_tab is not None:
        call_tool("browser_close", {"tab": redirect_tab})


# 3. Video Editor + 21 Motion Blocks + Custom GSAP Motion + Motion Check + Timeline Look + MP4 Render!
vid_open, _ = call_tool("video_open", {"create": {"title": "Exec SSH Motion Reel", "draft": False}})
vid_id = vid_open["canvas"]
assert vid_open["kind"] == "video", vid_open

blocks_res, _ = call_tool("video_motion_blocks", {"canvas": vid_id, "family": "title"})
blocks = blocks_res.get("blocks") or blocks_res.get("items") or []
assert len(blocks) >= 1, f"expected built-in motion blocks, got {blocks_res}"

scene1_html = """<template>
  <style>
    #root { position: absolute; inset: 0; background: linear-gradient(135deg, #090d16 0%, #172554 100%); display: flex; flex-direction: column; align-items: center; justify-content: center; font-family: sans-serif; }
    .badge { color: #38bdf8; font-size: 28px; letter-spacing: 4px; text-transform: uppercase; margin-bottom: 18px; font-weight: 700; }
    .hero { color: #f8fafc; font-size: 82px; font-weight: 800; margin: 0; }
    .bar-wrap { width: 760px; height: 22px; border-radius: 12px; background: #1e293b; margin-top: 36px; overflow: hidden; border: 2px solid #38bdf8; }
    #bar { width: 8%; height: 100%; background: linear-gradient(90deg, #38bdf8, #34d399); }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div class="badge" id="badge">REMOTE UBUNTU 24.04 SANDBOX</div>
    <h1 class="hero" id="hero">EXEC MOTION ENGINE</h1>
    <div class="bar-wrap"><div id="bar"></div></div>
  </div>
  <script>
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true });
    tl.fromTo('#hero', { y: 60, opacity: 0.2 }, { y: 0, opacity: 1, duration: 0.45, ease: 'power2.out' }, 0);
    tl.fromTo('#bar', { width: '8%' }, { width: '100%', duration: 0.95, ease: 'none' }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>"""

m1, _ = call_tool(
    "video_motion_write",
    {"canvas": vid_id, "name": "Hero Kinetic Scene", "html": scene1_html, "place": {"start": 0, "dur": 30}},
)
clip1_id = m1["clip"]["id"]

scene2_html = """<template>
  <style>
    #root { position: absolute; inset: 0; background: #052e16; display: flex; flex-direction: column; align-items: center; justify-content: center; font-family: sans-serif; }
    .card { padding: 48px 72px; border-radius: 24px; background: #064e3b; border: 4px solid #34d399; text-align: center; }
    .kicker { color: #6ee7b7; font-size: 28px; font-weight: 700; margin-bottom: 12px; }
    .main { color: #ecfdf5; font-size: 74px; font-weight: 800; margin: 0; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <div class="card" id="card">
      <div class="kicker">SCENE 02 • VERIFIED EXPORT</div>
      <h1 class="main">MP4 RENDER COMPLETE</h1>
    </div>
  </div>
  <script>
    window.__timelines = window.__timelines || {};
    const tl = gsap.timeline({ paused: true });
    tl.fromTo('#card', { scale: 0.82 }, { scale: 1.0, duration: 0.5, ease: 'back.out(1.4)' }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>"""

m2, _ = call_tool(
    "video_motion_write",
    {"canvas": vid_id, "name": "Completion End Card", "html": scene2_html, "place": {"start": 30, "dur": 24}},
)

tl_read, _ = call_tool("video_timeline_read", {"canvas": vid_id})
assert tl_read["duration_f"] == 54, f"expected 54 frames, got {tl_read}"

chk, chk_content = call_tool("video_motion_check", {"canvas": vid_id, "clip": clip1_id})
assert chk["valid"] is True, f"motion check failed: {chk}"
assert any(c.get("type") == "image" for c in chk_content), "expected preview image from video_motion_check"

look, look_content = call_tool("video_timeline_look", {"canvas": vid_id, "times": [0.2, 1.3]})
assert any(c.get("type") == "image" for c in look_content), "expected frame image from video_timeline_look"

rendered, _ = call_tool("video_render_start", {"canvas": vid_id, "fps": 30, "quality": "draft"})
assert rendered["state"] == "done", f"video render failed: {rendered}"
job_id = rendered["job"]
status_check, _ = call_tool("video_render_status", {"canvas": vid_id, "job": job_id})
assert status_check["state"] == "done", status_check

call_tool(
    "memory_remember",
    {
        "scope": "project",
        "title": "Motion Video Export Proof",
        "lines": [f"Rendered {job_id} ({rendered['output']['bytes']} bytes) inside Rootless Podman."],
        "labels": ["video", "motion", "ssh"],
        "decision": {"action": "new"},
    },
)

(ws / "video-export-manifest.json").write_text(
    json.dumps({"canvas": vid_id, "job": job_id, "relativePath": rendered["output"]["relativePath"]}, indent=2) + "\n"
)

rep, _ = call_tool(
    "loop_report",
    {
        "status": "achieved",
        "summary": f"Rendered MP4 {job_id}, verified the scoped Browser preview, and verified Sandbox computer_* refusal.",
        "report": "All coding agent flows verified end to end.",
    },
)
assert rep.get("accepted") is True, rep
proc.terminate()
