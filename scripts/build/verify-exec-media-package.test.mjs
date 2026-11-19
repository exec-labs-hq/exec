import assert from 'node:assert/strict';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build, parseArguments as buildArguments } from './build-exec-media.mjs';
import { stageOptions } from './stage-exec-media.mjs';
import {
  packagePaths,
  parseArguments,
  signingIdentity,
  verifyMediaHelperMetadata,
  verifyPackagedExecMediaProbe,
} from './verify-exec-media-package.mjs';

test('release build requires a real signing identity', () => {
  assert.throws(() => buildArguments(['--output', '/tmp/exec-media.app']));
  assert.throws(() => buildArguments(['--output', '/tmp/exec-media.app', '--identity', '-']));
  assert.equal(buildArguments(['--output', '/tmp/exec-media.app', '--development']).development, true);
  assert.equal(
    buildArguments(['--output', '/tmp/exec-media.app', '--identity', 'Developer ID Application']).development,
    false,
  );
});

test('only supported target architectures and app bundles are accepted', () => {
  assert.throws(() => buildArguments(['--output', '/tmp/file', '--development']));
  assert.throws(() => buildArguments(['--output', '/tmp/helper.app', '--development', '--architecture', 'i386']));
  assert.throws(() => parseArguments(['--app', '/tmp/Exec.app']));
  assert.equal(parseArguments(['--app', '/tmp/Exec.app', '--architecture', 'arm64']).architecture, 'arm64');
});

test('stage options enforce release signing identity and default to Resources/exec-media.app', () => {
  const dev = stageOptions([], {});
  assert.equal(dev.development, true);
  assert.match(dev.output, /resources\/exec-media\.app$/);
  assert.throws(() => stageOptions(['--release'], {}), /signing identity/);
  assert.throws(() => stageOptions(['--release'], { APPLE_SIGNING_IDENTITY: '-' }), /signing identity/);
  assert.throws(() => stageOptions([], { EXEC_REQUIRE_SIGNING: '1' }), /signing identity/);
  const rel = stageOptions(['--release'], { APPLE_SIGNING_IDENTITY: 'Developer ID fixture' });
  assert.equal(rel.development, false);
  assert.equal(rel.identity, 'Developer ID fixture');
});

test('helper remains nested in the enclosing Console bundle', () => {
  const paths = packagePaths('/tmp/Exec.app');
  assert.equal(paths.helper, '/tmp/Exec.app/Contents/Resources/exec-media.app');
  assert.equal(paths.binary, '/tmp/Exec.app/Contents/Resources/exec-media.app/Contents/MacOS/exec-media');
  assert.equal(paths.daemon, '/tmp/Exec.app/Contents/MacOS/execd');
});

test('ad hoc absent team and wrong identifiers fail the release gate', () => {
  const expected = 'com.exec.app.exec-media';
  for (const value of [
    'Identifier=com.exec.app.exec-media\nSignature=adhoc\nTeamIdentifier=not set',
    'Identifier=other\nTeamIdentifier=ABCDEF1234',
    'Identifier=com.exec.app.exec-media',
  ]) {
    assert.throws(() => signingIdentity(value, expected));
  }
  assert.equal(
    signingIdentity('Identifier=com.exec.app.exec-media\nTeamIdentifier=ABCDEF1234', expected),
    'ABCDEF1234',
  );
});

test('built exec-media.app stays under 150 KB and passes sterile probe smoke', async (t) => {
  if (process.platform !== 'darwin') return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-media-pkg-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const appPath = path.join(dir, 'exec-media.app');
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64';

  await build({ output: appPath, architecture, development: true });
  const binaryPath = path.join(appPath, 'Contents/MacOS/exec-media');
  const plistPath = path.join(appPath, 'Contents/Info.plist');
  const meta = await stat(binaryPath);
  assert.ok(meta.size < 150 * 1024, `expected exec-media binary < 150 KB, got ${meta.size} bytes`);

  await verifyMediaHelperMetadata(plistPath);
  const probe = await verifyPackagedExecMediaProbe(binaryPath);
  assert.equal(probe.ok, true);
  assert.equal(probe.kind, 'image');
  assert.equal(probe.width, 1);
  assert.equal(probe.height, 1);
});
