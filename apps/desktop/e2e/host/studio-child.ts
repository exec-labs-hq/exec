import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { constants } from 'node:fs';
import { open, unlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';

const RECORD_LIMIT = 4 * 1024 * 1024;
const PENDING_LIMIT = 128;

export interface ActiveChild {
  proc: ChildProcessByStdio<Writable, Readable, Readable>;
  ready: Promise<Record<string, unknown>>;
  exited: Promise<number | null>;
  settled: Promise<void>;
  request: (op: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  shutdown: () => Promise<number | null>;
  kill: () => void;
}

export function spawnStudioChild(
  studioHostDir: string, blobDir: string,
  forwardEvent: (name: string, data: Record<string, unknown>) => Promise<void>,
  readyTimeoutMs = 15_000,
): ActiveChild {
  if (!isAbsolute(studioHostDir)) {
    throw new Error('Studio host directory must be an absolute path');
  }
  const proc = spawn(process.execPath, [join(studioHostDir, 'host.mjs')], {
    cwd: studioHostDir,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const waiting = new Map<number, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void }>();
  const decoding = new Set<Promise<unknown>>();
  let processing = Promise.resolve();
  let sequence = 0;
  let buffer = '';
  let errors = '';
  let partialBytes = 0;
  let gone = false;
  const decoder = new StringDecoder('utf8');
  let readyResolve!: (value: Record<string, unknown>) => void;
  let readyReject!: (error: Error) => void;
  const ready = new Promise<Record<string, unknown>>((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });

  const readyTimer = setTimeout(() => fail(new Error('Canvas child readiness timed out')), readyTimeoutMs);
  void ready.then(() => clearTimeout(readyTimer), () => clearTimeout(readyTimer));
  const fail = (error: Error) => {
    gone = true; readyReject(error);
    for (const waiter of waiting.values()) waiter.reject(error);
    waiting.clear(); decoder.end(); buffer = ''; partialBytes = 0; proc.kill('SIGKILL');
  };
  const decode = async (value: Record<string, unknown>) => {
    const field = value.t === 'evt' ? 'data' : 'value';
    const marker = value[field] as Record<string, unknown> | undefined;
    if (marker && typeof marker.file === 'string') {
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(marker.file)) {
        throw new Error('Canvas exchange file is invalid');
      }
      const target = join(blobDir, marker.file);
      const file = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.size > 128 * 1024 * 1024) throw new Error('Canvas exchange file is invalid');
        value[field] = JSON.parse(await file.readFile('utf8'));
      } finally { await file.close(); }
      await unlink(target);
    }
    return value;
  };
  proc.stderr.on('data', (chunk) => { errors = (errors + String(chunk)).slice(-65536); });
  proc.stdin.on('error', fail);
  proc.stdout.on('data', (chunk: Buffer) => {
    if (gone) return;
    let from = 0;
    for (let at: number; (at = chunk.indexOf(10, from)) >= 0; from = at + 1) {
      if (partialBytes + (at - from) + 1 > RECORD_LIMIT) return fail(new Error('Canvas child stdout record exceeded 4 MiB'));
      partialBytes = 0;
    }
    partialBytes += chunk.length - from;
    if (partialBytes + 1 > RECORD_LIMIT) return fail(new Error('Canvas child stdout record exceeded 4 MiB'));
    buffer += decoder.write(chunk);
    let newline: number;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const text = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let parsed: Record<string, unknown>;
      try { parsed = JSON.parse(text); }
      catch (err) { return fail(err instanceof Error ? err : new Error(String(err))); }
      if (decoding.size >= PENDING_LIMIT) return fail(new Error('Canvas output queue is full'));
      const accepted = processing.then(() => decode(parsed))
        .then(async (value) => {
          if (gone) return;
          if (value.t === 'ready') readyResolve(value);
          else if (value.t === 'evt') await forwardEvent(String(value.name ?? ''), (value.data ?? {}) as Record<string, unknown>);
          else {
            const id = Number(value.t === 'pong' ? value.n : value.id);
            waiting.get(id)?.resolve(value); waiting.delete(id);
          }
        })
        .catch((err) => fail(err instanceof Error ? err : new Error(String(err))));
      processing = accepted;
      decoding.add(accepted);
      void accepted.finally(() => decoding.delete(accepted));
    }
  });
  proc.stdout.once('end', () => {
    if (gone) return;
    const tail = decoder.end();
    if (buffer.length + tail.length > 0) fail(new Error('Canvas child stdout ended inside a record'));
  });
  const exited = new Promise<number | null>((resolve) => {
    proc.once('error', (err) => {
      gone = true;
      if (proc.pid !== undefined) return fail(err);
      readyReject(err); resolve(null);
    });
    proc.once('exit', (code) => {
      gone = true; resolve(code);
      const err = new Error(`Canvas child exited: ${code}\n${errors}`);
      readyReject(err);
      for (const waiter of waiting.values()) waiter.reject(err);
      waiting.clear();
    });
  });
  const settled = new Promise<void>((resolve) => {
    proc.once('close', () => {
      void (async () => { while (decoding.size) await Promise.allSettled([...decoding]); resolve(); })();
    });
    proc.once('error', () => { if (proc.pid === undefined) resolve(); });
  });
  const request = async (op: string, args: Record<string, unknown>) => {
    if (gone) throw new Error('Canvas child is not running');
    if (waiting.size >= PENDING_LIMIT) throw new Error('Canvas request queue is full');
    const id = ++sequence;
    const response = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => { waiting.delete(id); reject(new Error(`Canvas request timed out: ${op}\n${errors}`)); }, 15_000);
      waiting.set(id, {
        resolve: (res) => { clearTimeout(timer); resolve(res); },
        reject: (err) => { clearTimeout(timer); reject(err); },
      });
      proc.stdin.write(`${JSON.stringify({ t: 'req', id, op, args })}\n`);
    });
    if (!response.ok) {
      const errObj = (response.error ?? { code: 'internal', message: 'Canvas operation failed' }) as Record<string, unknown>;
      throw Object.assign(new Error(String(errObj.message ?? 'Canvas error')), errObj);
    }
    return (response.value ?? {}) as Record<string, unknown>;
  };
  const shutdown = async () => {
    if (!gone) proc.stdin.write('{"t":"shutdown"}\n');
    const timer = setTimeout(() => proc.kill('SIGKILL'), 10_000);
    try { return await exited; } finally { clearTimeout(timer); }
  };
  return { proc, ready, exited, settled, request, shutdown, kill: () => proc.kill('SIGKILL') };
}
