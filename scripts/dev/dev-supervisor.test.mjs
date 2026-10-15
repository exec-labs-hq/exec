import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  OutputMultiplexer,
  OutputTail,
  parseArguments,
  redactDevelopmentOutput,
  runForegroundDev,
} from './dev-supervisor.mjs';

const TEST_TIMEOUT_MS = 8_000;

async function writeExecutable(pathname, source) {
  await writeFile(pathname, source);
  await chmod(pathname, 0o755);
}

async function createFixture({ apiMode = 'serve', desktopMode = 'exit' } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-dev-supervisor-'));
  const scripts = path.join(root, 'scripts');
  const launcher = path.join(scripts, 'dev-stack.sh');
  await mkdir(scripts, { recursive: true });
  await writeFile(path.join(scripts, 'api.mjs'), `
console.log('api listening');
const interval = setInterval(() => {}, 1_000);
process.on('SIGTERM', () => {
  clearInterval(interval);
  process.exit(0);
});
`);
  await writeExecutable(launcher, `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  preflight)
    if [[ "\${TEST_PREFLIGHT_FAIL:-0}" == "1" ]]; then
      echo 'DATABASE_URL=postgres://exec:super-secret@127.0.0.1:5433/exec'
      echo 'token=super-secret-token'
      exit 42
    fi
    echo 'Postgres healthy'
    ;;
  api)
    if [[ "\${TEST_API_MODE:-serve}" == "fail" ]]; then
      echo 'OPENAI_API_KEY=sk-super-secret-value'
      exit 23
    fi
    exec node "$(dirname "$0")/api.mjs"
    ;;
  desktop)
    echo 'Desktop started'
    if [[ "\${TEST_DESKTOP_MODE:-exit}" == "fail" ]]; then
      echo 'password=desktop-secret'
      exit 17
    fi
    if [[ "\${TEST_DESKTOP_MODE:-exit}" == "orphan" ]]; then
      # Like tauri dev dying while its beforeDevCommand lives on: the child keeps the output pipes open.
      sleep 60 &
      echo "$!" > "\${TEST_ORPHAN_PID_FILE}"
      exit 17
    fi
    if [[ "\${TEST_DESKTOP_MODE:-exit}" == "hold" ]]; then
      trap 'exit 0' TERM
      while true; do sleep 1; done
    fi
    exit 0
    ;;
  *)
    exit 2
    ;;
esac
`);
  return { launcher, root, apiMode, desktopMode };
}

async function waitFor(predicate) {
  const deadline = Date.now() + TEST_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => { setTimeout(resolve, 10); });
  }
  throw new Error('timed out waiting for foreground supervisor state');
}

function captureOutput() {
  const lines = [];
  return {
    lines,
    write(label, message) {
      lines.push(`[${label}] ${message}`);
    },
  };
}

test('argument parsing accepts only a valid API port', () => {
  assert.deepEqual(parseArguments([]), { apiPort: 8080 });
  assert.deepEqual(parseArguments(['--api-port', '18080']), { apiPort: 18080 });
  assert.throws(() => parseArguments(['--api-port', '0']), /invalid API port/);
  assert.throws(() => parseArguments(['unexpected']), /usage/);
});

test('output multiplexer bounds and redacts every retained line', () => {
  const tail = new OutputTail();
  const output = [];
  const mux = new OutputMultiplexer({ label: 'api', tail, write: (_label, line) => output.push(line) });
  mux.append('password=never-print-this\n');
  mux.append(`x${'y'.repeat(10_000)}`);
  mux.flush();

  assert.equal(output.length, 2);
  assert.equal(output[0], 'password=[REDACTED]');
  assert.match(output[1], /\[truncated\]$/);
  assert.ok(Buffer.byteLength(output[1], 'utf8') <= 526);
  assert.deepEqual(tail.snapshot(), output);
  assert.equal(redactDevelopmentOutput('postgres://exec:secret@localhost/db'), 'postgres://[REDACTED]@localhost/db');
});

