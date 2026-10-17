import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import globalTeardown from '../fixtures/global-teardown.js';

const roots: string[] = [];
const children: ChildProcess[] = [];
afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'close'); }
  }
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function server() {
  const dir = await mkdtemp(join(tmpdir(), 'e2e-static-test-'));
  roots.push(dir);
  await writeFile(join(dir, 'console.html'), 'console');
  await mkdir(join(dir, 'auth'));
  await writeFile(join(dir, 'auth/index.html'), 'auth');
  const moduleURL = new URL('../scripts/lib/static-server.mjs', import.meta.url).href;
  const boot = `import {createStaticServer} from ${JSON.stringify(moduleURL)};
    const server = createStaticServer(${JSON.stringify(dir)}, 'fixture');
    server.listen(0,'127.0.0.1',()=>console.log('port:' + server.address().port));`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', boot], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  const output = await new Promise<string>((resolve, reject) => {
    child.stdout!.once('data', (chunk) => resolve(String(chunk)));
    child.once('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  const port = Number(/:(\d+)/.exec(output)?.[1]);
  return async (path: string) => new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode!, body }));
    });
    req.once('error', reject);
    req.end();
  });
}

describe('static server and staging hygiene', () => {
  it('answers an identifying health check', async () => {
    const get = await server();
    const response = await get('/__e2e_health__');
    expect(response.status).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ ok: true, service: 'exec-desktop-e2e' });
  });
  it('survives malformed escape sequences and encoded NUL', async () => {
    const get = await server();
    expect((await get('/bad%ZZ')).status).toBe(400);
    expect((await get('/bad%00')).status).toBe(400);
    expect((await get('/console.html')).body).toBe('console');
  });
  it('never deletes an unowned staging directory', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'e2e-unowned-'));
    roots.push(dir);
    await writeFile(join(dir, 'user-file'), 'keep');
    const previous = { path: process.env.EXEC_E2E_STUDIO_HOST_DIR, clean: process.env.EXEC_E2E_CLEAN_STUDIO_HOST };
    try {
      process.env.EXEC_E2E_STUDIO_HOST_DIR = dir;
      process.env.EXEC_E2E_CLEAN_STUDIO_HOST = '1';
      await globalTeardown();
      expect(await readFile(join(dir, 'user-file'), 'utf8')).toBe('keep');
    } finally {
      if (previous.path === undefined) delete process.env.EXEC_E2E_STUDIO_HOST_DIR;
      else process.env.EXEC_E2E_STUDIO_HOST_DIR = previous.path;
      if (previous.clean === undefined) delete process.env.EXEC_E2E_CLEAN_STUDIO_HOST;
      else process.env.EXEC_E2E_CLEAN_STUDIO_HOST = previous.clean;
    }
  });
});

it('fingerprints edits, additions, deletions and build configuration', async () => {
  const { fingerprint } = await import('../scripts/lib/fingerprint.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-fingerprint-'));
  roots.push(dir);
  await mkdir(join(dir, 'src'));
  await writeFile(join(dir, 'src/a.ts'), 'const value = 1;');
  const original = fingerprint(dir, ['src/']);
  await writeFile(join(dir, 'src/a.ts'), 'const value = 2;');
  const edited = fingerprint(dir, ['src/']);
  expect(edited).not.toBe(original);
  await writeFile(join(dir, 'src/b.ts'), 'export {};');
  expect(fingerprint(dir, ['src/'])).not.toBe(edited);
  await rm(join(dir, 'src/b.ts'));
  expect(fingerprint(dir, ['src/'])).toBe(edited);
  expect(fingerprint(dir, ['src/'], 'different build setting')).not.toBe(edited);
});

it('concurrent staging creation owns distinct runs even under a missing parent', async () => {
  const { prepareOwnedStaging } = await import('../fixtures/staging-ownership.js');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-staging-race-'));
  roots.push(dir);
  const requested = join(dir, 'missing', 'bundle');
  const runs = await Promise.all(Array.from({ length: 8 }, () => prepareOwnedStaging(requested)));
  expect(new Set(runs).size).toBe(8);
});

it('failure cleanup cannot remove a sibling run or existing unowned fallback', async () => {
  const { prepareOwnedStaging, removeOwnedStaging } = await import('../fixtures/staging-ownership.js');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-staging-isolation-'));
  roots.push(dir);
  const requested = join(dir, 'bundle');
  await mkdir(requested);
  await mkdir(`${requested}-owned`);
  await writeFile(join(`${requested}-owned`, 'user-file'), 'keep');
  const runs = await Promise.all([prepareOwnedStaging(requested), prepareOwnedStaging(requested)]);
  await writeFile(join(runs[1]!, 'host.mjs'), 'sibling');
  await removeOwnedStaging(runs[0]!);
  expect(await readFile(join(runs[1]!, 'host.mjs'), 'utf8')).toBe('sibling');
  expect(await readFile(join(`${requested}-owned`, 'user-file'), 'utf8')).toBe('keep');
});

