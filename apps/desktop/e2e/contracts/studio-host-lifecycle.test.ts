import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, test } from 'vitest';
import { StudioHostAdapter } from '../host/studio-host-adapter.js';
import { spawnStudioChild } from '../host/studio-child.js';

const roots: string[] = [];
const adapters: StudioHostAdapter[] = [];
afterEach(async () => {
  await Promise.all(adapters.splice(0).map((adapter) => adapter.dispose()));
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fakeHost(readyDelay = 0): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'studio-child-test-'));
  roots.push(dir, `${dir}.outside`);
  await writeFile(`${dir}.outside`, JSON.stringify({ marker: 'outside' }));
  await writeFile(join(dir, 'host.mjs'), `
import { writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
writeFileSync('started', String(process.pid));
setTimeout(() => process.stdout.write('{"t":"ready"}\\n'), ${readyDelay});
createInterface({ input: process.stdin }).on('line', (line) => {
  const req = JSON.parse(line);
  if (req.t === 'shutdown') process.exit(0);
  if (req.op === 'escape') {
    process.stdout.write(JSON.stringify({ t:'evt', name:'test', data:{ file:'../${basename(dir)}.outside' } }) + '\\n');
  }
  if (req.op === 'events') {
    writeFileSync('12345678-1234-4123-8123-123456789abc', JSON.stringify({ marker:'first' }));
    process.stdout.write(JSON.stringify({ t:'evt', name:'test', data:{ file:'12345678-1234-4123-8123-123456789abc' } }) + '\\n');
    process.stdout.write(JSON.stringify({ t:'evt', name:'test', data:{ marker:'second' } }) + '\\n');
  }
  process.stdout.write(JSON.stringify({ t:'res', id:req.id, ok:true, value:req.args }) + '\\n');
});
`);
  return dir;
}
function adapter(dir: string): StudioHostAdapter {
  const result = new StudioHostAdapter(async () => undefined, dir);
  adapters.push(result);
  return result;
}

describe('Studio child ownership', () => {
  test('concurrent root callers share one owned directory', async () => {
    const host = adapter(await fakeHost());
    const results = await Promise.all(Array.from({ length: 12 }, () => host.ensureRoot()));
    roots.push(...new Set(results.map((result) => result.rootDir)));
    expect(new Set(results.map((result) => result.rootDir)).size).toBe(1);
  });

  test('dispose fences a child that has not announced readiness', async () => {
    const dir = await fakeHost(200);
    const host = adapter(dir);
    const pending = host.ensureChild();
    const outcome = pending.then(() => 'ready', () => 'cancelled');
    await expect.poll(async () => readFile(join(dir, 'started'), 'utf8').catch(() => '')).not.toBe('');
    await host.dispose();
    expect(await outcome).toBe('cancelled');
    await expect(host.ensureRoot()).rejects.toThrow(/disposed/i);
  });

  test('blob events retain their NDJSON order before a later response', async () => {
    const dir = await fakeHost();
    const events: string[] = [];
    const child = spawnStudioChild(dir, dir, async (_name, data) => { events.push(String(data.marker)); });
    try {
      await child.ready;
      await child.request('events', {});
      expect(events).toEqual(['first', 'second']);
    } finally {
      await child.shutdown();
      await child.settled;
    }
  });

  test('refuses exchange markers outside its owned blob directory', async () => {
    const dir = await fakeHost();
    const events: string[] = [];
    const child = spawnStudioChild(dir, dir, async (_name, data) => { events.push(String(data.marker)); });
    try {
      await child.ready;
      await expect(child.request('escape', {})).rejects.toThrow();
      await child.settled;
      expect(events).toEqual([]);
      expect(JSON.parse(await readFile(`${dir}.outside`, 'utf8')).marker).toBe('outside');
    } finally {
      await child.shutdown();
      await child.settled;
    }
  });

  test('a stalled child has a bounded readiness deadline and exits', async () => {
    const dir = await fakeHost(30_000);
    const child = spawnStudioChild(dir, dir, async () => undefined, 25);
    await expect(child.ready).rejects.toThrow('readiness timed out');
    await child.exited;
    await child.settled;
    expect(child.proc.exitCode !== null || child.proc.signalCode !== null).toBe(true);
  });

  test('late provider completion cannot revive a disposed adapter', async () => {
    const host = adapter(await fakeHost());
    const generation = host.generationToken;
    await host.dispose();
    expect(await host.callAtGeneration(generation, 'echo', { late: true })).toEqual({});
    await expect(host.ensureChild()).rejects.toThrow(/disposed/i);
  });

  test('disposal during restart never emits replacement readiness', async () => {
    const events: string[] = [];
    const host = new StudioHostAdapter(async (_event, payload) => {
      events.push(String((payload as { state?: string }).state));
    }, await fakeHost());
    adapters.push(host);
    await host.ensureChild();
    const restart = host.restartHost();
    await Promise.allSettled([restart, host.dispose()]);
    expect(events).not.toContain('ready');
    await expect(host.ensureChild()).rejects.toThrow(/disposed/i);
  });

  test('restart shares its replacement and ignores old provider work', async () => {
    const host = adapter(await fakeHost());
    const original = await host.ensureChild();
    const generation = host.generationToken;
    await Promise.all([host.restartHost(), host.restartHost()]);
    const replacement = await host.ensureChild();
    expect(replacement.proc.pid).not.toBe(original.proc.pid);
    expect(await host.callAtGeneration(generation, 'echo', { late: true })).toEqual({});
    expect((await host.call('echo', { current: true })).current).toBe(true);
  });

  test('forced restart proves SIGKILL before a replacement is admitted', async () => {
    const host = adapter(await fakeHost());
    const original = await host.ensureChild();
    await host.restartHost({ forceKill: true });
    expect(original.proc.signalCode).toBe('SIGKILL');
    expect((await host.ensureChild()).proc.pid).not.toBe(original.proc.pid);
  });

  test('accepts a legal three MiB host response', async () => {
    const host = adapter(await fakeHost());
    const payload = 'x'.repeat(3 * 1024 * 1024);
    expect((await host.call('echo', { payload })).payload).toBe(payload);
  });
});
