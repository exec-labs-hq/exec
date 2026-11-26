import { writeOutput } from "./output";
import { HostRuntime } from "./runtime";
import { BlobExchange } from "./blobs";
import { parseEnvelope, MAX_LINE_BYTES } from "./protocol";
import { errorValue, HostError } from "./errors";
import { logError } from "./log";
import { monitorMemory } from "./memory";
import type { HostEvent } from "./session";
const ENGINE = "1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c";
// Engine diagnostics stay on stderr; stdout is exclusively framed protocol data.
console.log =
  console.info =
  console.warn =
    (...values: unknown[]) => console.error(...values);
globalThis.fetch = async () => {
  throw new Error("Canvas host does not use the network");
};
let writes: Promise<void> = Promise.resolve();
let pendingWrites = 0;
let stopped = false;
const runtime = new HostRuntime({
  emit: (event) => {
    void send(event, event.data.projectId as string | undefined).catch(fatal);
  },
});
const exchange = new BlobExchange(runtime.projects);
const stopMemory = monitorMemory(runtime, (event) => {
  void send(event).catch(fatal);
});
function fatal() {
  void logError("canvas-host", "Canvas host output failed.").finally(() => process.exit(1));
}
async function send(
  input: Record<string, unknown> | HostEvent,
  projectId?: string,
) {
  const envelope = input as Record<string, unknown>;
  let text = JSON.stringify(envelope);
  if (Buffer.byteLength(text) + 1 > MAX_LINE_BYTES) {
    const field = envelope.t === "evt" ? "data" : "value";
    if (!projectId || !(field in envelope))
      throw new HostError("too_large", "Canvas response is too large.");
    text = JSON.stringify({
      ...envelope,
      [field]: await exchange.send(projectId, envelope[field]),
    });
  }
  if (++pendingWrites > 128) {
    pendingWrites--;
    throw new HostError("busy", "Canvas output is busy.");
  }
  const output = text + "\n";
  const next = writes.then(() => writeOutput(process.stdout, output));
  writes = next.finally(() => {
    pendingWrites--;
  });
  await next;
}
async function receive(line: Buffer) {
  let raw: unknown;
  let id = 0;
  try {
    raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
    if (
      raw &&
      typeof raw === "object" &&
      "id" in raw &&
      Number.isSafeInteger(raw.id)
    )
      id = Number(raw.id);
    const message = parseEnvelope(raw);
    if (message.t === "ping") {
      await send({ t: "pong", n: message.n });
      return;
    }
    if (message.t === "shutdown") {
      stopped = true;
      process.stdin.pause();
      stopMemory();
      const timer = setTimeout(() => process.exit(1), 5000);
      try {
        await runtime.shutdown();
        await writes;
        clearTimeout(timer);
        process.exit(0);
      } catch {
        clearTimeout(timer);
        process.exit(1);
      }
      return;
    }
    const deadline = Date.now() + message.deadlineMs;
    const assertLive = () => {
      if (Date.now() > deadline)
        throw new HostError("timeout", "Canvas operation timed out.");
    };
    const args = await exchange.receive(message.args, assertLive);
    assertLive();
    const value = await runtime.dispatch(
      message.op,
      args,
      Math.max(0, deadline - Date.now()),
    );
    const projectId =
      value && typeof value === "object" && "projectId" in value
        ? String(value.projectId)
        : args && typeof args === "object" && "projectId" in args
          ? String(args.projectId)
          : undefined;
    await send({ t: "res", id: message.id, ok: true, value }, projectId);
  } catch (error) {
    const safe =
      error instanceof SyntaxError || error instanceof TypeError
        ? new HostError("invalid_arguments", "Canvas request is invalid.")
        : error;
    await send({ t: "res", id, ok: false, error: errorValue(safe) });
  }
}
let buffer = Buffer.alloc(0);
let discarding = false;
let active = 0;
process.stdin.on("data", (chunk: Buffer) => {
  if (stopped) return;
  let start = 0;
  for (let index = 0; index < chunk.length; index++)
    if (chunk[index] === 10) {
      const part = chunk.subarray(start, index);
      if (!discarding && buffer.length + part.length <= MAX_LINE_BYTES) {
        const line = Buffer.concat([buffer, part]);
        if (++active > 128) {
          active--;
          void send({
            t: "res",
            id: 0,
            ok: false,
            error: errorValue(
              new HostError("busy", "Canvas request queue is full."),
            ),
          }).catch(fatal);
        } else
          void receive(line)
            .catch(fatal)
            .finally(() => {
              active--;
            });
      } else
        void send({
          t: "res",
          id: 0,
          ok: false,
          error: errorValue(
            new HostError("too_large", "Canvas request is too large."),
          ),
        }).catch(fatal);
      buffer = Buffer.alloc(0);
      discarding = false;
      start = index + 1;
    }
  const remainder = chunk.subarray(start);
  if (!discarding && buffer.length + remainder.length <= MAX_LINE_BYTES)
    buffer = Buffer.concat([buffer, remainder]);
  else {
    buffer = Buffer.alloc(0);
    discarding = true;
  }
});
process.stdin.on("end", () => {
  if (!stopped) {
    stopped = true;
    stopMemory();
    void runtime.shutdown().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  }
});
process.stdout.on("error", fatal);
void send({ t: "ready", v: 1, engine: ENGINE, pid: process.pid }).catch(fatal);
