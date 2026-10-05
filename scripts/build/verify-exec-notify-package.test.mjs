import assert from 'node:assert/strict';
import test from 'node:test';
import { parseArguments as buildArguments } from './build-exec-notify.mjs';
import { packagePaths, parseArguments, signingIdentity } from './verify-exec-notify-package.mjs';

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

test('helper remains nested in the enclosing Console bundle', () => {
  const paths = packagePaths('/tmp/Exec.app');
  assert.equal(paths.helper, '/tmp/Exec.app/Contents/Resources/exec-notify.app');
  assert.equal(paths.daemon, '/tmp/Exec.app/Contents/MacOS/execd');
});

test('ad hoc absent team and wrong identifiers fail the release gate', () => {
  const expected = 'com.exec.app.exec-notify';
  for (const value of ['Identifier=com.exec.app.exec-notify\nSignature=adhoc\nTeamIdentifier=not set',
    'Identifier=other\nTeamIdentifier=ABCDEF1234', 'Identifier=com.exec.app.exec-notify']) {
    assert.throws(() => signingIdentity(value, expected));
  }
  assert.equal(signingIdentity('Identifier=com.exec.app.exec-notify\nTeamIdentifier=ABCDEF1234', expected), 'ABCDEF1234');
});
