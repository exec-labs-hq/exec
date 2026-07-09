/**
 * Env loader tests: root `.env` discovery for development mode.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findRepoRoot, loadRepoDotenv } from '../src/env.js';

async function withTempRepo(run: (repo: string) => Promise<void>): Promise<void> {
  const repo = await mkdtemp(join(tmpdir(), 'vox-env-'));
  try {
    await mkdir(join(repo, 'packages/core'), { recursive: true });
    await writeFile(join(repo, 'Makefile'), 'help:\n\t@true\n');
    await writeFile(join(repo, 'packages/core/package.json'), '{"name":"voxy"}\n');
    await run(repo);
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
}

test('findRepoRoot walks upward to the root Makefile', async () => {
  await withTempRepo(async (repo) => {
    assert.equal(findRepoRoot(join(repo, 'packages/core')), repo);
  });
});

test('loadRepoDotenv reads root .env without overriding shell env', async () => {
  await withTempRepo(async (repo) => {
    const oldCwd = process.cwd();
    const oldEnv = process.env.VOX_ENV_TEST_VALUE;
    process.env.VOX_ENV_TEST_VALUE = 'shell';
    await writeFile(
      join(repo, '.env'),
      'VOX_ENV_TEST_VALUE=file\nVOX_ENV_TEST_ONLY=file-only\n',
    );
    try {
      process.chdir(join(repo, 'packages/core'));
      const loaded = loadRepoDotenv();
      assert.equal(loaded.VOX_ENV_TEST_VALUE, 'file');
      assert.equal(process.env.VOX_ENV_TEST_VALUE, 'shell');
      assert.equal(process.env.VOX_ENV_TEST_ONLY, 'file-only');
    } finally {
      process.chdir(oldCwd);
      if (oldEnv === undefined) delete process.env.VOX_ENV_TEST_VALUE;
      else process.env.VOX_ENV_TEST_VALUE = oldEnv;
      delete process.env.VOX_ENV_TEST_ONLY;
    }
  });
});
