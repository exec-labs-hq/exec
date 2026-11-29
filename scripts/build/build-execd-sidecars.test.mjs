import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import test from 'node:test';
import path from 'node:path';

import {
  MACOS_TARGETS,
  SIDECAR_NAMES,
  parseStageArguments,
  repositoryRoot,
  stagePlan,
  buildAndStage,
  releaseSigning,
} from './build-execd-sidecars.mjs';

test('the sidecar staging CLI accepts only explicit macOS build selections', () => {
  assert.deepEqual(parseStageArguments(['--host']), { targets: [], useHost: true });
  assert.deepEqual(parseStageArguments(['--target', MACOS_TARGETS[0]]), {
    targets: [MACOS_TARGETS[0]],
    useHost: false,
  });
  assert.deepEqual(parseStageArguments(['--all-macos']), {
    targets: [...MACOS_TARGETS],
    useHost: false,
  });
  assert.deepEqual(parseStageArguments(['--host', '--output-dir', '/isolated/binaries']), {
    targets: [],
    useHost: true,
    outputDirectory: '/isolated/binaries',
  });
  assert.throws(() => parseStageArguments([]), /Specify --host/);
  assert.throws(() => parseStageArguments(['--target', 'linux']), /Unsupported macOS target/);
  assert.throws(() => parseStageArguments(['--host', '--target', MACOS_TARGETS[0]]), /not both/);
  assert.throws(() => parseStageArguments(['--host', '--output-dir', 'relative/dir']), /absolute/);
});