test('foreground development starts Desktop after API health then stops API when Desktop exits', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fixture = await createFixture();
  const output = captureOutput();
  try {
    const code = await runForegroundDev({
      root: fixture.root,
      launcher: fixture.launcher,
      apiPort: 18080,
      env: { ...process.env, TEST_API_MODE: fixture.apiMode, TEST_DESKTOP_MODE: fixture.desktopMode },
      write: output.write,
      healthProbeFn: async () => true,
    });

    assert.equal(code, 0);
    assert.ok(output.lines.findIndex((line) => line.includes('api listening')) < output.lines.findIndex((line) => line.includes('Desktop started')));
    assert.ok(output.lines.some((line) => line.includes('stopping api')));
    assert.ok(output.lines.some((line) => line.includes('Desktop exited; local stack stopped')));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('foreground development terminates after API startup failure without starting Desktop', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fixture = await createFixture({ apiMode: 'fail' });
  const output = captureOutput();
  try {
    const code = await runForegroundDev({
      root: fixture.root,
      launcher: fixture.launcher,
      apiPort: 18080,
      env: { ...process.env, TEST_API_MODE: fixture.apiMode },
      write: output.write,
      healthProbeFn: async () => false,
    });

    assert.equal(code, 23);
    assert.ok(output.lines.some((line) => line.includes('FAILED during waiting for API health')));
    assert.ok(output.lines.every((line) => !line.includes('sk-super-secret-value')));
    assert.ok(output.lines.every((line) => !line.includes('Desktop started')));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('foreground development reports a redacted preflight failure', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fixture = await createFixture();
  const output = captureOutput();
  try {
    const code = await runForegroundDev({
      root: fixture.root,
      launcher: fixture.launcher,
      apiPort: 18080,
      env: { ...process.env, TEST_PREFLIGHT_FAIL: '1' },
      write: output.write,
      healthProbeFn: async () => false,
    });

    assert.equal(code, 42);
    assert.ok(output.lines.some((line) => line.includes('FAILED during preflight')));
    assert.ok(output.lines.every((line) => !line.includes('super-secret')));
    assert.ok(output.lines.every((line) => !line.includes('super-secret-token')));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

test('a Desktop that exits while a descendant holds its output open is reported and its group is reaped', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fixture = await createFixture();
  const output = captureOutput();
  const pidFile = path.join(fixture.root, 'orphan.pid');
  try {
    const code = await runForegroundDev({
      root: fixture.root,
      launcher: fixture.launcher,
      apiPort: 18080,
      env: { ...process.env, TEST_DESKTOP_MODE: 'orphan', TEST_ORPHAN_PID_FILE: pidFile },
      write: output.write,
      healthProbeFn: async () => true,
    });

    assert.equal(code, 17);
    assert.ok(output.lines.some((line) => line.includes('FAILED during running: desktop')));
    const orphan = Number((await readFile(pidFile, 'utf8')).trim());
    await waitFor(() => !isAlive(orphan));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('Ctrl-C terminates both foreground service groups and preserves Postgres', { timeout: TEST_TIMEOUT_MS }, async () => {
  const fixture = await createFixture({ desktopMode: 'hold' });
  const output = captureOutput();
  const signals = new EventEmitter();
  try {
    const run = runForegroundDev({
      root: fixture.root,
      launcher: fixture.launcher,
      apiPort: 18080,
      env: { ...process.env, TEST_API_MODE: fixture.apiMode, TEST_DESKTOP_MODE: fixture.desktopMode },
      write: output.write,
      healthProbeFn: async () => true,
      signalSource: signals,
    });
    await waitFor(() => output.lines.some((line) => line.includes('Desktop started')));
    signals.emit('SIGINT');

    assert.equal(await run, 130);
    assert.ok(output.lines.some((line) => line.includes('stopping desktop')));
    assert.ok(output.lines.some((line) => line.includes('stopping api')));
    assert.ok(output.lines.some((line) => line.includes('received SIGINT; local stack stopped')));
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
