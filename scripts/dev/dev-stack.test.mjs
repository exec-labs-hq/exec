import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceLauncher = path.join(repositoryRoot, 'scripts', 'dev', 'dev-stack.sh');
const TEST_TIMEOUT_MS = 5_000;

async function writeExecutable(pathname, source) {
  await writeFile(pathname, source);
  await chmod(pathname, 0o755);
}

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-dev-stack-'));
  const scripts = path.join(root, 'scripts', 'dev');
  const bin = path.join(root, 'bin');
  const launcher = path.join(scripts, 'dev-stack.sh');
  await Promise.all([
    mkdir(scripts, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(path.join(root, 'services', 'api'), { recursive: true }),
    mkdir(path.join(root, 'apps', 'desktop'), { recursive: true }),
  ]);
  await copyFile(sourceLauncher, launcher);
  await chmod(launcher, 0o755);
  await writeFile(path.join(root, '.env'), [
    'DATABASE_URL=postgres://exec:secret@127.0.0.1:5433/exec',
    'CLERK_SECRET_KEY=test-secret',
    'VITE_CLERK_PUBLISHABLE_KEY=pk_test_value',
    'EXEC_API_PORT=18080',
  ].join('\n'));
  await writeExecutable(path.join(bin, 'docker'), `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  info) exit 0 ;;
  inspect) printf '%s\\n' healthy ;;
  compose) printf '%s\\n' fake-postgres-container ;;
  *) exit 0 ;;
esac
`);
  await writeExecutable(path.join(bin, 'curl'), `#!/usr/bin/env bash
exit "\${CURL_EXIT_CODE:-1}"
`);
  await writeExecutable(path.join(bin, 'node'), `#!/usr/bin/env bash
printf 'node log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  await writeExecutable(path.join(bin, 'go'), `#!/usr/bin/env bash
printf 'go log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  await writeExecutable(path.join(bin, 'npm'), `#!/usr/bin/env bash
printf 'npm log=%s diagnostics=%s args=%s\\n' "\${EXEC_LOG_LEVEL:-}" "\${EXEC_DIAGNOSTIC_LEVEL:-}" "$*"
`);
  return { bin, launcher, root };
}

async function runFixture(fixture, mode, environment = {}) {
  return execFile('bash', [fixture.launcher, mode], {
    cwd: fixture.root,
    env: { ...process.env, ...environment, PATH: `${fixture.bin}:${process.env.PATH}` },
    timeout: TEST_TIMEOUT_MS,
  });
}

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
    assert.match(stdout, /npm log=debug diagnostics=debug args=run tauri dev/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

// `tauri dev` gives up waiting for the frontend server after 180 seconds, and beforeDevCommand starts it
// only after the runtime is staged. A cold build takes longer, so staging must finish before tauri starts.
test('Desktop mode stages the runtime before tauri starts its dev-server wait', async () => {
  const fixture = await createFixture();
  try {
    const { stdout } = await runFixture(fixture, 'desktop', { CURL_EXIT_CODE: '0' });
    const staged = stdout.indexOf('args=run prepare-execd-bundle');
    const started = stdout.indexOf('args=run tauri dev');
    assert.ok(staged !== -1, 'the runtime is never staged');
    assert.ok(staged < started, 'tauri dev starts before the runtime is staged');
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

test('dev mode prunes incremental build cache on exit', async () => {
  const fixture = await createFixture();
  try {
    await writeExecutable(path.join(fixture.bin, 'make'), `#!/usr/bin/env bash
printf 'make %s\\n' "$*"
`);
    await writeFile(path.join(fixture.root, 'Makefile'), 'all:\n');
    const { stdout } = await runFixture(fixture, 'dev');
    assert.match(stdout, /pruning incremental build cache/);
    assert.match(stdout, /make -C .* prune/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('dev mode runs full clean on exit when CLEAN_ON_EXIT=1', async () => {
  const fixture = await createFixture();
  try {
    await writeExecutable(path.join(fixture.bin, 'make'), `#!/usr/bin/env bash
printf 'make %s\\n' "$*"
`);
    await writeFile(path.join(fixture.root, 'Makefile'), 'all:\n');
    const { stdout } = await runFixture(fixture, 'dev', { CLEAN_ON_EXIT: '1' });
    assert.match(stdout, /cleaning all build artifacts/);
    assert.match(stdout, /make -C .* clean/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
