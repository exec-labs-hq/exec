import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const studio = fileURLToPath(new URL("../../../", import.meta.url));
export async function bundleHost(outputDirectory?: string) {
  await promisify(execFile)(
    process.execPath,
    [
      "packages/host/scripts/bundle.mjs",
      ...(outputDirectory === undefined ? [] : ["--out-dir", outputDirectory]),
    ],
    {
      cwd: studio,
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    },
  );
}

export function startChild(
  blobDir: string,
  studioDirectory = join(studio, "dist"),
  preload?: string,
) {
  const process = spawn(
    globalThis.process.execPath,
    [
      ...(preload === undefined ? [] : ["--import", preload]),
      join(studioDirectory, "host.mjs"),
    ],
    {
      cwd: studio,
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
  process.stdout.on("data", (chunk) => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const text = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      void decode(JSON.parse(text))
        .then((value) => {
          if (value.t === "ready") readyResolve(value);
          else if (value.t === "evt") events.push(value);
          else {
            const id = Number(value.t === "pong" ? value.n : value.id);
            waiting.get(id)?.resolve(value);
            waiting.delete(id);
          }
        })
        .catch(readyReject);
    }
  });
  const exited = new Promise<number | null>((resolve) => {
    process.once("exit", (code) => {
      resolve(code);
      const error = new Error(`Canvas child exited: ${code}\n${errors}`);
      readyReject(error);
      for (const waiter of waiting.values()) waiter.reject(error);
      waiting.clear();
    });
  });
  function message(value: Record<string, unknown>) {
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
    exited,
    message,
    request,
    shutdown,
    kill: () => process.kill("SIGKILL"),
  };
}
