import { spawn } from 'node:child_process';
import { readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';

/** Bounded protocol client for the actual staged process, with no repository cwd. */
export function startStagedChild(studio, blobDir) {
  const child = spawn(process.execPath, [path.join(studio, 'host.mjs')], {
    cwd: studio,
    env: { ...process.env, NODE_PATH: '', NODE_OPTIONS: '' },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let sequence = 0;
  let errors = '';
  let readyResolve, readyReject;
  const ready = new Promise((resolve, reject) => {
    readyResolve = resolve;
    readyReject = reject;
  });
  const readyTimer = setTimeout(() => readyReject(new Error('Staged host did not start.')), 15000);
  child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-65536); });
  function fail(error) {
    clearTimeout(readyTimer);
    readyReject(error);
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }
  child.once('error', fail);
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    void (async () => {
      const response = JSON.parse(line);
      const field = response.t === 'evt' ? 'data' : 'value';
      const marker = response[field];
      if (marker && typeof marker.file === 'string') {
        if (path.basename(marker.file) !== marker.file) throw new Error('Invalid staged blob name.');
        const file = path.join(blobDir, marker.file);
        response[field] = JSON.parse(await readFile(file, 'utf8'));
        await unlink(file);
      }
      if (response.t === 'ready') {
        clearTimeout(readyTimer);
        readyResolve(response);
      } else if (response.t === 'res') {
        pending.get(response.id)?.resolve(response);
        pending.delete(response.id);
      }
    })().catch(fail);
  });
  const exited = new Promise((resolve) => child.once('exit', (code) => {
    lines.close();
    fail(new Error(`Staged host exited ${code}: ${errors}`));
    resolve(code);
  }));
  async function request(op, args) {
    const id = ++sequence;
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Staged host timed out: ${op}\n${errors}`));
      }, 15000);
      pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      child.stdin.write(JSON.stringify({ t: 'req', id, op, args }) + '\n');
    });
    if (!response.ok) throw new Error(JSON.stringify(response.error));
    return response.value;
  }
  async function shutdown() {
    child.stdin.write('{"t":"shutdown"}\n');
    return stop(false);
  }
  async function stop(kill = true) {
    if (kill && child.exitCode === null) child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    try { return await exited; } finally { clearTimeout(timer); }
  }
  return { ready, request, shutdown, stop };
}
