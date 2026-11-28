import assert from 'node:assert/strict';
import { execFile as execFileCallback } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  assertPathAbsent,
  packagePaths,
  parseArguments,
  parseCodesignDisplay,
  validateExecutableSigningPolicy,
  validateNodeEntitlements,
  verifyDaemonLifecycle,
  verifyPackagedNodeWasm,
  verifyStagedStudioRuntime,
} from './verify-execd-package.mjs';

const execFile = promisify(execFileCallback);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('package verification parses signing modes across local and release policies', () => {
  assert.deepEqual(
    parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'arm64', '--require-signature'], {}),
    {
      app: '/Applications/Exec.app',
      architecture: 'arm64',
      requireSignature: true,
      signingMode: 'local',
    },
  );
  assert.deepEqual(
    parseArguments(
      ['--app', '/Applications/Exec.app', '--architecture', 'arm64', '--require-signature'],
      { EXEC_REQUIRE_SIGNING: '1' },
    ),
    {
      app: '/Applications/Exec.app',
      architecture: 'arm64',
      requireSignature: true,
      signingMode: 'release',
    },
  );
  assert.deepEqual(
    parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'x86_64', '--signing-mode', 'release'], {}),
    {
      app: '/Applications/Exec.app',
      architecture: 'x86_64',
      requireSignature: true,
      signingMode: 'release',
    },
  );
  assert.throws(() => parseArguments(['--app', '/Applications/Exec.app']), /Specify --app/);
  assert.throws(
    () => parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'x64']),
    /Unsupported macOS architecture/,
  );
  assert.throws(
    () => parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'arm64', '--signing-mode', 'bogus']),
    /Unsupported --signing-mode/,
  );
});

test('package verification uses only the signed bundle locations', () => {
  const paths = packagePaths('/Applications/Exec.app', 'app-native');
  assert.deepEqual(paths.executables, [
    '/Applications/Exec.app/Contents/MacOS/app-native',
    '/Applications/Exec.app/Contents/MacOS/execd',
    '/Applications/Exec.app/Contents/MacOS/exec-mcp',
    '/Applications/Exec.app/Contents/MacOS/exec-memoryd',
    '/Applications/Exec.app/Contents/MacOS/exec-memory-ingest',
    '/Applications/Exec.app/Contents/Resources/exec-notify.app/Contents/MacOS/exec-notify',
    '/Applications/Exec.app/Contents/Resources/exec-media.app/Contents/MacOS/exec-media',
    '/Applications/Exec.app/Contents/Resources/exec-harness/node',
    '/Applications/Exec.app/Contents/Resources/exec-harness/engine/target/release/exec-audiod',
  ]);
  assert.equal(
    paths.harnessPackageManifest,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/package.json',
  );
  assert.equal(
    paths.harnessEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/harness-host/main.js',
  );
  assert.equal(
    paths.voiceInputEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/voice-input/main.js',
  );
  assert.equal(
    paths.checkExecUiEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/harness-host/mcp/checkExecUiCli.js',
  );
  assert.equal(
    paths.piExtensionEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/harness-host/packs/pi/mcp/extension.js',
  );
  assert.equal(
    paths.harnessDependencies,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/node_modules',
  );
  assert.equal(
    paths.studioHostEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/studio/host.mjs',
  );
  assert.equal(
    paths.notifyApp,
    '/Applications/Exec.app/Contents/Resources/exec-notify.app',
  );
  assert.equal(
    paths.mediaApp,
    '/Applications/Exec.app/Contents/Resources/exec-media.app',
  );
  assert.equal(
    paths.mediaBinary,
    '/Applications/Exec.app/Contents/Resources/exec-media.app/Contents/MacOS/exec-media',
  );
  assert.equal(
    paths.engine,
    '/Applications/Exec.app/Contents/Resources/exec-harness/engine/target/release/exec-audiod',
  );
  assert.throws(() => packagePaths('/Applications/Exec.app', '../execd'), /Invalid CFBundleExecutable/);
});

