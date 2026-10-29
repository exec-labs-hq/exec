#!/usr/bin/env python3
"""Exercise Exec with simulated IDE stdio profiles; vendor applications need separate QA.

Discovery makes no tool calls. --call requires a disposable manifest:
{"disposable":true,"workspace":"/exact/checkout","steps":[
 {"id":"open","tool":"browser_open","arguments":{"url":"http://localhost:8000"}},
 {"tool":"browser_read","arguments":{"tab":{"$ref":"open.structuredContent.tab"}}}]}
Steps may expect success (default), denied, or unavailable. Never supply credentials.
"""
import argparse
import asyncio
import json
import math
import re
import sys
from pathlib import Path

from mcp_stdio import McpError, McpProcess, RpcError

PROFILES = {"Cursor": "2025-06-18", "VSCode": "2025-03-26",
            "ClaudeCode": "2025-06-18", "Zed": "2024-11-05", "Windsurf": "2025-03-26"}
NAME = re.compile(r"[a-zA-Z0-9_-]{1,128}\Z")
# Fixed relay categories; platform error text never reaches a report.
CREDENTIAL_REASONS = ("credential_missing", "credential_store_denied", "credential_store_unavailable",
                      "credential_read_timeout", "credential_invalid")


def manifest(args):
    if not args.manifest:
        if args.call:
            raise ValueError("--call requires a disposable manifest")
        return []
    content = Path(args.manifest).read_bytes()
    if len(content) > 1024 * 1024:
        raise ValueError("manifest exceeds 1 MiB")
    value = json.loads(content)
    if not isinstance(value, dict) or not args.call or value.get("disposable") is not True:
        raise ValueError("manifest requires --call and disposable=true")
    if value.get("workspace") != args.workspace:
        raise ValueError("manifest workspace must exactly match --workspace")
    steps = value.get("steps")
    if not isinstance(steps, list) or not 1 <= len(steps) <= 256:
        raise ValueError("manifest requires 1..256 ordered steps")
    identities = set()
    for index, step in enumerate(steps):
        if not isinstance(step, dict) or not isinstance(step.get("tool"), str) or not NAME.fullmatch(step["tool"]):
            raise ValueError("manifest step has an invalid tool name")
        if not isinstance(step.get("arguments", {}), dict):
            raise ValueError("manifest arguments must be objects")
        if step.get("expect", "success") not in ("success", "denied", "unavailable"):
            raise ValueError("invalid manifest expectation")
        identity = step.get("id", str(index))
        if not isinstance(identity, str) or identity in identities or not NAME.fullmatch(identity):
            raise ValueError("manifest step IDs must be unique names")
        identities.add(identity)
    return steps


def references(value, results):
    if isinstance(value, dict):
        if set(value) == {"$ref"}:
            path = value["$ref"]
            if not isinstance(path, str):
                raise ValueError("invalid result reference")
            keys = path.split(".")
            resolved = results[keys[0]]
            for key in keys[1:]:
                resolved = resolved[int(key)] if isinstance(resolved, list) else resolved[key]
            return resolved
        return {key: references(item, results) for key, item in value.items()}
    if isinstance(value, list):
        return [references(item, results) for item in value]
    return value


def classify(result, expected):
    content = result.get("content")
    if not isinstance(content, list) or not isinstance(result.get("isError", False), bool):
        return "failed"
    if any(not isinstance(part, dict) or not isinstance(part.get("type"), str) for part in content):
        return "failed"
    if "structuredContent" in result and not isinstance(result["structuredContent"], dict):
        return "failed"
    if not result.get("isError", False):
        return "functional_success" if expected == "success" else "failed"
    details = result.get("structuredContent")
    code = details.get("code") if isinstance(details, dict) else None
    if code == "not_allowed":
        return "expected_denial" if expected == "denied" else "failed"
    if code in ("exec_unavailable", "provider_unavailable", "busy", "timeout"):
        return "expected_unavailable" if expected == "unavailable" else "unavailable"
    return "failed"


async def catalog(process, deadline):
    tools, seen, cursor = [], set(), None
    for _ in range(16):
        page = await process.request("tools/list", {"cursor": cursor} if cursor else {}, deadline)
        rows = page.get("tools")
        if not isinstance(rows, list) or len(tools) + len(rows) > 512:
            raise McpError("invalid or excessive tool catalog")
        tools.extend(rows)
        cursor = page.get("nextCursor")
        if cursor is None:
            return tools
        if not isinstance(cursor, str) or not cursor or cursor in seen:
            raise McpError("invalid or repeated tool-list cursor")
        seen.add(cursor)
    raise McpError("tool catalog exceeded its page limit")


async def offline_reason(process, deadline):
    """Why a relay lists no tools. An unreachable or refused relay answers every tool call, even
    for an unknown name, with its reason, so this call can never run a tool."""
    try:
        result = await process.request("tools/call", {"name": "exec_reason_probe", "arguments": {}}, deadline)
    except McpError:
        return None
    details = result.get("structuredContent")
    context = details.get("details") if isinstance(details, dict) else None
    reason = context.get("reason") if isinstance(context, dict) else None
    return reason if reason in CREDENTIAL_REASONS else None


async def profile(args, command, client, steps):
    try:
        async with asyncio.timeout(getattr(args, "total_deadline", 120)):
            return await _profile(args, command, client, steps)
    except asyncio.TimeoutError:
        return {"client": client, "tools": {}, "steps": [], "ok": False,
                "problems": ["profile exceeded its total deadline"]}


