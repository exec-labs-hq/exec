import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createFixture, repositoryRoot, runDetachedDesktop, runFixture, TEST_TIMEOUT_MS, withHeldBuild, writeExecutable } from './dev-stack-fixture.mjs';

const execFile = promisify(execFileCallback);

test('preflight waits for Compose Postgres health before API migration', async () => {
  const fixture = await createFixture();
  try {
    const { stdout } = await runFixture(fixture, 'preflight');
    assert.match(stdout, /waiting for Postgres health/);
    assert.match(stdout, /Postgres healthy/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('API mode defaults local diagnostics to debug without printing environment values', async () => {
  const fixture = await createFixture();
  try {
    const { stdout, stderr } = await runFixture(fixture, 'api');
    assert.match(stdout, /node log=debug diagnostics=debug/);
    assert.match(stdout, /go log=debug diagnostics=debug args=run .\/cmd\/api/);
    assert.equal(stderr, '');
    assert.doesNotMatch(`${stdout}${stderr}`, /postgres:\/\/exec:secret/);
    assert.doesNotMatch(`${stdout}${stderr}`, /test-secret/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Desktop mode waits for API readiness and inherits development diagnostics', async () => {
  const fixture = await createFixture();
  try {
    const { stdout } = await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    assert.match(stdout, /API ready/);
    assert.match(stdout, /npm log=debug diagnostics=debug args=run tauri(?: --)? dev/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('make dev stages the audio engine once, and dev-smoke requires no Rust build', async () => {
  const make = await readFile(path.join(repositoryRoot, 'Makefile'), 'utf8');
  assert.match(make, /^dev: env-check node-deps infra engine-prereqs$/mu);
  assert.match(make, /^dev-smoke: env-check infra$/mu);
});

// `tauri dev` gives up waiting for the frontend server after 180 seconds, and beforeDevCommand starts it
// only after the runtime is staged. A cold build takes longer, so staging must finish before tauri starts.
test('Desktop mode stages the runtime once before tauri starts its dev-server wait', async () => {
  const fixture = await createFixture();
  try {
    const { stdout } = await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0', EXEC_ENGINE_PATH: '' });
    const staged = stdout.indexOf('args=run prepare-execd-dev');
    const tauri = /args=run tauri -- dev --config (.+)$/m.exec(stdout);
    assert.ok(tauri, 'Tauri must start with a frontend-only dev command');
    const started = tauri.index;
    assert.ok(staged !== -1, 'the runtime is never staged');
    assert.ok(staged < started, 'tauri dev starts before the runtime is staged');
    assert.equal(stdout.match(/args=run prepare-execd-dev/g)?.length, 1);
    assert.doesNotMatch(stdout, /args=run prepare-execd-bundle/u);
    assert.deepEqual(JSON.parse(tauri[1]), { build: { beforeDevCommand: 'npm run dev' } });
    const engine = path.join(fixture.root, 'apps/desktop/src-tauri/resources/exec-harness/engine/target/release/exec-audiod');
    assert.ok(stdout.split('\n').includes(`engine=${engine}`));
    const custom = await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0', EXEC_ENGINE_PATH: '/custom/exec-audiod' });
    assert.ok(custom.stdout.split('\n').includes('engine=/custom/exec-audiod'));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('normal mode delegates to the foreground supervisor without tmux', async () => {
  const fixture = await createFixture();
  try {
    const { stdout } = await runFixture(fixture, 'dev');
    assert.match(stdout, /node log=debug diagnostics=debug args=.*dev-supervisor\.mjs --api-port 18080/);
    assert.doesNotMatch(stdout, /tmux/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('dev mode leaves the last build warm and CLEAN_ON_EXIT clears only the managed targets', async () => {
  const fixture = await createFixture();
  try {
    await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    const managed = path.join(fixture.root, '.exec/dev-build/desktop');
    const separate = path.join(fixture.root, 'apps/desktop/src-tauri/target/qa');
    await mkdir(managed);
    await mkdir(separate, { recursive: true });
    await writeFile(path.join(separate, 'keep'), 'qa');
    await runFixture(fixture, 'dev', { CLEAN_ON_EXIT: '0' });
    await access(managed);
    const { stdout } = await runFixture(fixture, 'dev', { CLEAN_ON_EXIT: '1' });
    assert.match(stdout, /clearing the workspace Rust build/);
    await assert.rejects(access(managed), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(separate, 'keep'), 'utf8'), 'qa');
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Desktop mode reuses its generation until build configuration changes', async () => {
  const fixture = await createFixture();
  try {
    const run = () => runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    const slot = path.join(fixture.root, '.exec/dev-build');
    const desktop = path.join(slot, 'desktop');
    const engine = path.join(slot, 'engine');
    const first = await run();
    assert.ok(first.stdout.split('\n').includes(['build=', desktop, '|', desktop, '|', engine, '|0'].join('')));
    await mkdir(desktop);
    await mkdir(engine);
    await writeFile(path.join(desktop, 'warm'), 'scratch');
    await run();
    assert.equal(await readFile(path.join(desktop, 'warm'), 'utf8'), 'scratch');
    await writeFile(path.join(fixture.root, 'apps/desktop/src-tauri/Cargo.lock'), 'dependency changed');
    await run();
    assert.equal(await readFile(path.join(desktop, 'warm'), 'utf8'), 'scratch');
    const switched = await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0', RUSTFLAGS: '-C opt-level=1' });
    assert.match(switched.stdout, /replacing the workspace Rust build/);
    await assert.rejects(access(desktop), { code: 'ENOENT' });
    await assert.rejects(access(engine), { code: 'ENOENT' });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Desktop mode respects caller-configured targets and profiles', async () => {
  const fixture = await createFixture();
  try {
    const custom = path.join(fixture.root, 'existing');
    await mkdir(custom);
    await writeFile(path.join(custom, 'keep'), 'explicit');
    const { stdout } = await runFixture(fixture, 'desktop', {
      CURL_EXIT_CODE: '0', CARGO_TARGET_DIR: custom, CARGO_INCREMENTAL: '1',
    });
    assert.ok(stdout.split('\n').includes('build=' + custom + '|||1'));
    await runFixture(fixture, 'dev', { CARGO_TARGET_DIR: custom, CLEAN_ON_EXIT: '1' });
    assert.equal(await readFile(path.join(custom, 'keep'), 'utf8'), 'explicit');
    await assert.rejects(access(path.join(fixture.root, '.exec/dev-build')), { code: 'ENOENT' });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Desktop mode recovers an empty interrupted generation and preserves unknown contents', async () => {
  const fixture = await createFixture();
  try {
    const slot = path.join(fixture.root, '.exec/dev-build');
    await mkdir(slot, { recursive: true });
    await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    await access(path.join(fixture.root, '.exec/dev-build-fingerprint'));
    await rm(path.join(fixture.root, '.exec/dev-build-fingerprint'));
    const unknown = path.join(slot, 'unknown');
    await writeFile(unknown, 'preserve');
    await assert.rejects(runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' }), /move the unrecognized dev-build directory/u);
    assert.equal(await readFile(unknown, 'utf8'), 'preserve');
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('make clean removes the idle managed build', async () => {
  const fixture = await createFixture();
  try {
    await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    const managed = path.join(fixture.root, '.exec/dev-build/desktop');
    await mkdir(managed);
    const native = path.join(fixture.root, 'apps/desktop/src-tauri');
    const qa = path.join(native, 'target/qa');
    await writeFile(path.join(native, 'Cargo.toml'), '');
    await mkdir(qa, { recursive: true });
    await writeFile(path.join(qa, 'keep'), 'qa');
    await execFile('make', ['-f', path.join(repositoryRoot, 'Makefile'), 'MACOS_CLANG_RUNTIME=', 'clean'], {
      cwd: fixture.root, env: { ...process.env, CARGO_TARGET_DIR: '', PATH: process.env.PATH }, timeout: TEST_TIMEOUT_MS,
    });
    await assert.rejects(access(managed), { code: 'ENOENT' });
    assert.equal(await readFile(path.join(qa, 'keep'), 'utf8'), 'qa');
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Desktop mode clears an owner record whose PID now identifies a different group', async () => {
  const fixture = await createFixture();
  try {
    const state = path.join(fixture.root, '.exec');
    const owner = path.join(state, 'dev-build-owner');
    const bashEnv = path.join(fixture.root, 'bash-env');
    await mkdir(state);
    await writeFile(owner, '42\tThu Nov 19 11:22:33 2026\n');
    await writeFile(bashEnv, 'kill() { if [[ "$3" == -42 ]]; then return 0; fi; builtin kill "$@"; }\n');
    await writeExecutable(path.join(fixture.bin, 'ps'), '#!/bin/sh\nprintf "Fri Nov 20 11:22:33 2026\\n"\n');
    await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0', BASH_ENV: bashEnv });
    await assert.rejects(access(owner), { code: 'ENOENT' });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('a concurrent desktop launch cannot replace the active generation', async () => {
  const fixture = await createFixture();
  try {
    await withHeldBuild(fixture, (env) => runFixture(fixture, 'desktop', env), async () => {
      await assert.rejects(runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' }), /another desktop launch owns this workspace/u);
      await assert.rejects(execFile('make', ['-f', path.join(repositoryRoot, 'Makefile'), 'MACOS_CLANG_RUNTIME=', 'clean'], {
        cwd: fixture.root, timeout: TEST_TIMEOUT_MS,
      }), /another desktop launch owns this workspace/u);
    });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('a detached desktop leader clears its owner record after a clean exit', async () => {
  const fixture = await createFixture();
  try {
    const record = path.join(fixture.root, '.exec/dev-build-owner');
    await withHeldBuild(fixture, (env) => runDetachedDesktop(fixture, env), () => access(record));
    await assert.rejects(access(record), { code: 'ENOENT' });
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('a detached desktop leader retains its owner record while its group has a worker', async () => {
  const fixture = await createFixture();
  const descendant = path.join(fixture.root, 'worker-pid');
  try {
    const group = await runDetachedDesktop(fixture, { CURL_EXIT_CODE: '0', DEV_FIXTURE_DESCENDANT: descendant });
    const worker = (await readFile(descendant, 'utf8')).trim();
    const { stdout } = await execFile('ps', ['-p', worker, '-o', 'pgid='], { timeout: TEST_TIMEOUT_MS });
    assert.equal(Number(stdout.trim()), group, 'the fixture worker must still belong to the desktop group');
    const owner = await readFile(path.join(fixture.root, '.exec/dev-build-owner'), 'utf8');
    assert.equal(Number(owner.split('\t', 1)[0]), group);
  } finally {
    try {
      const pid = Number(await readFile(descendant, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error;
    } finally {
      await rm(fixture.root, { recursive: true, force: true });
    }
  }
});
