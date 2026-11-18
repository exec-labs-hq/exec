import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  REQUIRED_CORE_BUNDLED_ENTRYPOINTS,
  stageHarnessRuntime,
  targetForArchitecture,
} from './stage-execd-harness-runtime.mjs';
import { stageStudioRuntime } from './stage-studio-runtime.mjs';

const assets = [
  'host.mjs', 'realm.js', 'package.json',
  'fonts/Inter-Regular.ttf', 'fonts/Inter-Medium.ttf',
  'fonts/Inter-SemiBold.ttf', 'fonts/Inter-Bold.ttf',
  'fonts/Inter-ExtraBold.ttf', 'fonts/NotoNaskhArabic-Regular.ttf',
  'node_modules/canvaskit-wasm/package.json',
  'node_modules/canvaskit-wasm/LICENSE',
  'node_modules/canvaskit-wasm/bin/full/canvaskit.js',
  'node_modules/canvaskit-wasm/bin/full/canvaskit.wasm',
];

async function file(root, relative, value, executable = false) {
  const filename = path.join(root, relative);
  await mkdir(path.dirname(filename), { recursive: true });
  await writeFile(filename, value);
  if (executable) await chmod(filename, 0o755);
  return filename;
}

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-studio-stage-'));
  const target = targetForArchitecture();
  await file(root, 'packages/core/package.json', '{"name":"stage-fixture","version":"1.0.0","private":true}');
  for (const entry of REQUIRED_CORE_BUNDLED_ENTRYPOINTS) {
    await file(root, `packages/core/dist/${entry}`, 'export {};');
  }
  await file(root, 'packages/engine/target/' + target + '/release/exec-audiod', 'fixture engine', true);
  const runtimePath = await file(root, 'fixture-node', 'fixture runtime', true);
  for (const asset of assets) await file(root, 'packages/studio/dist/' + asset, asset);
  await file(root, 'packages/studio/dist/node_modules/canvaskit-wasm/bin/canvaskit.wasm', 'unshipped browser wasm');
  await file(root, 'packages/studio/dist/unshipped-debug.txt', 'development data');
  const commands = [];
  const architecture = target === 'aarch64-apple-darwin' ? 'arm64' : 'x86_64';
  return { root, target, runtimePath, commands, runCommand: async (command, args, cwd) => {
    commands.push({ command, args, cwd });
    // The fixture runtime is not a real Mach-O, so answer the architecture probe for the packaged target.
    return command === '/usr/bin/lipo' ? { stdout: `${architecture}
` } : { stdout: '' };
  } };
}

test('target-matched runtime staging includes the complete Studio runtime', async () => {
  const f = await fixture();
  try {
    const destination = await stageHarnessRuntime(f.target, f);
    for (const asset of assets) {
      assert.equal(await readFile(path.join(destination, 'studio', asset), 'utf8'), asset);
    }
    await assert.rejects(
      readFile(path.join(destination, 'studio/node_modules/canvaskit-wasm/bin/canvaskit.wasm')),
      { code: 'ENOENT' },
    );
    await assert.rejects(readFile(path.join(destination, 'studio/unshipped-debug.txt')), { code: 'ENOENT' });
    assert.ok(f.commands.some(({ command, args }) => command === 'npm'
      && args.join('|') === ['--prefix', path.join(f.root, 'packages/studio'), 'run', 'bundle:host'].join('|')));
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('an incomplete Studio build cannot replace the previous complete resource tree', async () => {
  const f = await fixture();
  try {
    const destination = path.join(f.root, 'apps/desktop/src-tauri/resources/exec-harness');
    await file(destination, 'previous.txt', 'previous complete runtime');
    await rm(path.join(f.root, 'packages/studio/dist/realm.js'));
    await assert.rejects(stageHarnessRuntime(f.target, f), /ENOENT|Studio/);
    assert.equal(await readFile(path.join(destination, 'previous.txt'), 'utf8'), 'previous complete runtime');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('Studio staging refuses a symbolic file or directory before publication', async () => {
  for (const relative of ['host.mjs', 'fonts']) {
    const f = await fixture();
    try {
      const source = path.join(f.root, 'packages/studio/dist', relative);
      const foreign = path.join(f.root, 'foreign');
      await rm(source, { recursive: true });
      if (relative === 'fonts') await mkdir(foreign);
      else await writeFile(foreign, 'foreign host');
      await symlink(foreign, source);
      const destination = await mkdtemp(path.join(f.root, 'stage-'));
      await assert.rejects(stageStudioRuntime(f.root, destination), /regular files/);
    } finally { await rm(f.root, { recursive: true, force: true }); }
  }
});

test('Studio staging refuses an existing destination without changing its files', async () => {
  const f = await fixture();
  try {
    const destination = await mkdtemp(path.join(f.root, 'stage-'));
    await file(destination, 'studio/keep.txt', 'retain me');
    await assert.rejects(stageStudioRuntime(f.root, destination), { code: 'EEXIST' });
    assert.equal(await readFile(path.join(destination, 'studio/keep.txt'), 'utf8'), 'retain me');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
