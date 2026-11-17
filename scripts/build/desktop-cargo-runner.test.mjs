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
      ['uname', 'printf "Darwin\\n"'],
      ['security', 'if [[ "${QA_SIGNING_IDENTITIES:-available}" == "missing" ]]; then\n  printf "0 valid identities found\\n"\nelse\n  printf \'1) 0123456789 "Exec Local Dev Code Signing"\\n2) 0123456789 "Exec Local QA Code Signing"\\n\'\nfi'],
      ['node', 'printf "%s\\n" "$*" >> "$QA_STEPS"\nprintf "fresh" > "$QA_STAGE"\nif [[ "$1" == */bundle.mjs ]]; then exit "${QA_STUDIO_STAGE_EXIT:-0}"; fi\nexit "${QA_STAGE_EXIT:-0}"'],
      ['cargo', 'printf "%s\\n" "$@" > "$QA_ARGS"\nprintf "%s" "$$" > "$QA_PID"\nprintf "%s" "${CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER:-}" > "$QA_RUNNER"\nprintf "%s" "${EXEC_LOCAL_SIGNING_IDENTITY:-}" > "$QA_IDENTITY"'],
    ]) {
      const file = path.join(bin, name);
      await writeFile(file, `#!/bin/bash\n${body}\n`);
      await chmod(file, 0o755);
    }
    await work({
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`,
        EXEC_LOCAL_SIGNING_IDENTITY: '', EXEC_ISOLATED_QA: '',
        QA_STEPS: path.join(root, 'steps'), QA_STAGE: path.join(root, 'stage'), QA_ARGS: path.join(root, 'args'),
        QA_PID: path.join(root, 'pid'), QA_RUNNER: path.join(root, 'runner'),
        QA_IDENTITY: path.join(root, 'identity') },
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

test('development Cargo runs use a stable signing runner for the native app', async () => {
  await fixture(async ({ env }) => {
    await execute(runner, ['run'], { env });
    assert.match(await readFile(env.QA_RUNNER, 'utf8'), /desktop-signed-runner\.sh$/);
    assert.equal(await readFile(env.QA_IDENTITY, 'utf8'), 'Exec Local Dev Code Signing');
  });
});

test('isolated QA selects its own signing identity', async () => {
  await fixture(async ({ env }) => {
    await execute(runner, ['run'], { env: { ...env, EXEC_ISOLATED_QA: '1' } });
    assert.equal(await readFile(env.QA_IDENTITY, 'utf8'), 'Exec Local QA Code Signing');
  });
});

test('development starts without a locally installed signing certificate', async () => {
  await fixture(async ({ env }) => {
    await execute(runner, ['run'], { env: { ...env, QA_SIGNING_IDENTITIES: 'missing' } });
    assert.equal(await readFile(env.QA_STAGE, 'utf8'), 'fresh');
    assert.equal(await readFile(env.QA_IDENTITY, 'utf8'), '-');
    assert.match(await readFile(env.QA_RUNNER, 'utf8'), /desktop-signed-runner\.sh$/);
  });
});

test('an explicitly configured signing identity remains authoritative', async () => {
  await fixture(async ({ env }) => {
    await execute(runner, ['run'], { env: { ...env,
      EXEC_LOCAL_SIGNING_IDENTITY: 'Configured development certificate',
      QA_SIGNING_IDENTITIES: 'missing' } });
    assert.equal(await readFile(env.QA_IDENTITY, 'utf8'), 'Configured development certificate');
  });
});


test('every native reload refreshes Studio before the app enters its readiness window', async () => {
  await fixture(async ({ env }) => {
    await execute(runner, ['run'], { env });
    const steps = (await readFile(env.QA_STEPS, 'utf8')).trim().split('\n');
    assert.equal(steps.length, 2);
    assert.match(steps[0], /build-execd-sidecars\.mjs --host$/);
    assert.match(steps[1], /packages\/studio\/packages\/host\/scripts\/bundle\.mjs$/);
  });
});

test('a failed Studio preparation never reloads native code with stale assets', async () => {
  await fixture(async ({ env }) => {
    await assert.rejects(execute(runner, ['run'], {
      env: { ...env, QA_STUDIO_STAGE_EXIT: '9' },
    }), { code: 9 });
    await assert.rejects(readFile(env.QA_ARGS), { code: 'ENOENT' });
  });
});
