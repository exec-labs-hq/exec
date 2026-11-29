"""Bridge provider HTTP clients to their run's mounted inference socket."""
import asyncio
import os

SOCKET = "/run/exec/inference.sock"
PORT = int(os.environ["EXEC_SANDBOX_INFERENCE_PORT"])
CONNECTION_LIMIT = 8
BUFFERSIZE = 16 * 1024
IDLE_TIMEOUT = 140

active = set()


async def copy(reader, writer):
    while chunk := await reader.read(BUFFERSIZE):
        writer.write(chunk)
        await writer.drain()
    if writer.can_write_eof():
        writer.write_eof()


async def relay(client_reader, client_writer):
    task = asyncio.current_task()
    if len(active) >= CONNECTION_LIMIT:
        client_writer.close()
        return
    active.add(task)
    upstream_writer = None
    pipes = []
    try:
        upstream_reader, upstream_writer = await asyncio.wait_for(
            asyncio.open_unix_connection(SOCKET, limit=BUFFERSIZE), 5
        )
        pipes = [
            asyncio.create_task(copy(client_reader, upstream_writer)),
            asyncio.create_task(copy(upstream_reader, client_writer)),
        ]
        await asyncio.wait_for(asyncio.gather(*pipes), IDLE_TIMEOUT)
    except (OSError, TimeoutError):
        pass
    finally:
        for pipe in pipes:
            pipe.cancel()
        await asyncio.gather(*pipes, return_exceptions=True)
        if upstream_writer is not None:
            upstream_writer.close()
        client_writer.close()
        active.remove(task)


async def main():
    async with await asyncio.start_server(
        relay, "127.0.0.1", PORT, backlog=CONNECTION_LIMIT, limit=BUFFERSIZE
    ) as server:
        await server.serve_forever()


asyncio.run(main())
