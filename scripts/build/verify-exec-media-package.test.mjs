import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { build, EXEC_MEDIA_BUILD_TIMEOUT_MS, parseArguments as buildArguments } from './build-exec-media.mjs';
import { stageOptions } from './stage-exec-media.mjs';
import {
  assertLegacyMediaHelperAbsent,
  MAX_MEDIA_LOGICAL_BYTES,
  packagePaths,
  parseArguments,
  signingIdentity,
  verifyMediaHelperMetadata,
  verifyMediaHelperResources,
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

test('helper remains nested in the enclosing Console bundle under Contents/Helpers with watermark resource path', () => {
  const paths = packagePaths('/tmp/Exec.app');
  assert.equal(paths.helper, '/tmp/Exec.app/Contents/Helpers/exec-media.app');
  assert.equal(paths.legacyHelper, '/tmp/Exec.app/Contents/Resources/exec-media.app');
  assert.equal(paths.binary, '/tmp/Exec.app/Contents/Helpers/exec-media.app/Contents/MacOS/exec-media');
  assert.equal(paths.watermark, '/tmp/Exec.app/Contents/Helpers/exec-media.app/Contents/Resources/exec-export-watermark.png');
  assert.equal(paths.daemon, '/tmp/Exec.app/Contents/MacOS/Exec');
});

test('media helper metadata requires LSBackgroundOnly and rejects LSUIElement and legacy Resources placement', async (t) => {
  if (process.platform !== 'darwin') return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-media-meta-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plistPath = path.join(dir, 'Info.plist');
  const makePlist = (extra) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.exec.app.exec-media</string>',
    '<key>CFBundleExecutable</key><string>exec-media</string>',
    '<key>LSMinimumSystemVersion</key><string>12.0</string>',
    extra,
    '</dict></plist>',
  ].join('\n');

  await writeFile(plistPath, makePlist('<key>LSBackgroundOnly</key><true/>'));
  await assert.doesNotReject(() => verifyMediaHelperMetadata(plistPath));

  await writeFile(plistPath, makePlist('<key>LSUIElement</key><true/>'));
  await assert.rejects(() => verifyMediaHelperMetadata(plistPath), /metadata does not match/);

  await writeFile(plistPath, makePlist('<key>LSBackgroundOnly</key><true/><key>LSUIElement</key><true/>'));
  await assert.rejects(() => verifyMediaHelperMetadata(plistPath), /metadata does not match/);

  const legacyPath = path.join(dir, 'Exec.app/Contents/Resources/exec-media.app');
  await assert.doesNotReject(() => assertLegacyMediaHelperAbsent(legacyPath));
  await mkdir(legacyPath, { recursive: true });
  await assert.rejects(() => assertLegacyMediaHelperAbsent(legacyPath), /must not exist under Contents\/Resources/);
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

test('built exec-media.app stays under 512 KB and passes sterile probe smoke', async (t) => {
  if (process.platform !== 'darwin') return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-media-pkg-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const appPath = path.join(dir, 'exec-media.app');
  const architecture = process.arch === 'arm64' ? 'arm64' : 'x86_64';

  await build({ output: appPath, architecture, development: true });
  const binaryPath = path.join(appPath, 'Contents/MacOS/exec-media');
  const plistPath = path.join(appPath, 'Contents/Info.plist');
  const watermarkPath = path.join(appPath, 'Contents/Resources/exec-export-watermark.png');
  const [binary, watermark] = await Promise.all([stat(binaryPath), stat(watermarkPath)]);
  const bytes = binary.size + watermark.size;
  assert.ok(bytes < 512 * 1024, `expected exec-media and its watermark < 512 KB, got ${bytes} bytes`);

  await verifyMediaHelperMetadata(plistPath);
  const resources = await verifyMediaHelperResources(appPath);
  assert.ok(resources.logicalBytes <= MAX_MEDIA_LOGICAL_BYTES);
  assert.equal(resources.watermarkBytes, watermark.size);
  const probe = await verifyPackagedExecMediaProbe(binaryPath);
  assert.equal(probe.ok, true);
  assert.equal(probe.kind, 'image');
  assert.equal(probe.width, 1);
  assert.equal(probe.height, 1);
});

test('verifyMediaHelperResources rejects missing, corrupted, symlinked, or oversized bundles', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-media-watermark-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sourceWatermark = fileURLToPathSafe('../../apps/desktop/native/exec-media/Resources/exec-export-watermark.png');
  const appPath = path.join(dir, 'exec-media.app');
  const macos = path.join(appPath, 'Contents/MacOS');
  const resources = path.join(appPath, 'Contents/Resources');
  const watermarkPath = path.join(resources, 'exec-export-watermark.png');
  const binaryPath = path.join(macos, 'exec-media');
  await Promise.all([mkdir(macos, { recursive: true }), mkdir(resources, { recursive: true })]);
  await writeFile(path.join(appPath, 'Contents/Info.plist'), '<plist/>\n');
  await writeFile(binaryPath, 'MACH-O');
  await copyFile(sourceWatermark, watermarkPath);

  await assert.doesNotReject(() => verifyMediaHelperResources(appPath));

  // Corrupted watermark PNG fails closed.
  await writeFile(watermarkPath, 'not-a-png');
  await assert.rejects(() => verifyMediaHelperResources(appPath), /watermark\.png is missing or corrupted/);

  // Empty watermark PNG fails closed.
  await writeFile(watermarkPath, '');
  await assert.rejects(() => verifyMediaHelperResources(appPath), /non-empty regular file/);

  // Missing watermark PNG fails closed.
  await rm(watermarkPath);
  await assert.rejects(() => verifyMediaHelperResources(appPath), /ENOENT/);

  // Symlinked watermark PNG fails closed.
  const outside = path.join(dir, 'outside.png');
  await copyFile(sourceWatermark, outside);
  await symlink(outside, watermarkPath);
  await assert.rejects(() => verifyMediaHelperResources(appPath), /must not be symlinks/);
  await rm(watermarkPath);
  await copyFile(sourceWatermark, watermarkPath);

  // Unexpected extra file inside Contents/Resources fails closed.
  await writeFile(path.join(resources, 'extra.txt'), 'unexpected');
  await assert.rejects(() => verifyMediaHelperResources(appPath), /Contents\/Resources must contain only/);
  await rm(path.join(resources, 'extra.txt'));

  // Oversized binary/bundle exceeding 512 KiB fails closed.
  await writeFile(binaryPath, Buffer.alloc(MAX_MEDIA_LOGICAL_BYTES + 1, 1));
  await assert.rejects(() => verifyMediaHelperResources(appPath), /violated budget|exceeded budget/);
});

test('Swift media build and test scripts isolate module caches per invocation', async () => {
  for (const rel of ['./build-exec-media.mjs', './test-exec-media.mjs']) {
    const source = await readFile(new URL(rel, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /\/tmp\/exec-media-swift-cache/);
    assert.match(source, /mkdtemp\(path\.join\(os\.tmpdir\(\), 'exec-media-module-cache-'\)\)/);
  }
});

test('capture-block-helper fallback build timeout exceeds build-exec-media total budget and abort cleans module cache', async () => {
  const { EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS } = await import('../../packages/editor/scripts/capture-block-helper.mjs');
  assert.ok(
    EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS > EXEC_MEDIA_BUILD_TIMEOUT_MS,
    `fallback timeout (${EXEC_MEDIA_FALLBACK_BUILD_TIMEOUT_MS}ms) must exceed build budget (${EXEC_MEDIA_BUILD_TIMEOUT_MS}ms)`,
  );

  const controller = new AbortController();
  controller.abort(new Error('cancelled before compile'));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-media-abort-test-'));
  try {
    await assert.rejects(
      () => build({ output: path.join(dir, 'exec-media.app'), architecture: 'arm64', development: true }, { signal: controller.signal }),
      /cancelled before compile/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

function fileURLToPathSafe(rel) {
  return new URL(rel, import.meta.url).pathname;
}
