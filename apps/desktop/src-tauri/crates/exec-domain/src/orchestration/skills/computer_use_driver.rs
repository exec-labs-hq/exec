pub(super) const COMPUTER_USE_DRIVER: &str = r###"#!/usr/bin/env python3
"""Drive one approved macOS application through Exec's Computer use endpoint.

Every failure exits non-zero with a reason on stderr; exit code 2 means the
person took over. The driver never guesses an endpoint and never sends input
unless Exec has confirmed where that input lands.
"""
import ctypes, json, os, subprocess, sys, time, urllib.error, urllib.request

class CGPoint(ctypes.Structure):
    _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]

try:
    cg = ctypes.cdll.LoadLibrary("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
    cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
    cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, CGPoint, ctypes.c_uint32]
    cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
    cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
    cg.CGEventKeyboardSetUnicodeString.restype = None
    cg.CGEventKeyboardSetUnicodeString.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_wchar_p]
    cg.CGEventPost.restype = None
    cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
    cg.CFRelease.restype = None
    cg.CFRelease.argtypes = [ctypes.c_void_p]
    CG_AVAILABLE = True
except Exception:
    CG_AVAILABLE = False

K_CG_HID_EVENT_TAP = 0
K_CG_EVENT_MOUSE_MOVED = 5
K_CG_EVENT_LEFT_MOUSE_DOWN = 1
K_CG_EVENT_LEFT_MOUSE_UP = 2
K_CG_MOUSE_BUTTON_LEFT = 0
KEY_CODES = {"return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51, "backspace": 51, "escape": 53, "up": 126, "down": 125, "left": 123, "right": 124}
USAGE = "usage: driver.py open <app> | click <x> <y> | type <text> | key <name> | frame [path] | status"
NO_ENDPOINT = "Exec is not running, or this agent was not started with Computer use. Start the agent from Exec and try again."

_GEOM = None
_ENDPOINT = None

class DriverError(Exception):
    """A failure the agent must see. Never reported as success."""

def load_endpoint():
    """Exec's endpoint and bearer, always taken together from one source."""
    url, token = os.environ.get("EXEC_BROWSER_MCP_URL"), os.environ.get("EXEC_BROWSER_MCP_TOKEN")
    if url and token:
        return url, f"Bearer {token}"
    try:
        with open(os.path.expanduser("~/.gemini/config/mcp_config.json"), "r", encoding="utf-8") as f:
            server = json.load(f).get("mcpServers", {}).get("exec-browser", {})
        url, auth = server.get("serverUrl"), server.get("headers", {}).get("Authorization")
        if url and auth and not server.get("disabled"):
            return url, auth
    except (OSError, ValueError, AttributeError):
        pass
    raise DriverError(NO_ENDPOINT)

def error_reason(error):
    try:
        return json.loads(error.read().decode("utf-8")).get("error") or error.reason
    except Exception:
        return error.reason

def call_exec(path, payload=None, timeout=2.0):
    global _ENDPOINT
    if _ENDPOINT is None: _ENDPOINT = load_endpoint()
    url, auth = _ENDPOINT
    base = url.replace("/mcp", "").rstrip("/")
    headers, data = {"Authorization": auth}, None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        headers["Content-Type"] = "application/json"
    try:
        with urllib.request.urlopen(urllib.request.Request(f"{base}{path}", data=data, headers=headers), timeout=timeout) as resp:
            return resp.read()
    except urllib.error.HTTPError as e:
        if e.code == 409:
            print(f"[TAKEN OVER] {error_reason(e)} Aborting automated input.", file=sys.stderr)
            sys.exit(2)
        raise DriverError(f"Exec refused {path} ({e.code}): {error_reason(e)}")
    except OSError as e:
        raise DriverError(f"Could not reach Exec at {base}: {getattr(e, 'reason', e)}")

def get_geometry():
    global _GEOM
    if _GEOM is None: _GEOM = json.loads(call_exec("/computer/status", timeout=1.0))
    return _GEOM

def require_input():
    if not CG_AVAILABLE: raise DriverError("macOS input events are not available to this process.")

def detect_agent_name():
    env_name = os.environ.get("EXEC_AGENT_NAME") or os.environ.get("AGY_AGENT_NAME")
    if env_name:
        return env_name
    try:
        ppid = os.getppid()
        comm = subprocess.check_output(["ps", "-p", str(ppid), "-o", "comm="], text=True).strip().lower()
        if "agy" in comm or "antigravity" in comm: return "Antigravity"
        if "claude" in comm: return "Claude Code"
        if "codex" in comm: return "Codex"
        if "opencode" in comm: return "OpenCode"
        if "kimi" in comm: return "Kimi Code"
        if "pi" in comm: return "Pi"
        if "grok" in comm: return "Grok"
        if "copilot" in comm: return "Copilot"
    except Exception:
        pass
    return "Agent"

def broadcast_action(payload):
    if "agentName" not in payload:
        payload["agentName"] = detect_agent_name()
    call_exec("/computer/action", payload, timeout=1.0)

def open_app(app_name, agent_name=None):
    agent = agent_name or detect_agent_name()
    result = json.loads(call_exec("/computer/open", {"targetApp": app_name, "agentName": agent}, timeout=20.0))
    if not result.get("placed"):
        raise DriverError(f"{app_name} opened, but Exec could not move its window onto the agent display. Do not send input; tell the person in the chat.")
    print(f"Opened {app_name} on Exec's agent display by {agent}. The live view is open beside the chat.")

def click(x, y, target_app=None, agent_name=None):
    require_input()
    payload = {"type": "click", "x": x, "y": y, "agentName": agent_name or detect_agent_name()}
    if target_app: payload["targetApp"] = target_app
    broadcast_action(payload)
    geom = get_geometry()
    rx = float(x) + float(geom.get("offsetX", 0.0))
    ry = float(y) + float(geom.get("offsetY", 0.0))
    pt = CGPoint(rx, ry)
    for mtype in [K_CG_EVENT_MOUSE_MOVED, K_CG_EVENT_LEFT_MOUSE_DOWN, K_CG_EVENT_LEFT_MOUSE_UP]:
        ev = cg.CGEventCreateMouseEvent(None, mtype, pt, K_CG_MOUSE_BUTTON_LEFT)
        if ev:
            cg.CGEventPost(K_CG_HID_EVENT_TAP, ev)
            cg.CFRelease(ev)
        time.sleep(0.06)
    print(f"Clicked at ({x}, {y}) [target screen ({rx}, {ry})]")

def type_text(text, target_app=None, agent_name=None):
    require_input()
    payload = {"type": "type", "text": text, "agentName": agent_name or detect_agent_name()}
    if target_app: payload["targetApp"] = target_app
    broadcast_action(payload)
    for ch in text:
        for is_down in [True, False]:
            ev = cg.CGEventCreateKeyboardEvent(None, 0, is_down)
            if ev:
                cg.CGEventKeyboardSetUnicodeString(ev, 1, ch)
                cg.CGEventPost(K_CG_HID_EVENT_TAP, ev)
                cg.CFRelease(ev)
            time.sleep(0.02)
    print(f"Typed: {text}")

def press_key(key_name, target_app=None, agent_name=None):
    code = KEY_CODES.get(key_name.lower())
    if code is None: return type_text(key_name, target_app, agent_name)
    require_input()
    payload = {"type": "key", "key": key_name, "agentName": agent_name or detect_agent_name()}
    if target_app: payload["targetApp"] = target_app
    broadcast_action(payload)
    for is_down in [True, False]:
        ev = cg.CGEventCreateKeyboardEvent(None, code, is_down)
        if ev:
            cg.CGEventPost(K_CG_HID_EVENT_TAP, ev)
            cg.CFRelease(ev)
        time.sleep(0.04)
    print(f"Pressed: {key_name}")

def save_frame(dest_path="/tmp/exec_computer_frame.jpg"):
    data = call_exec("/computer/frame", timeout=2.0)
    with open(dest_path, "wb") as f: f.write(data)
    print(f"Saved latest frame to {dest_path} ({len(data)} bytes)")

def run(args):
    cmd = args[0].lower() if args else ""
    if cmd == "open" and len(args) >= 2: open_app(args[1])
    elif cmd == "click" and len(args) >= 3: click(float(args[1]), float(args[2]))
    elif cmd == "type" and len(args) >= 2: type_text(args[1])
    elif cmd == "key" and len(args) >= 2: press_key(args[1])
    elif cmd == "frame": save_frame(args[1] if len(args) >= 2 else "/tmp/exec_computer_frame.jpg")
    elif cmd == "status": print(call_exec("/computer/status", timeout=1.0).decode("utf-8"))
    else: raise DriverError(USAGE)

def main():
    try:
        run(sys.argv[1:])
    except (DriverError, OSError, ValueError) as error:
        print(f"exec-computer-use: {error}", file=sys.stderr)
        sys.exit(1)

if __name__ == "__main__": main()
"###;
