import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { StringDecoder } from "node:string_decoder";

// H11 LAZY_STUDIO_ROOT: Vitest's VM import URL is not a filesystem URL, so the original Studio-relative URL is resolved
// ONLY by the unused default / bundleHost path; an explicit absolute studioHostDir never touches import.meta.url.
const studioRoot = () => fileURLToPath(new URL("../../../", import.meta.url));
export async function bundleHost(outputDirectory?: string) {
  await promisify(execFile)(
    process.execPath,
    [
      "packages/host/scripts/bundle.mjs",
      ...(outputDirectory === undefined ? [] : ["--out-dir", outputDirectory]),
    ],
    {
      cwd: studioRoot(),
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    },
  );
}

export function startChild(
  blobDir: string,
  studioDirectory = join(studioRoot(), "dist"),
) {
  // H13 EXPLICIT_DIRECTORY: validated absolute owned directory; it is also the child's working directory.
  if (!isAbsolute(studioDirectory)) throw new Error("Studio host directory must be an absolute path");
  const process = spawn(
    globalThis.process.execPath,
    [join(studioDirectory, "host.mjs")],
    {
      cwd: studioDirectory,
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const events: Array<Record<string, unknown>> = [];
  const waiting = new Map<
    number,
    {
      resolve: (value: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();
  let sequence = 0;
  let buffer = "";
  let errors = "";
  let readyResolve!: (value: Record<string, unknown>) => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<Record<string, unknown>>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  // H1 CHILD_FAIL_HELPER: test-helper bounds (contracts 11.10.1); NOT Host protocol limits.
  const RECORD_LIMIT = 2 * 1024 * 1024;
  const PENDING_LIMIT = 128;
  const decoding = new Set<Promise<unknown>>();
  let partialBytes = 0;
  let gone = false;
  const decoder = new StringDecoder("utf8");
  function fail(error: Error) {
    gone = true;
    readyReject(error);
    for (const waiter of waiting.values()) waiter.reject(error);
    waiting.clear();
    decoder.end();
    buffer = "";
    partialBytes = 0;
    process.kill("SIGKILL");
  }
  async function decode(value: Record<string, unknown>) {
    const field = value.t === "evt" ? "data" : "value";
    const marker = value[field] as Record<string, unknown> | undefined;
    if (marker && typeof marker.file === "string") {
      const target = join(blobDir, marker.file);
      value[field] = JSON.parse(await readFile(target, "utf8"));
      await unlink(target);
    }
    return value;
  }
  process.stderr.on("data", (chunk) => {
    errors = (errors + chunk).slice(-65536);
  });
  // H3 RECORD_BYTE_GUARD: raw chunk bytes (not character count), checked BEFORE retention and BEFORE JSON.parse.
  process.stdin.on("error", fail);
  process.stdout.on("data", (chunk) => {
    let from = 0;
    for (let at: number; (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
      if (partialBytes + (at - from) + 1 > RECORD_LIMIT)
        return fail(new Error("Canvas child stdout record exceeded 2 MiB"));
      partialBytes = 0;
    }
    partialBytes += chunk.length - from;
    if (partialBytes + 1 > RECORD_LIMIT)
      return fail(new Error("Canvas child stdout record exceeded 2 MiB"));
    buffer += decoder.write(chunk);
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      // H4 LINE_ACCEPT: a parse failure refuses pending calls and retires the child instead of throwing uncaught.
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        return fail(error instanceof Error ? error : new Error(String(error)));
      }
      const accepted = decode(parsed)
        .then((value) => {
          if (value.t === "ready") readyResolve(value);
          else if (value.t === "evt") {
            // H5 EVENTS_CAP
            events.push(value);
            if (events.length > 4096) events.splice(0, events.length - 4096);
          }
          else {
            const id = Number(value.t === "pong" ? value.n : value.id);
            waiting.get(id)?.resolve(value);
            waiting.delete(id);
          }
        })
        // H6 CATCH_AND_TRACK: a decode failure refuses pending calls; the accepted decode is retained until it settles.
        .catch((error) => fail(error instanceof Error ? error : new Error(String(error))));
      decoding.add(accepted);
      void accepted.finally(() => decoding.delete(accepted));
    }
  });
  // H16 STDOUT_END_FLUSH: flush the decoder at stream end; a tail that is not a complete record refuses pending calls
  // and drives the same retirement (fail) instead of being dropped silently.
  process.stdout.once("end", () => {
    const tail = decoder.end();
    if (buffer.length + tail.length > 0) fail(new Error("Canvas child stdout ended inside a record"));
  });
  const exited = new Promise<number | null>((resolve) => {
    // H7 SPAWN_ERROR_GUARD: a spawn failure never emits "exit"; there is then no process to wait for.
    process.once("error", (error) => {
      gone = true;
      if (process.pid !== undefined) return fail(error);
      readyReject(error);
      resolve(null);
    });
    process.once("exit", (code) => {
      gone = true;
      resolve(code);
      const error = new Error(`Canvas child exited: ${code}\n${errors}`);
      readyReject(error);
      for (const waiter of waiting.values()) waiter.reject(error);
      waiting.clear();
    });
  });
  // H8 SETTLED: "close" fires after exit AND stdout/stderr closed (no further data callbacks); then every
  // accepted decode (blob readFile/unlink included) must settle. Exit alone is NOT proof of that.
  const settled = new Promise<void>((resolve) => {
    process.once("close", () => {
      void (async () => {
        while (decoding.size) await Promise.allSettled([...decoding]);
        resolve();
      })();
    });
    process.once("error", () => {
      if (process.pid === undefined) resolve();
    });
  });
  function message(value: Record<string, unknown>) {
    // H9 MESSAGE_ADMISSION
    if (gone) return Promise.reject(new Error("Canvas child is not running"));
    if (waiting.size >= PENDING_LIMIT) return Promise.reject(new Error("Canvas request queue is full"));
    const id = ++sequence;
    const payload = value.t === "ping" ? { ...value, n: id } : { ...value, id };
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`Canvas request timed out\n${errors}`));
      }, 15000);
      waiting.set(id, {
        resolve: (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      process.stdin.write(JSON.stringify(payload) + "\n");
    });
  }
  async function request(op: string, args: Record<string, unknown>) {
    const response = await message({ t: "req", op, args });
    if (!response.ok)
      throw Object.assign(
        new Error(String((response.error as { message: string }).message)),
        response.error,
      );
    return response.value as Record<string, unknown>;
  }
  async function shutdown() {
    process.stdin.write('{"t":"shutdown"}\n');
    const timer = setTimeout(() => process.kill("SIGKILL"), 10000);
    try {
      return await exited;
    } finally {
      clearTimeout(timer);
    }
  }
  return {
    ready,
    events,
    message,
    request,
    shutdown,
    // H10 EXPOSE
    exited,
    settled,
    kill: () => process.kill("SIGKILL"),
  };
}
