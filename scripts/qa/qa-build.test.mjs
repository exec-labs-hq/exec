import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { qaGroupAlive } from './qa-build.mjs';

test('an inaccessible QA process group is still live', () => {
  const deny = () => { throw Object.assign(new Error('permission denied'), { code: 'EPERM' }); };
  assert.equal(qaGroupAlive(123, deny), true);
});

const execute = promisify(execFile);
const source = fileURLToPath(new URL('../../', import.meta.url));
const qaTest = process.platform === 'darwin' ? test : test.skip;
const FIXTURE_TIMEOUT_MS = 30_000;

const preloadSource = `import { existsSync } from 'node:fs';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';

globalThis.fetch = async () => ({ ok: existsSync(process.env.QA_FIXTURE_READY) });
const execute = childProcess.execFile;
childProcess.execFile = (command, args, options, callback) => {
  if (command === 'lsof' || command === 'pgrep') {
    queueMicrotask(() => callback(Object.assign(new Error('No fixture processes match'), { code: 1 })));
    return;
  }
  return execute(command, args, options, callback);
};
const executeSync = childProcess.execFileSync;
childProcess.execFileSync = (command, args, options) =>
  command === 'ps' ? 'Fri Nov 20 11:22:33 2026\\n' : executeSync(command, args, options);
syncBuiltinESMExports();
`;

