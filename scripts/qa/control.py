#!/usr/bin/env python3
"""Control an explicitly isolated Exec process through its owner-only socket."""

import argparse
import fcntl
import json
import os
import re
import socket
from pathlib import Path

QA_ROOT = Path.home() / "Library/Application Support/com.exec.app.qa"
DEV_ROOT = Path.home() / "Library/Application Support/com.exec.app"


def request(payload, root):
    payload["token"] = (root / "qa.token").read_text().strip()
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
        connection.settimeout(5)
        connection.connect(str(root / "qa.sock"))
        connection.sendall(json.dumps(payload).encode() + b"\n")
        result = b""
        while not result.endswith(b"\n"):
            chunk = connection.recv(65536)
            if not chunk:
                raise RuntimeError("QA socket closed without a response")
            result += chunk
            if len(result) > 1_000_000:
                raise RuntimeError("QA response too large")
    response = json.loads(result)
    if not response.get("ok"):
        raise RuntimeError(response.get("error", "QA operation failed"))
    return response["result"]


def window_label(value):
    if value in ("console", "auth", "companion") or re.fullmatch(r"canvas-popout-[A-Za-z0-9_:-]{1,64}", value):
        return value
    raise argparse.ArgumentTypeError("window must be console, auth, companion, or canvas-popout-<tab id>")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dev", action="store_true", help="Control an opt-in ordinary dev app")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in ("status", "capture"):
        command = commands.add_parser(name)
        command.add_argument("--window", type=window_label, help="Exact console, auth, companion, or canvas-popout label")
    commands.add_parser("smoke-fixture")
    commands.add_parser("clear-fixture")
    for name in ("click", "type", "scroll", "drag"):
        command = commands.add_parser(name)
        command.add_argument("x", type=float)
        command.add_argument("y", type=float)
        if name == "drag":
            command.add_argument("x2", type=float)
            command.add_argument("y2", type=float)
        if name == "type":
            command.add_argument("text")
        if name == "scroll":
            command.add_argument("delta", type=float)
    args = parser.parse_args()
    root = DEV_ROOT if args.dev else QA_ROOT

    if not root.is_dir():
        raise RuntimeError("Isolated app data is unavailable; start the selected app first")
    descriptor = os.open(root / "qa-control.lock", os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(descriptor, "w") as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock.fileno(), fcntl.LOCK_EX)
        dispatch(args, root)


def dispatch(args, root):

    if args.command in ("status", "capture", "smoke-fixture", "clear-fixture"):
        operation = {
            "status": "status",
            "capture": "capture",
            "smoke-fixture": "smokeFixture",
            "clear-fixture": "clearFixture",
        }[args.command]
        payload = {"op": operation}
        if getattr(args, "window", None):
            payload["label"] = args.window
        result = request(payload, root)
        if args.command == "capture":
            descriptor = os.open(root / "qa-last-frame.json", os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
            with os.fdopen(descriptor, "w") as file:
                os.fchmod(file.fileno(), 0o600)
                json.dump(result, file)
    else:
        lease = json.loads((root / "qa-last-frame.json").read_text())
        rect = lease["viewRect"]
        def view_point(px, py):
            return (
                (px - rect["x"]) * lease["window"]["viewWidth"] / rect["width"],
                (py - rect["y"]) * lease["window"]["viewHeight"] / rect["height"],
            )

        x, y = view_point(args.x, args.y)
        payload = {
            "op": args.command,
            "pid": lease["pid"],
            "label": lease["label"],
            "windowNumber": lease["window"]["windowNumber"],
            "frameId": lease["frameId"],
            "x": x,
            "y": y,
        }
        if args.command == "type":
            payload["text"] = args.text
        if args.command == "scroll":
            payload["delta"] = args.delta
        if args.command == "drag":
            payload["x2"], payload["y2"] = view_point(args.x2, args.y2)
        (root / "qa-last-frame.json").unlink()
        result = request(payload, root)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
