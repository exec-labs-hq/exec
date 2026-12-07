import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';

const script = path.join(import.meta.dirname, 'build-oss-postgres.sh');
const run = (prefix) => spawnSync('bash', [script, prefix], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', TMPDIR: '/nonexistent' } });

// PostgreSQL's own check is a case-sensitive findstring, so the guard matches lowercase only.
test('a prefix containing postgres or pgsql is refused before anything is downloaded', () => {
  for (const prefix of ['/tmp/exec-oss-postgres.AbC123/install', '/tmp/pgsql-build/install', '/opt/my-postgres/install']) {
    const result = run(prefix);
    assert.equal(result.status, 1, prefix);
    assert.match(result.stderr, /must not contain 'postgres' or 'pgsql'/, prefix);
  }
});

test('the Makefile builds into a prefix the guard accepts', async () => {
  const { readFileSync } = await import('node:fs');
  const makefile = readFileSync(path.join(import.meta.dirname, '../../Makefile'), 'utf8');
  const template = /mktemp -d "\$\$\{TMPDIR:-\/tmp\}\/([^"]+)"/.exec(makefile.slice(makefile.indexOf('\ndesktop-app-oss:')))[1];
  assert.doesNotMatch(template, /postgres|pgsql/i);
});