async function fixture(run) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'exec-qa-build-'));
  try {
    const desktop = path.join(root, 'apps/desktop');
    const tauri = path.join(desktop, 'src-tauri');
    const target = path.join(tauri, 'target/qa');
    const staged = path.join(tauri, 'binaries/qa');
    const bin = path.join(root, 'bin');
    const log = path.join(root, 'log.jsonl');
    const ready = path.join(root, 'ready');
    const external = path.join(root, 'caller-managed');
    const preload = path.join(root, 'preload.mjs');
    const scriptRoot = path.join(root, 'scripts');
    await Promise.all([target, staged, bin, external, path.join(desktop, 'node_modules/.bin')]
      .map((dir) => mkdir(dir, { recursive: true })));
    await cp(path.join(source, 'scripts/qa'), path.join(scriptRoot, 'qa'), {
      recursive: true, filter: (entry) => entry.endsWith('/qa') || /\/(?:start-qa|stop-qa|qa-build)\.mjs$/.test(entry),
    });
    await mkdir(path.join(scriptRoot, 'dev'));
    await cp(path.join(source, 'scripts/dev/stop-dev-supervisors.mjs'), path.join(scriptRoot, 'dev/stop-dev-supervisors.mjs'));
    for (const directory of [target, staged, path.dirname(target), path.dirname(staged), external]) {
      await writeFile(path.join(directory, 'sentinel'), 'keep unless QA-owned');
    }
    await writeFile(preload, preloadSource);
    const stub = (body) => `#!${process.execPath}\n${body}\n`;
    const record = `const args = process.argv.slice(2);
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(CARGO_|EXEC_)/.test(key)));
const fs = require('node:fs');
const leaseInherited = fs.fstatSync(3).isFile();
fs.appendFileSync(process.env.QA_FIXTURE_LOG, JSON.stringify({ args, env, leaseInherited }) + '\\n');`;
    await writeFile(path.join(bin, 'npm'), stub(`${record}
if (args[1] === 'dev') {
  require('node:fs').writeFileSync(process.env.QA_FIXTURE_READY, 'ready');
  setInterval(() => {}, 1000);
}`), { mode: 0o755 });
    await writeFile(path.join(desktop, 'node_modules/.bin/tauri'), stub(record), { mode: 0o755 });
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`,
      NODE_OPTIONS: `--import=${preload}`, QA_FIXTURE_READY: ready, QA_FIXTURE_LOG: log,
      CARGO_TARGET_DIR: external, CARGO_BUILD_TARGET_DIR: external, CARGO_BUILD_BUILD_DIR: external,
      EXEC_ENGINE_CARGO_TARGET_DIR: external, EXEC_SIDECAR_CARGO_TARGET_DIR: external,
      EXEC_DEV_QA_ATTACH: '1', CARGO_BUILD_TARGET: 'x86_64-apple-darwin',
      EXEC_LOCAL_SIGNING_IDENTITY: '',
    };
    const launch = (script) => execute(process.execPath, [path.join(scriptRoot, 'qa', `${script}.mjs`)],
      { cwd: root, env, timeout: FIXTURE_TIMEOUT_MS });
    await run({ target, staged, external, launch, log });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

qaTest('isolated QA warms its build, clears stopped owners, and pins Rust output', async () => {
  await fixture(async ({ target, launch, log }) => {
    await launch('start-qa');
    assert.equal(await readFile(path.join(target, 'sentinel'), 'utf8'), 'keep unless QA-owned');
    await assert.rejects(readFile(path.join(path.dirname(target), '.qa-build-groups')), { code: 'ENOENT' });
    const steps = (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
    const [frontend, preparation, app] = steps;
    assert.ok(steps.every((step) => step.leaseInherited));
    assert.deepEqual(frontend.args, ['run', 'dev', '--', '--host', '127.0.0.1', '--port', '5174', '--strictPort']);
    assert.deepEqual(preparation.args, ['run', 'prepare-execd-dev']);
    assert.ok(steps.every(({ args }) => !args.includes('prepare-execd-bundle')));
    assert.deepEqual(app.args, ['dev', '--config', 'src-tauri/tauri.qa.conf.json', '--no-watch']);
    for (const { env } of [preparation, app]) {
      for (const name of ['CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR',
        'EXEC_ENGINE_CARGO_TARGET_DIR', 'EXEC_SIDECAR_CARGO_TARGET_DIR']) {
        assert.equal(env[name], target, name);
      }
      assert.equal(env.EXEC_ISOLATED_QA, '1');
      assert.equal(env.EXEC_DEV_QA_ATTACH, undefined);
      assert.equal(env.CARGO_BUILD_TARGET, undefined);
      assert.equal(env.CARGO_INCREMENTAL, '0');
      assert.equal(env.EXEC_LOCAL_SIGNING_IDENTITY, 'Exec Local QA Code Signing');
    }
  });
});

qaTest('a recorded QA PID reused by another group does not block cleanup', async () => {
  await fixture(async ({ target, launch }) => {
    const owner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    await once(owner, 'spawn');
    try {
      await writeFile(path.join(path.dirname(target), '.qa-build-groups'), owner.pid + '\tThu Nov 19 11:22:33 2026\n');
      await launch('stop-qa');
      assert.equal(owner.exitCode, null);
      await assert.rejects(readFile(path.join(target, 'sentinel')), { code: 'ENOENT' });
    } finally {
      const exited = once(owner, 'exit', { signal: AbortSignal.timeout(FIXTURE_TIMEOUT_MS) });
      owner.kill();
      await exited;
    }
  });
});

qaTest('isolated QA stop removes only its generated builds and is repeatable', async () => {
  await fixture(async ({ target, staged, external, launch }) => {
    await launch('stop-qa');
    await launch('stop-qa');
    for (const directory of [target, staged]) {
      await assert.rejects(readFile(path.join(directory, 'sentinel')), { code: 'ENOENT' });
    }
    for (const directory of [path.dirname(target), path.dirname(staged), external]) {
      assert.equal(await readFile(path.join(directory, 'sentinel'), 'utf8'), 'keep unless QA-owned');
    }
  });
});

qaTest('isolated QA leaves its build untouched when a recorded process group is alive', async () => {
  await fixture(async ({ target, staged, launch }) => {
    const owner = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
    await once(owner, 'spawn');
    try {
      await writeFile(path.join(path.dirname(target), '.qa-build-groups'), `${owner.pid}\n`);
      await assert.rejects(launch('stop-qa'), { stderr: /QA build processes are still running/u });
      for (const directory of [target, staged]) {
        assert.equal(await readFile(path.join(directory, 'sentinel'), 'utf8'), 'keep unless QA-owned');
      }
    } finally {
      if (owner.exitCode === null && owner.signalCode === null) {
        const exited = once(owner, 'exit', { signal: AbortSignal.timeout(FIXTURE_TIMEOUT_MS) });
        owner.kill();
        await exited;
      }
    }
  });
});

qaTest('isolated QA refuses to clean through a symlinked staging directory', async () => {
  await fixture(async ({ target, staged, external, launch }) => {
    await rm(staged, { recursive: true });
    await symlink(external, staged, 'dir');
    await assert.rejects(launch('stop-qa'), { stderr: /Expected an ordinary QA build directory/u });
    for (const directory of [external, target]) {
      assert.equal(await readFile(path.join(directory, 'sentinel'), 'utf8'), 'keep unless QA-owned');
    }
  });
});