test('signing policy enforces Hardened Runtime, TeamIdentifier consistency, and Node JIT entitlements', () => {
  const localAdhocNode = parseCodesignDisplay([
    'Identifier=com.exec.app.node',
    'CodeDirectory v=20400 size=1024 flags=0x10002(adhoc,runtime) hashes=10+2 location=embedded',
    'Signature=adhoc',
    'TeamIdentifier=not set',
  ].join('\n'));
  assert.equal(localAdhocNode.hardenedRuntime, true);
  assert.equal(localAdhocNode.adhoc, true);
  assert.doesNotThrow(() => validateExecutableSigningPolicy(localAdhocNode, {
    expectedIdentifier: 'com.exec.app.node',
    mode: 'local',
    requireHardenedRuntime: true,
  }));
  assert.throws(() => validateExecutableSigningPolicy(localAdhocNode, {
    expectedIdentifier: 'com.exec.app.node',
    mode: 'release',
    requireHardenedRuntime: true,
  }), /non-adhoc/);

  const unhardenedNode = parseCodesignDisplay([
    'Identifier=com.exec.app.node',
    'CodeDirectory v=20400 size=1024 flags=0x2(adhoc) hashes=10+2 location=embedded',
    'Signature=adhoc',
  ].join('\n'));
  assert.throws(() => validateExecutableSigningPolicy(unhardenedNode, {
    expectedIdentifier: 'com.exec.app.node',
    mode: 'local',
    requireHardenedRuntime: true,
  }), /Hardened Runtime/);

  const releaseApp = parseCodesignDisplay([
    'Identifier=com.exec.app',
    'CodeDirectory v=20500 size=4096 flags=0x10000(runtime) hashes=40+7 location=embedded',
    'Authority=Developer ID Application: Exec Inc (ABCDE12345)',
    'Timestamp=17 Nov 2026 at 12:00:00 PM',
    'TeamIdentifier=ABCDE12345',
  ].join('\n'));
  assert.equal(
    validateExecutableSigningPolicy(releaseApp, {
      expectedIdentifier: 'com.exec.app',
      mode: 'release',
    }),
    'ABCDE12345',
  );
  assert.throws(() => validateExecutableSigningPolicy(releaseApp, {
    expectedIdentifier: 'com.exec.app',
    mode: 'release',
    expectedTeam: 'OTHER99999',
  }), /TeamIdentifier mismatch/);

  const validEntitlements = {
    'com.apple.security.cs.allow-jit': true,
    'com.apple.security.cs.allow-unsigned-executable-memory': true,
    'com.apple.security.cs.disable-library-validation': true,
  };
  assert.doesNotThrow(() => validateNodeEntitlements(validEntitlements, 'local'));
  assert.doesNotThrow(() => validateNodeEntitlements(validEntitlements, 'release'));
  assert.throws(
    () => validateNodeEntitlements({ 'com.apple.security.cs.allow-jit': true }, 'local'),
    /allow-unsigned-executable-memory/,
  );
  assert.throws(
    () => validateNodeEntitlements({ ...validEntitlements, 'com.apple.security.get-task-allow': true }, 'release'),
    /get-task-allow/,
  );
});

test('Hardened Runtime signed Node executes WASM and Studio CanvasKit export in sterile cwd', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-studio-smoke-test-'));
  const nodeCopy = path.join(root, 'node');
  const studioOut = path.join(root, 'studio');
  const entitlements = path.join(repositoryRoot, 'apps/desktop/src-tauri/entitlements/node.plist');
  try {
    await copyFile(process.execPath, nodeCopy);
    await chmod(nodeCopy, 0o755);
    // A shared-library Node (Homebrew) loads @rpath/libnode.*.dylib, which must travel with the copy.
    const { stdout: links } = await execFile('/usr/bin/otool', ['-L', process.execPath]);
    for (const [, name] of links.matchAll(/@rpath\/(libnode\.[^\s]+\.dylib)/g)) {
      const library = path.join(root, name);
      await copyFile(path.join(path.dirname(process.execPath), '..', 'lib', name), library);
      await execFile('/usr/bin/codesign', ['--force', '--sign', '-', library]);
    }
    await execFile('/usr/bin/codesign', [
      '--force',
      '--options', 'runtime',
      '--identifier', 'com.exec.app.node',
      '--entitlements', entitlements,
      '--sign', '-',
      nodeCopy,
    ]);
    await execFile(
      process.execPath,
      [path.join(repositoryRoot, 'packages/studio/packages/host/scripts/bundle.mjs'), '--out-dir', studioOut],
      { cwd: repositoryRoot },
    );
    const paths = {
      node: nodeCopy,
      studioHostEntrypoint: path.join(studioOut, 'host.mjs'),
    };
    await verifyPackagedNodeWasm(paths, 15_000);
    await verifyStagedStudioRuntime(paths, 15_000, 5_000);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('daemon lifecycle launches, waits for readiness, and terminates an unsigned fixture', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'execd-package-test-'));
  const daemon = path.join(root, 'execd');
  try {
    await writeFile(daemon, `#!${process.execPath}
setInterval(() => {}, 1_000);
process.on('SIGTERM', () => process.exit(0));
`);
    await chmod(daemon, 0o755);

    await verifyDaemonLifecycle(daemon, {
      waitForReady: async (socketPath, child) => {
        assert.match(socketPath, /execd\.sock$/);
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.equal(child.exitCode, null);
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('assertPathAbsent rejects packaged core/node_modules when present and passes when absent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'execd-absent-test-'));
  const nodeModules = path.join(root, 'node_modules');
  try {
    await assert.doesNotThrow(() => assertPathAbsent(nodeModules, 'Contents/Resources/exec-harness/core/node_modules'));
    await mkdir(nodeModules);
    await assert.rejects(
      () => assertPathAbsent(nodeModules, 'Contents/Resources/exec-harness/core/node_modules'),
      /Contents\/Resources\/exec-harness\/core\/node_modules/,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
