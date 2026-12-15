import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { parseArguments as buildArguments } from './build-exec-notify.mjs';
import {
  assertLegacyNotifyHelperAbsent,
  packagePaths,
  parseArguments,
  signingIdentity,
  verifyNotifyHelperMetadata,
} from './verify-exec-notify-package.mjs';

test('release build requires a real signing identity', () => {
  assert.throws(() => buildArguments(['--output', '/tmp/exec-notify.app']));
  assert.throws(() => buildArguments(['--output', '/tmp/exec-notify.app', '--identity', '-']));
  assert.equal(buildArguments(['--output', '/tmp/exec-notify.app', '--development']).development, true);
  assert.equal(buildArguments(['--output', '/tmp/exec-notify.app', '--identity', 'Developer ID Application']).development, false);
});

test('only supported target architectures and app bundles are accepted', () => {
  assert.throws(() => buildArguments(['--output', '/tmp/file', '--development']));
  assert.throws(() => buildArguments(['--output', '/tmp/helper.app', '--development', '--architecture', 'i386']));
  assert.throws(() => parseArguments(['--app', '/tmp/Exec.app']));
  assert.equal(parseArguments(['--app', '/tmp/Exec.app', '--architecture', 'arm64']).architecture, 'arm64');
});

test('helper remains nested in the enclosing Console bundle under Contents/Helpers', () => {
  const paths = packagePaths('/tmp/Exec.app');
  assert.equal(paths.helper, '/tmp/Exec.app/Contents/Helpers/exec-notify.app');
  assert.equal(paths.legacyHelper, '/tmp/Exec.app/Contents/Resources/exec-notify.app');
  assert.equal(paths.daemon, '/tmp/Exec.app/Contents/MacOS/Exec');
});

test('notify helper metadata requires LSBackgroundOnly and rejects LSUIElement and legacy Resources placement', async (t) => {
  if (process.platform !== 'darwin') return;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'exec-notify-meta-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const plistPath = path.join(dir, 'Info.plist');
  const makePlist = (extra) => [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0"><dict>',
    '<key>CFBundleIdentifier</key><string>com.exec.app.exec-notify</string>',
    '<key>CFBundleExecutable</key><string>exec-notify</string>',
    '<key>LSMinimumSystemVersion</key><string>12.0</string>',
    extra,
    '</dict></plist>',
  ].join('\n');

  await writeFile(plistPath, makePlist('<key>LSBackgroundOnly</key><true/>'));
  await assert.doesNotReject(() => verifyNotifyHelperMetadata(plistPath));

  await writeFile(plistPath, makePlist('<key>LSUIElement</key><true/>'));
  await assert.rejects(() => verifyNotifyHelperMetadata(plistPath), /metadata does not match/);

  await writeFile(plistPath, makePlist('<key>LSBackgroundOnly</key><true/><key>LSUIElement</key><true/>'));
  await assert.rejects(() => verifyNotifyHelperMetadata(plistPath), /metadata does not match/);

  const legacyPath = path.join(dir, 'Exec.app/Contents/Resources/exec-notify.app');
  await assert.doesNotReject(() => assertLegacyNotifyHelperAbsent(legacyPath));
  await mkdir(legacyPath, { recursive: true });
  await assert.rejects(() => assertLegacyNotifyHelperAbsent(legacyPath), /must not exist under Contents\/Resources/);
});

test('ad hoc absent team and wrong identifiers fail the release gate', () => {
  const expected = 'com.exec.app.exec-notify';
  for (const value of ['Identifier=com.exec.app.exec-notify\nSignature=adhoc\nTeamIdentifier=not set',
    'Identifier=other\nTeamIdentifier=ABCDEF1234', 'Identifier=com.exec.app.exec-notify']) {
    assert.throws(() => signingIdentity(value, expected));
  }
  assert.equal(signingIdentity('Identifier=com.exec.app.exec-notify\nTeamIdentifier=ABCDEF1234', expected), 'ABCDEF1234');
});