test('isolated outputDirectory stages sidecars outside workspace binaries', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-sidecar-isolated-'));
  const outputDirectory = path.join(root, 'isolated-binaries');
  try {
    const plan = stagePlan([MACOS_TARGETS[0]], root, false, {}, outputDirectory);
    for (const entry of plan) {
      assert.equal(path.dirname(entry.destination), outputDirectory);
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `isolated ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    await buildAndStage([MACOS_TARGETS[0]], {
      root,
      outputDirectory,
      environment: {},
      run: async () => ({ stdout: '', stderr: '' }),
    });
    for (const entry of plan) {
      assert.equal(await readFile(entry.destination, 'utf8'), `isolated ${entry.name}`);
    }
    await assert.rejects(stat(path.join(root, 'apps/desktop/src-tauri/binaries')), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('every staged input has Tauri target-suffixed external-binary name', () => {
  const plan = stagePlan(MACOS_TARGETS, '/workspace');
  assert.equal(plan.length, MACOS_TARGETS.length * SIDECAR_NAMES.length);
  for (const entry of plan) {
    assert.equal(path.basename(entry.destination), `${entry.name}-${entry.target}`);
    assert.match(entry.source, new RegExp(`/target/${entry.target}/release/${entry.name}$`));
  }
});

test('Tauri declares every staged executable input', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.deepEqual(config.bundle.externalBin, [
    'binaries/execd',
    'binaries/exec-mcp',
    'binaries/exec-memoryd',
    'binaries/exec-memory-ingest',
  ]);
});

test('each Tauri native rebuild prepares the executables launched beside the app', async () => {
  const pathname = path.join(repositoryRoot, 'apps', 'desktop', 'src-tauri', 'tauri.conf.json');
  const config = JSON.parse(await readFile(pathname, 'utf8'));
  assert.equal(config.build.runner, '../../../scripts/build/desktop-cargo-runner.sh');
});

test('unchanged executables are not restaged and cannot trigger repeated native reloads', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-staging-'));
  try {
    const plan = stagePlan([MACOS_TARGETS[0]], root);
    for (const entry of plan) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `fresh ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const options = { root, environment: {}, run: async (command, args) => {
      assert.equal(command, 'cargo');
      assert.deepEqual(args.slice(0, 3), ['build', '--config', 'profile.release.package.exec-daemon.opt-level="z"']);
      assert.equal(args[args.indexOf('--target-dir') + 1], path.join(root, 'apps/desktop/src-tauri/target'));
      return { stdout: '' };
    } };
    await buildAndStage([MACOS_TARGETS[0]], options);
    for (const entry of plan) await utimes(entry.destination, 1, 1);
    await buildAndStage([MACOS_TARGETS[0]], options);
    for (const entry of plan) assert.equal((await stat(entry.destination)).mtimeMs, 1000);
    await writeFile(plan[0].source, 'updated daemon');
    await buildAndStage([MACOS_TARGETS[0]], options);
    assert.equal(await readFile(plan[0].destination, 'utf8'), 'updated daemon');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('release sidecars require real signing and development is explicit', () => {
  assert.equal(releaseSigning({}), null);
  assert.throws(() => releaseSigning({EXEC_REQUIRE_SIGNING: '1'}), /signing identity/);
  assert.throws(() => releaseSigning({EXEC_REQUIRE_SIGNING: '1', APPLE_SIGNING_IDENTITY: '-'}), /signing identity/);
  assert.equal(releaseSigning({EXEC_REQUIRE_SIGNING: '1', APPLE_SIGNING_IDENTITY: 'Developer ID Application: Example'}), 'Developer ID Application: Example');
});

test('local development signs execd with the selected stable identity', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-local-signing-'));
  try {
    const plan = stagePlan([MACOS_TARGETS[0]], root);
    for (const entry of plan) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `binary ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const calls = [];
    await buildAndStage([MACOS_TARGETS[0]], {
      root,
      environment: { EXEC_LOCAL_SIGNING_IDENTITY: 'Exec Local Dev Code Signing' },
      run: async (command, args) => {
        calls.push({ command, args });
        return { stdout: '', stderr: '' };
      },
    });
    const signing = calls.filter(({ command, args }) =>
      command === '/usr/bin/codesign' && args.includes('--sign'));
    assert.equal(signing.length, 1);
    assert.ok(signing[0].args.includes('Exec Local Dev Code Signing'));
    assert.ok(signing[0].args.includes('com.exec.app.execd'));
    assert.ok(!signing[0].args.includes('--timestamp'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

for (const [localIdentity, authority] of [
  ['Exec Local Dev Code Signing', 'Authority=Exec Local Dev Code Signing'],
  ['-', 'Signature=adhoc'],
]) {
  test(`unchanged daemon does not request another signing operation with ${localIdentity}`, async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'exec-signing-cache-'));
    try {
      for (const entry of stagePlan([MACOS_TARGETS[0]], root)) {
        await mkdir(path.dirname(entry.source), { recursive: true });
        await writeFile(entry.source, `binary ${entry.name}`);
        await chmod(entry.source, 0o755);
      }
      let signed = false;
      let signingCalls = 0;
      const options = {
        root,
        environment: { EXEC_LOCAL_SIGNING_IDENTITY: localIdentity },
        run: async (command, args) => {
          if (command === '/usr/bin/codesign' && args.includes('--display')) {
            if (!signed) throw new Error('unsigned');
            return { stdout: '', stderr:
              `Identifier=com.exec.app.execd\n${authority}\n` };
          }
          if (command === '/usr/bin/codesign' && args.includes('--sign')) {
            signed = true;
            signingCalls += 1;
          }
          return { stdout: '', stderr: '' };
        },
      };
      await buildAndStage([MACOS_TARGETS[0]], options);
      await buildAndStage([MACOS_TARGETS[0]], options);
      assert.equal(signingCalls, 1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test('local signing does not accidentally invoke release timestamp signing', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-local-overrides-release-'));
  try {
    for (const entry of stagePlan([MACOS_TARGETS[0]], root)) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `binary ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const signing = [];
    await buildAndStage([MACOS_TARGETS[0]], {
      root,
      environment: { APPLE_SIGNING_IDENTITY: 'Release Identity',
        EXEC_LOCAL_SIGNING_IDENTITY: 'Exec Local QA Code Signing' },
      run: async (command, args) => {
        if (command === '/usr/bin/codesign' && args.includes('--sign')) signing.push(args);
        return { stdout: '', stderr: '' };
      },
    });
    assert.equal(signing.length, 1);
    assert.ok(signing[0].includes('Exec Local QA Code Signing'));
    assert.ok(!signing[0].includes('--timestamp'));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('isolated QA builds and stages sidecars outside the development paths', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-qa-stage-'));
  try {
    const qaPlan = stagePlan([MACOS_TARGETS[0]], root, true);
    for (const entry of qaPlan) {
      await mkdir(path.dirname(entry.source), { recursive: true });
      await writeFile(entry.source, `qa ${entry.name}`);
      await chmod(entry.source, 0o755);
    }
    const builds = [];
    const staged = await buildAndStage([MACOS_TARGETS[0]], {
      root,
      environment: { EXEC_ISOLATED_QA: '1' },
      run: async (command, args) => {
        if (command === 'cargo') builds.push(args);
        return { stdout: '', stderr: '' };
      },
    });
    assert.ok(builds[0].includes(path.join(root, 'apps/desktop/src-tauri/target/qa')));
    assert.ok(staged.every(({ destination }) => destination.includes('/binaries/qa/')));
    const config = JSON.parse(await readFile(path.join(repositoryRoot,
      'apps/desktop/src-tauri/tauri.qa.conf.json'), 'utf8'));
    assert.deepEqual(config.bundle.externalBin,
      SIDECAR_NAMES.map((name) => `binaries/qa/${name}`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
