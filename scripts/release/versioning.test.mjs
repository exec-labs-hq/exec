import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  computeNextReleaseVersion,
  parseAppleTeamId,
  parseStrictReleaseSemver,
  runVersioningCli,
  stampWorkspaceVersion,
} from './versioning.mjs';

test('parseStrictReleaseSemver parses strict X.Y.Z and vX.Y.Z and rejects non-release tags', () => {
  assert.deepEqual(parseStrictReleaseSemver('0.1.0'), {
    major: 0,
    minor: 1,
    patch: 0,
    normalized: '0.1.0',
  });
  assert.deepEqual(parseStrictReleaseSemver('v0.1.10'), {
    major: 0,
    minor: 1,
    patch: 10,
    normalized: '0.1.10',
  });
  for (const invalid of ['motion3d-v1', 'v0.2.0-beta.1', '0.1.0+build.1', 'v01.1.0', '0.1', '', null, undefined]) {
    assert.equal(parseStrictReleaseSemver(invalid), null);
  }
});

test('computeNextReleaseVersion handles empty list, numeric SemVer sorting, ignored tags, and overrides', () => {
  assert.equal(computeNextReleaseVersion([]), '0.1.0');
  assert.equal(computeNextReleaseVersion(['v0.1.0']), '0.1.1');
  assert.equal(computeNextReleaseVersion(['v0.1.0', 'v0.1.9']), '0.1.10');
  assert.equal(computeNextReleaseVersion(['v0.1.10', 'v0.1.2', 'v0.1.9']), '0.1.11');

  const mixedReleases = [
    { tag_name: 'motion3d-v1', draft: false, prerelease: false },
    { tag_name: 'v0.2.0-beta.1', draft: false, prerelease: false },
    { tag_name: 'v0.5.0', draft: true, prerelease: false },
    { tag_name: 'v0.4.0', draft: false, prerelease: true },
    { tag_name: 'v0.1.0', draft: false, prerelease: false },
    { tag_name: 'v0.1.9', draft: false, prerelease: false },
  ];
  assert.equal(computeNextReleaseVersion(mixedReleases), '0.1.10');
  assert.equal(
    computeNextReleaseVersion([
      { tag_name: 'motion3d-v1', draft: false, prerelease: false },
      { tag_name: 'v0.2.0-beta.1', draft: false, prerelease: false },
      { tag_name: 'v0.3.0', draft: true, prerelease: false },
      { tag_name: 'v0.3.0', draft: false, prerelease: true },
    ]),
    '0.1.0',
  );

  assert.equal(computeNextReleaseVersion(mixedReleases, { overrideVersion: '' }), '0.1.10');
  assert.equal(computeNextReleaseVersion(mixedReleases, { overrideVersion: '0.2.0' }), '0.2.0');
  assert.equal(computeNextReleaseVersion(mixedReleases, { overrideVersion: 'v0.2.0' }), '0.2.0');

  assert.throws(() => computeNextReleaseVersion(mixedReleases, { overrideVersion: '0.1.9' }), /must be greater/);
  assert.throws(() => computeNextReleaseVersion(mixedReleases, { overrideVersion: '0.1.8' }), /must be greater/);
  assert.throws(() => computeNextReleaseVersion(mixedReleases, { overrideVersion: '0.2.0-beta.1' }), /Invalid override/);
  assert.throws(() => computeNextReleaseVersion(mixedReleases, { overrideVersion: 'not-semver' }), /Invalid override/);
});

test('parseAppleTeamId extracts 10-char uppercase alphanumeric ID and rejects malformed identities', () => {
  assert.equal(parseAppleTeamId('Developer ID Application: Jane Doe (ABCDE12345)'), 'ABCDE12345');
  assert.equal(parseAppleTeamId('  Developer ID Application: Acme Corp (9Z8Y7X6W5V)\n'), '9Z8Y7X6W5V');

  for (const bad of [
    'Developer ID Application: Jane Doe',
    'Developer ID Application: Jane Doe ()',
    'Developer ID Application: Jane Doe (abcde12345)',
    'Developer ID Application: Jane Doe (ABCDE1234)',
    'Developer ID Application: Jane Doe (ABCDE123456)',
    'Developer ID Application: Jane Doe (ABCDE-2345)',
    '(ABCDE12345)',
    'ABCDE12345',
    '',
  ]) {
    assert.throws(() => parseAppleTeamId(bad), /Invalid Apple signing identity/);
  }
});

