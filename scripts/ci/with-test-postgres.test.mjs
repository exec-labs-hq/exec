import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = fileURLToPath(new URL('../../', import.meta.url));

// Exercise the actual database lifecycle, including migrations and failure cleanup.
// The helper supplies its own socket and databases, never an existing local service.
for (const exitCode of [0, 17]) {
  test(`temporary PostgreSQL cleans up and preserves command exit ${exitCode}`, () => {
    const probe = `
      const { spawnSync } = require('node:child_process');
      const url = process.env.EXEC_TEST_DATABASE_URL;
      const migrationURL = process.env.EXEC_TEST_MIGRATION_DATABASE_URL;
      const query = spawnSync('psql', [url, '-Atc', "SELECT to_regclass('public.users')"], { encoding: 'utf8' });
      if (query.status !== 0 || query.stdout.trim() !== 'users') process.exit(99);
      if (url === migrationURL || url !== process.env.DATABASE_URL) process.exit(98);
      console.log(JSON.stringify({ socket: new URL(url).searchParams.get('host') }));
      process.exit(${exitCode});
    `;
    const result = spawnSync('bash', ['scripts/ci/with-test-postgres.sh', process.execPath, '-e', probe], {
      cwd: root, encoding: 'utf8', timeout: 180_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, exitCode, result.stderr);
    const { socket } = JSON.parse(result.stdout.trim().split('\n').at(-1));
    assert.match(socket, /^\/tmp\/exec-ci-postgres\./);
    assert.equal(existsSync(socket), false, 'the server and its files must be removed');
  });
}

test('TERM stops a stubborn command and removes its PostgreSQL cluster', async () => {
  const probe = `
    process.on('SIGTERM', () => console.log('command received TERM'));
    console.log(JSON.stringify({
      socket: new URL(process.env.DATABASE_URL).searchParams.get('host'), pid: process.pid,
    }));
    setInterval(() => {}, 1000);
    setTimeout(() => process.exit(0), 5000);
  `;
  const child = spawn('bash', ['scripts/ci/with-test-postgres.sh', process.execPath, '-e', probe], {
    cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let command;
  const deadline = setTimeout(() => child.kill('SIGKILL'), 180_000);
  try {
    const result = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        const line = stdout.split('\n').find((value) => value.startsWith('{') && value.endsWith('}'));
        if (line && !command) {
          command = JSON.parse(line);
          child.kill('SIGTERM');
        }
      });
      child.on('close', (code, signal) => resolve({ code, signal }));
    });
    assert.deepEqual(result, { code: 143, signal: null }, stderr);
    assert.ok(command, 'the command must start before cancellation');
    assert.match(stdout, /command received TERM/, 'cancellation must reach the running command');
    assert.equal(existsSync(command.socket), false, 'cancellation removes the database');
    assert.throws(() => process.kill(command.pid, 0), { code: 'ESRCH' });
  } finally {
    clearTimeout(deadline);
  }
});
