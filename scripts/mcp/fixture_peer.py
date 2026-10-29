"""Owned stdio protocol fixture. Never used as evidence of real native tool behavior."""
import json
import sys

mode = sys.argv[1] if len(sys.argv) > 1 else "normal"
TOOLS = [
    {"name": "browser_open", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": False}},
    {"name": "browser_read", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": True}},
    {"name": "memory_retrieve", "inputSchema": {"type": "object"}, "annotations": {"readOnlyHint": True}},
]
sys.stderr.write("fixture-sensitive-value\n")
sys.stderr.flush()
ping_answered = False
for line in sys.stdin:
    message = json.loads(line)
    if message.get("id") == "server-ping" and message.get("result") == {}:
        ping_answered = True
        continue
    if message["method"] == "notifications/cancelled":
        print(json.dumps({"jsonrpc": "2.0", "method": "notifications/probe_cancelled"}), flush=True)
    if "id" not in message:
        continue
    if mode == "malformed":
        print("not-json", flush=True)
        continue
    if mode == "oversized":
        print("x" * (1024 * 1024 + 1), flush=True)
        continue
    if message["method"] == "slow":
        continue
    reply = {"jsonrpc": "2.0", "id": message["id"]}
    if mode == "bad-id":
        reply["id"] = []
    method = message["method"]
    args = message.get("params", {})
    if method == "initialize":
        if mode == "server-ping":
            print(json.dumps({"jsonrpc": "2.0", "id": "server-ping", "method": "ping"}), flush=True)
        reply["result"] = {"protocolVersion": args["protocolVersion"], "capabilities": {"tools": {}},
                           "serverInfo": {"name": "fixture", "version": "1"}}
    elif method == "tools/list":
        reply["result"] = {"tools": [] if mode == "empty" else TOOLS}
        if mode == "server-ping" and not ping_answered:
            reply["result"] = {}
        if mode == "paged":
            reply["result"] = {"tools": TOOLS[2:]} if args.get("cursor") else {"tools": TOOLS[:2], "nextCursor": "next"}
        if mode == "repeated-cursor":
            reply["result"] = {"tools": [], "nextCursor": "same"}
    elif method == "ping":
        reply["result"] = {}
    elif method == "tools/call":
        name = args["name"]
        if name not in {tool["name"] for tool in TOOLS}:
            reply["error"] = {"code": -32602, "message": "Unknown tool"}
        elif name == "browser_read" and args["arguments"].get("tab") != 1:
            reply["result"] = {"isError": True, "content": [], "structuredContent": {"code": "invalid_arguments"}}
        else:
            content = [{"type": "text", "text": "fixture result"}]
            if name == "browser_read":
                content.append({"type": "image", "mimeType": "image/png", "data": "iVBORw0KGgo="})
            reply["result"] = {"isError": False, "content": content, "structuredContent": {"tab": 1}}
    else:
        reply["error"] = {"code": -32601, "message": "Unknown method"}
    if mode == "bad-error-code" and method == "tools/call":
        reply.pop("result", None)
        reply["error"] = {"code": "fixture-sensitive-value", "message": "private"}
    if mode == "visible-rpc" and method == "tools/call":
        reply.pop("result", None)
        reply["error"] = {"code": -32602, "message": "Invalid arguments"}
    if mode == "empty-result" and method == "tools/call":
        reply["result"] = {}
    if mode == "empty" and method == "tools/call":
        # Mirrors the relay's offline answer: any call, even an unknown name, reports its reason.
        reply.pop("error", None)
        reply["result"] = {"content": [], "isError": True, "structuredContent": {
            "code": "not_allowed", "details": {"reason": "credential_store_denied"}}}
    if mode == "credential-failure" and method == "tools/call":
        reply["result"] = {"content": [], "isError": True, "structuredContent": {
            "code": "not_allowed", "details": {
                "reason": "credential_read_timeout", "private": "fixture-sensitive-value"}}}
    if mode == "bad-version" and method == "initialize":
        reply["result"]["protocolVersion"] = "fixture-sensitive-value"
    if mode == "missing-tools" and method == "initialize":
        reply["result"]["capabilities"] = {}
    if mode == "slow" and method == "initialize":
        continue
    print(json.dumps(reply), flush=True)