async function createWorkspaceFixture(root) {
  const desktopDir = path.join(root, 'apps/desktop');
  const tauriDir = path.join(desktopDir, 'src-tauri');
  await mkdir(tauriDir, { recursive: true });

  await writeFile(
    path.join(tauriDir, 'tauri.conf.json'),
    `${JSON.stringify({ productName: 'Exec', version: '0.1.0', identifier: 'com.exec.app' }, null, 2)}\n`,
  );
  await writeFile(
    path.join(desktopDir, 'package.json'),
    `${JSON.stringify({ name: 'app-native', private: true, version: '0.1.0', dependencies: { yaml: '2.9.0' } }, null, 2)}\n`,
  );
  await writeFile(
    path.join(tauriDir, 'Cargo.toml'),
    [
      '# Header comment',
      '[package]',
      'name = "app-native"',
      'version = "0.1.0"',
      'edition = "2021"',
      '',
      '[dependencies]',
      'serde = { version = "1.0.210", features = ["derive"] }',
      '',
      '[dependencies.tokio]',
      'version = "1.40.0"',
      '',
    ].join('\n'),
  );
  await writeFile(
    path.join(tauriDir, 'Cargo.lock'),
    [
      'version = 4',
      '',
      '[[package]]',
      'name = "anyhow"',
      'version = "1.0.103"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      '',
      '[[package]]',
      'name = "app-native"',
      'version = "0.1.0"',
      'dependencies = [',
      ' "anyhow",',
      ' "base64 0.22.1",',
      ']',
      '',
      '[[package]]',
      'name = "tokio"',
      'version = "1.40.0"',
      '',
    ].join('\n'),
  );
}

test('stampWorkspaceVersion and CLI stamp all 4 files while leaving neighbor crate versions intact', async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'exec-release-versioning-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await createWorkspaceFixture(root);

  await stampWorkspaceVersion(root, '0.1.2');

  const tauriConf = await readFile(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8');
  const desktopPkg = await readFile(path.join(root, 'apps/desktop/package.json'), 'utf8');
  const cargoToml = await readFile(path.join(root, 'apps/desktop/src-tauri/Cargo.toml'), 'utf8');
  const cargoLock = await readFile(path.join(root, 'apps/desktop/src-tauri/Cargo.lock'), 'utf8');

  assert.equal(tauriConf.endsWith('\n'), true);
  assert.match(tauriConf, /\n {2}"version": "0\.1\.2",\n/);
  assert.equal(desktopPkg.endsWith('\n'), true);
  assert.match(desktopPkg, /\n {2}"version": "0\.1\.2",\n/);
  assert.equal(JSON.parse(desktopPkg).dependencies.yaml, '2.9.0');

  assert.match(cargoToml, /\[package\]\nname = "app-native"\nversion = "0\.1\.2"\nedition = "2021"/);
  assert.match(cargoToml, /serde = \{ version = "1\.0\.210"/);
  assert.match(cargoToml, /\[dependencies\.tokio\]\nversion = "1\.40\.0"/);

  assert.match(cargoLock, /\[\[package\]\]\nname = "anyhow"\nversion = "1\.0\.103"/);
  assert.match(cargoLock, /\[\[package\]\]\nname = "app-native"\nversion = "0\.1\.2"\ndependencies = \[/);
  assert.match(cargoLock, /"base64 0\.22\.1"/);
  assert.match(cargoLock, /\[\[package\]\]\nname = "tokio"\nversion = "1\.40\.0"/);

  await assert.rejects(() => stampWorkspaceVersion(root, 'v0.1.3'), /Invalid workspace version/);

  const releasesPath = path.join(root, 'releases.json');
  await writeFile(releasesPath, JSON.stringify([{ tag_name: 'v0.1.9', draft: false, prerelease: false }]));

  let out = '';
  const sink = { write: (chunk) => { out += chunk; } };
  await runVersioningCli(['--next-from-json', releasesPath], sink);
  assert.equal(out, '0.1.10\n');

  out = '';
  await runVersioningCli(['--extract-team-id', 'Developer ID Application: Jane Doe (ABCDE12345)'], sink);
  assert.equal(out, 'ABCDE12345\n');

  await runVersioningCli(['--stamp', '0.2.0', '--root', root], sink);
  assert.equal(JSON.parse(await readFile(path.join(root, 'apps/desktop/package.json'), 'utf8')).version, '0.2.0');

  await writeFile(path.join(root, 'apps/desktop/src-tauri/Cargo.toml'), '[package]\nname = "wrong-crate"\nversion = "0.2.0"\n');
  await assert.rejects(() => stampWorkspaceVersion(root, '0.2.1'), /app-native/);
  assert.equal(JSON.parse(await readFile(path.join(root, 'apps/desktop/package.json'), 'utf8')).version, '0.2.0');
});
