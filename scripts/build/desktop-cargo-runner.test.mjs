import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { repositoryRoot } from './build-execd-sidecars.mjs';

const execute = promisify(execFile);
const runner = path.join(repositoryRoot, 'scripts/build/desktop-cargo-runner.sh');

async function fixture(work) {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-runner-'));
  try {
    const bin = path.join(root, 'bin');
    await mkdir(bin);
    // Exercise the executable wrapper with the real arguments used by Tauri.
    for (const [name, body] of [
      ['node', 'printf "fresh" > "$QA_STAGE"\nexit "${QA_STAGE_EXIT:-0}"'],
      ['cargo', 'printf "%s\\n" "$@" > "$QA_ARGS"\nprintf "%s" "$$" > "$QA_PID"'],
    ]) {
      const file = path.join(bin, name);
      await writeFile(file, `#!/bin/bash\n${body}\n`);
      await chmod(file, 0o755);
    }
    await work({
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
        QA_STAGE: path.join(root, 'stage'), QA_ARGS: path.join(root, 'args'),
        QA_PID: path.join(root, 'pid') },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('a native reload stages binaries and execs Cargo with its original PID and args', async () => {
  await fixture(async ({ env }) => {
    const args = ['run', '--no-default-features', '--color', 'always', '--', 'an app argument'];
    const child = execFile(runner, args, { env });
    await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code) => code === 0 ? resolve() : reject(new Error(`exit ${code}`)));
    });
    assert.equal(await readFile(env.QA_STAGE, 'utf8'), 'fresh');
    assert.equal(await readFile(env.QA_ARGS, 'utf8'), `${args.join('\n')}\n`);
    assert.equal(Number(await readFile(env.QA_PID, 'utf8')), child.pid);
  });
});

test('failed staging cannot launch Cargo with an outdated daemon', async () => {
  await fixture(async ({ env }) => {
    await assert.rejects(execute(runner, ['run'], { env: { ...env, QA_STAGE_EXIT: '7' } }), { code: 7 });
    await assert.rejects(readFile(env.QA_ARGS), { code: 'ENOENT' });
  });
});

test('release packaging keeps its existing preparation and Cargo arguments unchanged', async () => {
  await fixture(async ({ env }) => {
    const args = ['build', '--release', '--target', 'x86_64-apple-darwin'];
    await execute(runner, args, { env });
    await assert.rejects(readFile(env.QA_STAGE), { code: 'ENOENT' });
    assert.equal(await readFile(env.QA_ARGS, 'utf8'), `${args.join('\n')}\n`);
  });
});
