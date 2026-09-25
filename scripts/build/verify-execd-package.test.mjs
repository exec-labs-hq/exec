import assert from 'node:assert/strict';
import test from 'node:test';

import { packagePaths, parseArguments } from './verify-execd-package.mjs';

test('package verification requires an app and one supported architecture', () => {
  assert.deepEqual(
    parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'arm64', '--require-signature']),
    { app: '/Applications/Exec.app', architecture: 'arm64', requireSignature: true },
  );
  assert.throws(() => parseArguments(['--app', '/Applications/Exec.app']), /Specify --app/);
  assert.throws(
    () => parseArguments(['--app', '/Applications/Exec.app', '--architecture', 'x64']),
    /Unsupported macOS architecture/,
  );
});

test('package verification uses only the signed bundle locations', () => {
  const paths = packagePaths('/Applications/Exec.app', 'app-native');
  assert.deepEqual(paths.executables, [
    '/Applications/Exec.app/Contents/MacOS/app-native',
    '/Applications/Exec.app/Contents/MacOS/execd',
    '/Applications/Exec.app/Contents/MacOS/execctl',
    '/Applications/Exec.app/Contents/MacOS/exec-browser-mcp',
    '/Applications/Exec.app/Contents/Resources/exec-harness/node',
  ]);
  assert.equal(
    paths.harnessEntrypoint,
    '/Applications/Exec.app/Contents/Resources/exec-harness/core/dist/harness-host/main.js',
  );
  assert.throws(() => packagePaths('/Applications/Exec.app', '../execd'), /Invalid CFBundleExecutable/);
});
