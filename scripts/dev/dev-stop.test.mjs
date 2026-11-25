import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const sourceMakefile = path.join(repositoryRoot, 'Makefile');
const TEST_TIMEOUT_MS = 30_000;

async function writeExecutable(pathname, source) {
  await writeFile(pathname, source);
  await chmod(pathname, 0o755);
}

async function createFixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-dev-stop-'));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'events.log');
  await Promise.all([
    mkdir(bin, { recursive: true }),
    mkdir(path.join(root, 'scripts', 'dev'), { recursive: true }),
    mkdir(path.join(root, 'services', 'api'), { recursive: true }),
  ]);
  await writeFile(path.join(root, 'scripts', 'dev', 'stop-dev-supervisors.mjs'), '');
  await writeExecutable(path.join(bin, 'node'), `#!/bin/sh
printf 'supervisors\\n' >> "$STOP_TEST_LOG"
exit "\${STOP_HELPER_EXIT_CODE:-0}"
`);
  await writeExecutable(path.join(bin, 'docker'), `#!/bin/sh
printf 'docker %s\\n' "$*" >> "$STOP_TEST_LOG"
case "\${1:-}" in
  info) exit 0 ;;
  *) exit 0 ;;
esac
`);
  return { bin, log, root };
}

test('make stop gracefully stops foreground supervisors before Docker teardown', async () => {
  const fixture = await createFixture();
  try {
    await execFile('make', ['-f', sourceMakefile, 'MACOS_CLANG_RUNTIME=', 'stop'], {
      cwd: fixture.root,
      env: {
        ...process.env,
        PATH: `${fixture.bin}:${process.env.PATH}`,
        STOP_TEST_LOG: fixture.log,
      },
      timeout: TEST_TIMEOUT_MS,
    });

    const events = (await readFile(fixture.log, 'utf8')).trim().split('\n');
    assert.equal(events[0], 'supervisors');
    assert.equal(events[1], 'docker info');
    assert.equal(events[2], 'docker compose down --remove-orphans --rmi local');
    assert.equal(events[3], 'docker image rm exec-api:local');
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});

test('make stop leaves Docker running when supervisor shutdown fails', async () => {
  const fixture = await createFixture();
  try {
    await assert.rejects(execFile('make', ['-f', sourceMakefile, 'MACOS_CLANG_RUNTIME=', 'stop'], {
      cwd: fixture.root,
      env: {
        ...process.env,
        PATH: `${fixture.bin}:${process.env.PATH}`,
        STOP_HELPER_EXIT_CODE: '42',
        STOP_TEST_LOG: fixture.log,
      },
      timeout: TEST_TIMEOUT_MS,
    }));

    const events = (await readFile(fixture.log, 'utf8')).trim().split('\n');
    assert.deepEqual(events, ['supervisors']);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