async def _profile(args, command, client, steps):
    report = {"client": client, "tools": {}, "steps": [], "problems": []}
    process = McpProcess(command)
    results = {}
    try:
        await process.start()
        init = await process.request("initialize", {"protocolVersion": PROFILES[client],
            "capabilities": {}, "clientInfo": {"name": client, "version": "probe-1"}}, args.deadline)
        if init.get("protocolVersion") != PROFILES[client]:
            raise McpError("server did not negotiate the requested profile version")
        capabilities = init.get("capabilities")
        if not isinstance(capabilities, dict) or not isinstance(capabilities.get("tools"), dict):
            raise McpError("server did not advertise tools support")
        report["protocol"] = PROFILES[client]
        await process.notify("notifications/initialized")
        tools = await catalog(process, args.deadline)
        if not tools:
            reason = await offline_reason(process, args.deadline)
            report["problems"].append("empty tool catalog" + (f" ({reason})" if reason else ""))
        for tool in tools:
            if not isinstance(tool, dict) or not isinstance(tool.get("name"), str) or not NAME.fullmatch(tool["name"]):
                raise McpError("invalid tool descriptor")
            name = tool["name"]
            if name in report["tools"]:
                raise McpError("duplicate tool name")
            report["tools"][name] = "untested"
            annotations = tool.get("annotations") or {}
            if args.read_only and (not isinstance(annotations, dict) or not annotations.get("readOnlyHint", False)):
                report["problems"].append(f"read-only discovery includes {name}")
        for index, step in enumerate(steps):
            name, expected = step["tool"], step.get("expect", "success")
            row = {"tool": name, "status": "failed"}
            try:
                arguments = references(step.get("arguments", {}), results)
                result = await process.request("tools/call", {"name": name, "arguments": arguments}, args.deadline)
                row["status"] = classify(result, expected)
                details = result.get("structuredContent")
                code = details.get("code") if isinstance(details, dict) else None
                if code in {"not_allowed", "not_found", "exec_unavailable", "provider_unavailable",
                            "busy", "timeout", "invalid_arguments"}:
                    row["error_code"] = code
                context = details.get("details") if isinstance(details, dict) else None
                reason = context.get("reason") if isinstance(context, dict) else None
                if reason in CREDENTIAL_REASONS:
                    row["reason"] = reason
                results[step.get("id", str(index))] = result
                row["image"] = any(part.get("type") == "image" for part in result.get("content", []) if isinstance(part, dict))
                row["structured"] = "structuredContent" in result
                if name not in report["tools"] and expected != "denied":
                    row["status"] = "failed"
            except RpcError as error:
                row["rpc_code"] = error.code
                row["status"] = "expected_denial" if (
                    expected == "denied" and name not in report["tools"]
                    and error.code in (-32601, -32602)) else "failed"
            except (KeyError, IndexError, TypeError, ValueError):
                row["problem"] = "invalid or unavailable prior result reference"
            report["steps"].append(row)
            if name in report["tools"] and row["status"] == "functional_success":
                report["tools"][name] = "functional_success"
        if args.require_coverage and (not tools or "untested" in report["tools"].values()):
            report["problems"].append("functional coverage incomplete")
    except McpError as error:
        report["problems"].append(str(error))
    finally:
        await process.close()
        report["stderr_bytes"] = process.stderr_bytes
    report["ok"] = not report["problems"] and all(
        row["status"] in ("functional_success", "expected_denial", "expected_unavailable") for row in report["steps"])
    return report


def parse(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("relay", "connection", "workspace", "toolsets", "manifest", "report"):
        parser.add_argument(f"--{name}")
    parser.add_argument("--client", choices=[*PROFILES, "all"], default="all")
    for name in ("read-only", "call", "require-coverage"):
        parser.add_argument(f"--{name}", action="store_true")
    parser.add_argument("--deadline", type=float, default=15)
    parser.add_argument("--total-deadline", type=float, default=120)
    parser.add_argument("--command", nargs=argparse.REMAINDER)
    args = parser.parse_args(argv)
    if not math.isfinite(args.deadline) or not 0 < args.deadline <= 120:
        parser.error("deadline must be between 0 and 120 seconds")
    if not math.isfinite(args.total_deadline) or not 0 < args.total_deadline <= 600:
        parser.error("total-deadline must be between 0 and 600 seconds per profile")
    if args.require_coverage and not args.call:
        parser.error("--require-coverage requires --call")
    command = args.command
    if not command:
        if not all((args.relay, args.connection, args.workspace, args.toolsets)):
            parser.error("supply --relay, --connection, --workspace and --toolsets")
        command = [args.relay, "--connection", args.connection, "--workspace", args.workspace,
                   "--toolsets", args.toolsets] + (["--read-only"] if args.read_only else [])
    try:
        steps = manifest(args)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    return args, command, steps


async def run_all(args, command, steps):
    clients = list(PROFILES) if args.client == "all" else [args.client]
    return [await profile(args, command, client, steps) for client in clients]


def main(argv=None):
    args, command, steps = parse(sys.argv[1:] if argv is None else argv)
    reports = asyncio.run(run_all(args, command, steps))
    report = {"qualification": "simulated stdio profiles, not vendor application certification",
              "mode": "functional" if args.call else "discovery_only", "profiles": reports,
              "ok": all(item["ok"] for item in reports)}
    output = json.dumps(report, indent=2) + "\n"
    if args.report:
        Path(args.report).write_text(output)
    print(output, end="")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