it('a cancelled lock owner cannot strand or overlap later builders', async () => {
  const { withBuildLock } = await import('../scripts/lib/build-lock.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-lock-cancel-'));
  roots.push(dir);
  const lock = join(dir, 'build');
  const moduleURL = new URL('../scripts/lib/build-lock.mjs', import.meta.url).href;
  const boot = `import {withBuildLock} from ${JSON.stringify(moduleURL)};
    await withBuildLock(${JSON.stringify(lock)}, async()=>{
      console.log('entered'); process.stdin.resume(); await new Promise(()=>{});
    });`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', boot], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(child);
  await once(child.stdout!, 'data');
  const closed = once(child, 'close');
  child.kill('SIGKILL');
  await closed;
  let active = 0;
  let maximum = 0;
  await Promise.all(Array.from({ length: 6 }, () => withBuildLock(lock, async () => {
    active++;
    maximum = Math.max(maximum, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active--;
  })));
  expect(maximum).toBe(1);
});

it('an active server retains its bundle when a later build replaces source files', async () => {
  const { desktopFingerprint } = await import('../scripts/lib/fingerprint.mjs');
  const { fileURLToPath } = await import('node:url');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-server-snapshot-'));
  roots.push(dir, `${dir}-cache`);
  await writeFile(join(dir, 'console.html'), 'original');
  await mkdir(join(dir, 'auth'));
  await writeFile(join(dir, 'auth/index.html'), 'auth');
  const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url));
  const key = 'pk_test_Y2xlcmsuZXhlYy50ZXN0JA==';
  await writeFile(join(dir, '.e2e-build-stamp.json'), JSON.stringify({ fingerprint: desktopFingerprint(repoRoot, key) }));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/serve-dist.mjs', import.meta.url))], {
    env: { ...process.env, EXEC_E2E_DIST_DIR: dir, EXEC_E2E_PORT: '0', EXEC_E2E_PREBUILT: '1', EXEC_E2E_CACHE_DIR: `${dir}-cache`, VITE_CLERK_PUBLISHABLE_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  const output = await new Promise<string>((resolve, reject) => {
    child.stdout!.once('data', (chunk) => resolve(String(chunk)));
    child.once('exit', (code) => reject(new Error(`server exited ${code}`)));
  });
  const port = Number(/127\.0\.0\.1:(\d+)/.exec(output)?.[1]);
  const get = async (path = '/console.html') => new Promise<string>((resolve, reject) => {
    request({ hostname: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve(body));
    }).once('error', reject).end();
  });
  expect(await get()).toBe('original');
  await writeFile(join(dir, 'console.html'), 'replacement');
  expect(await get()).toBe('original');
  const health = JSON.parse(await get('/__e2e_health__')) as { distDir: string };
  expect(health.distDir).not.toBe(dir);
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  await closed;
  await expect(stat(health.distDir)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(dir, 'console.html'), 'utf8')).toBe('replacement');
});

it('a concrete writer retains its lock until child settlement after its parent dies', async () => {
  const { withBuildLock } = await import('../scripts/lib/build-lock.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-writer-cancel-'));
  roots.push(dir);
  const lock = join(dir, 'writer');
  const done = join(dir, 'done');
  const moduleURL = new URL('../scripts/lib/build-lock.mjs', import.meta.url).href;
  const worker = `const fs=require('node:fs'); process.stdin.resume();
    process.stdin.once('end',()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(done)},'settled');process.exit(0)},100));
    console.log('entered');`;
  const boot = `import {spawnLocked} from ${JSON.stringify(moduleURL)};
    const child=await spawnLocked(${JSON.stringify(lock)},process.execPath,['-e',${JSON.stringify(worker)}],{stdio:['pipe','pipe','inherit']});
    child.stdout.on('data',data=>process.stdout.write(data)); process.stdin.resume();
    await new Promise(resolve=>child.once('close',resolve));`;
  const parent = spawn(process.execPath, ['--input-type=module', '-e', boot], { stdio: ['pipe', 'pipe', 'pipe'] });
  children.push(parent);
  await once(parent.stdout!, 'data');
  const closed = once(parent, 'close');
  parent.kill('SIGKILL');
  await closed;
  await withBuildLock(lock, async () => {
    expect(await readFile(done, 'utf8')).toBe('settled');
  });
});

it('cleanup requires the exact run token', async () => {
  const { prepareOwnedStaging, removeOwnedStaging } = await import('../fixtures/staging-ownership.js');
  const dir = await mkdtemp(join(tmpdir(), 'e2e-owner-token-'));
  roots.push(dir);
  const run = await prepareOwnedStaging(join(dir, 'bundle'));
  await writeFile(join(run, 'host.mjs'), 'keep');
  await removeOwnedStaging(run, 'another-run');
  expect(await readFile(join(run, 'host.mjs'), 'utf8')).toBe('keep');
});
