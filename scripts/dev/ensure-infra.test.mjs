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
const sourceScript = path.join(repositoryRoot, 'scripts', 'dev', 'ensure-infra.sh');
const boundedScript = path.join(repositoryRoot, 'scripts', 'dev', 'run-bounded.mjs');
const TEST_TIMEOUT_MS = 10_000;

async function writeExecutable(pathname, source) {
  await writeFile(pathname, source);
  await chmod(pathname, 0o755);
}

async function createFixture({ dockerScript = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-ensure-infra-'));
  const scripts = path.join(root, 'scripts', 'dev');
  const bin = path.join(root, 'bin');
  const launcher = path.join(scripts, 'ensure-infra.sh');

  await Promise.all([
    mkdir(scripts, { recursive: true }),
    mkdir(bin, { recursive: true }),
    mkdir(path.join(root, 'services', 'api'), { recursive: true }),
  ]);

  await copyFile(sourceScript, launcher);
  await chmod(launcher, 0o755);
  await copyFile(boundedScript, path.join(scripts, 'run-bounded.mjs'));

  await writeFile(path.join(root, '.env'), 'DATABASE_URL=postgres://exec:secret@127.0.0.1:5433/exec\n');

  if (dockerScript) {
    await writeExecutable(path.join(bin, 'docker'), dockerScript);
  }

  return { bin, launcher, root };
}

async function runFixture(fixture, args = [], environment = {}) {
  return execFile('bash', [fixture.launcher, ...args], {
    cwd: fixture.root,
    env: {
      ...process.env,
      ...environment,
      PATH: `${fixture.bin}:${process.env.PATH}`,
    },
    timeout: TEST_TIMEOUT_MS,
  });
}

test('ensure-infra reports healthy and exits 0 when container is already healthy', async () => {
  const fixture = await createFixture({
    dockerScript: `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  info) exit 0 ;;
  inspect)
    if [[ "\${3:-}" == "{{.Id}}" ]]; then
      printf '%s\\n' "fake-pg-cid"
      exit 0
    fi
    if [[ "\${3:-}" == "{{.State.Health.Status}}" ]]; then
      printf '%s\\n' "healthy"
      exit 0
    fi
    exit 0 ;;
  compose) exit 0 ;;
  *) exit 0 ;;
esac
`,
  });
  try {
    const { stdout } = await runFixture(fixture);
    assert.match(stdout, /already running and healthy/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('ensure-infra starts container when not running and waits for health', async () => {
  const fixture = await createFixture({
    dockerScript: `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  info) exit 0 ;;
  inspect)
    if [[ "\${3:-}" == "{{.Id}}" ]]; then
      exit 1
    fi
    if [[ "\${3:-}" == "{{.State.Health.Status}}" ]]; then
      printf '%s\\n' "healthy"
      exit 0
    fi
    exit 0 ;;
  compose)
    if [[ "\${*}" =~ "ps -q postgres" ]]; then
      printf '%s\\n' "fake-pg-cid"
      exit 0
    fi
    exit 0 ;;
  *) exit 0 ;;
esac
`,
  });
  try {
    const { stdout } = await runFixture(fixture);
    assert.match(stdout, /Postgres container/);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('ensure-infra --check-only exits 0 when container is healthy', async () => {
  const fixture = await createFixture({
    dockerScript: `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  info) exit 0 ;;
  inspect)
    if [[ "\${3:-}" == "{{.Id}}" ]]; then
      printf '%s\\n' "fake-pg-cid"
      exit 0
    fi
    if [[ "\${3:-}" == "{{.State.Health.Status}}" ]]; then
      printf '%s\\n' "healthy"
      exit 0
    fi
    exit 0 ;;
  compose)
    printf '%s\\n' "fake-pg-cid"
    exit 0 ;;
  *) exit 0 ;;
esac
`,
  });
  try {
    const result = await runFixture(fixture, ['--check-only']);
    assert.equal(result.stderr, '');
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('ensure-infra --check-only exits with error when daemon probe fails', async () => {
  const fixture = await createFixture({
    dockerScript: `#!/usr/bin/env bash
set -euo pipefail
case "\${1:-}" in
  info) exit 1 ;;
  *) exit 1 ;;
esac
`,
  });
  try {
    await assert.rejects(
      runFixture(fixture, ['--check-only']),
      (err) => {
        assert.match(err.stderr, /Docker daemon is not running/);
        return true;
      }
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('ensure-infra fails with code 127 when docker binary is missing', async () => {
  const fixture = await createFixture(); // No docker mock written
  try {
    await assert.rejects(
      execFile('bash', [fixture.launcher], {
        cwd: fixture.root,
        env: {
          ...process.env,
          PATH: `${fixture.bin}:/bin:/usr/bin`,
        },
        timeout: TEST_TIMEOUT_MS,
      }),
      (err) => {
        assert.equal(err.code, 127);
        assert.match(err.stderr, /docker is required/);
        return true;
      }
    );
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
