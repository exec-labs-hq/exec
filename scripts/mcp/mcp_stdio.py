"""Bounded standard-library newline JSON-RPC subprocess transport."""
import asyncio
import collections
import json

MAX_LINE = 1024 * 1024
MAX_TOTAL = 32 * MAX_LINE


class McpError(Exception):
    """A credential-free protocol or process failure."""


class RpcError(McpError):
    def __init__(self, code):
        self.code = code
        super().__init__(f"JSON-RPC error {code}")


class McpProcess:
    def __init__(self, argv, env=None):
        self.argv, self.env = argv, env
        self.proc = None
        self.pending = {}
        self.notifications = collections.deque(maxlen=128)
        self.stderr_bytes = 0
        self.received = 0
        self.next_id = 0
        self.dead = None
        self.tasks = []

    async def start(self):
        try:
            self.proc = await asyncio.create_subprocess_exec(
                *self.argv, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env=self.env, limit=MAX_LINE)
        except OSError as error:
            raise McpError(f"Cannot start MCP executable (OS error {error.errno})") from None
        self.tasks = [asyncio.create_task(self._read_out()),
                      asyncio.create_task(self._read_err())]

    async def _read_err(self):
        # Drain without retaining or publishing possible credentials.
        while chunk := await self.proc.stderr.read(4096):
            self.stderr_bytes += len(chunk)

    async def _read_out(self):
        try:
            while line := await self.proc.stdout.readline():
                self.received += len(line)
                if len(line) > MAX_LINE or self.received > MAX_TOTAL:
                    raise McpError("MCP output limit exceeded")
                if not line.endswith(b"\n"):
                    raise McpError("MCP frame is not newline terminated")
                await self._dispatch(line)
            self._die("MCP process closed stdout")
        except (ValueError, TypeError, McpError):
            self._die("MCP process returned a malformed or oversized frame")

    async def _dispatch(self, line):
        message = json.loads(line)
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            raise McpError("Invalid JSON-RPC envelope")
        if "id" in message:
            identity = message["id"]
            if not isinstance(identity, (int, str)) or isinstance(identity, bool):
                raise McpError("Invalid response identifier")
            if "method" in message:
                if not isinstance(message["method"], str) or "result" in message or "error" in message:
                    raise McpError("Invalid server request")
                answer = {"jsonrpc": "2.0", "id": identity}
                if message["method"] == "ping":
                    answer["result"] = {}
                else:
                    answer["error"] = {"code": -32601, "message": "Unsupported client method"}
                await self._send(answer, 2)
                return
            if ("result" in message) == ("error" in message):
                raise McpError("Invalid response shape")
            future = self.pending.pop(identity, None)
            if future is not None and not future.done():
                future.set_result(message)
        elif isinstance(message.get("method"), str):
            self.notifications.append(message["method"])
        else:
            raise McpError("Invalid notification")

    def _die(self, reason):
        self.dead = reason
        for future in self.pending.values():
            if not future.done():
                future.set_exception(McpError(reason))
        self.pending.clear()

    async def _send(self, message, deadline):
        if self.dead:
            raise McpError(self.dead)
        data = (json.dumps(message) + "\n").encode()
        if len(data) > MAX_LINE:
            raise McpError("MCP request exceeds the frame limit")
        try:
            self.proc.stdin.write(data)
            await asyncio.wait_for(self.proc.stdin.drain(), deadline)
        except (BrokenPipeError, ConnectionResetError, asyncio.TimeoutError):
            raise McpError("MCP input is unavailable or stalled") from None

    async def request(self, method, params=None, deadline=10):
        self.next_id += 1
        identity = self.next_id
        future = asyncio.get_running_loop().create_future()
        self.pending[identity] = future
        try:
            async with asyncio.timeout(deadline):
                await self._send({"jsonrpc": "2.0", "id": identity,
                                  "method": method, "params": params or {}}, deadline)
                message = await future
        except asyncio.TimeoutError:
            try:
                await self.notify("notifications/cancelled", {"requestId": identity}, 0.2)
            except McpError:
                pass
            raise McpError(f"{method} exceeded its deadline") from None
        finally:
            self.pending.pop(identity, None)
            if not future.done():
                future.cancel()
        if "error" in message:
            error = message["error"]
            code = error.get("code") if isinstance(error, dict) else None
            if not isinstance(code, int) or isinstance(code, bool):
                raise McpError("Invalid JSON-RPC error code")
            raise RpcError(code)
        if not isinstance(message["result"], dict):
            raise McpError("MCP result is not an object")
        return message["result"]

    async def notify(self, method, params=None, deadline=2):
        await self._send({"jsonrpc": "2.0", "method": method, "params": params or {}}, deadline)

    async def close(self):
        if self.proc is None:
            return
        self.proc.stdin.close()
        for action in (None, self.proc.terminate, self.proc.kill):
            try:
                if action and self.proc.returncode is None:
                    action()
                await asyncio.wait_for(self.proc.wait(), 1)
                break
            except (asyncio.TimeoutError, ProcessLookupError):
                continue
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)
