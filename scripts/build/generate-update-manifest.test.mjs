import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { findAuthReleaseSafetyFindings } from '../ci/check-auth-release-safety.mjs';
import {
  canonicalUpdatePayload,
  derivePublicKeyFromEnv,
  extractAppZip,
  generateEd25519UpdateKeyPair,
  generateUpdateArtifacts,
  loadEd25519KeyPairFromBase64,
  normalizeAssetBaseUrl,
  normalizeUpdateArch,
  runUpdateManifestCli,
  signUpdatePayload,
  verifyUpdatePayloadSignature,
} from './generate-update-manifest.mjs';
import {
  buildHermeticOssEnvironment,
  buildSafeEnvironment,
  verifyOssFrontendDistHygiene,
} from './safe-dotenv.mjs';

const PKCS8_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

test('Ed25519 key generation, 32-byte seed & 48-byte PKCS#8 loading, and public key derivation match', async () => {
  const minted = generateEd25519UpdateKeyPair();
  const rawSeed = Buffer.from(minted.privateKeyBase64, 'base64');
  const rawPub = Buffer.from(minted.publicKeyBase64, 'base64');
  assert.equal(rawSeed.length, 32);
  assert.equal(rawPub.length, 32);

  const fromSeed = loadEd25519KeyPairFromBase64(minted.privateKeyBase64);
  const pkcs8Base64 = Buffer.concat([PKCS8_PREFIX, rawSeed]).toString('base64');
  const fromPkcs8 = loadEd25519KeyPairFromBase64(pkcs8Base64);
  assert.equal(fromSeed.publicKeyBase64, minted.publicKeyBase64);
  assert.equal(fromPkcs8.publicKeyBase64, minted.publicKeyBase64);
  assert.equal(fromPkcs8.privateKeyBase64, minted.privateKeyBase64);

  assert.equal(derivePublicKeyFromEnv('EXEC_UPDATE_SIGNING_KEY', {}), '');
  assert.equal(
    derivePublicKeyFromEnv('EXEC_UPDATE_SIGNING_KEY', { EXEC_UPDATE_SIGNING_KEY: pkcs8Base64 }),
    minted.publicKeyBase64,
  );

  let cliOut = '';
  await runUpdateManifestCli(
    ['--derive-public-key-env', 'EXEC_UPDATE_SIGNING_KEY'],
    { EXEC_UPDATE_SIGNING_KEY: minted.privateKeyBase64 },
    { write: (chunk) => { cliOut += chunk; } },
  );
  assert.equal(cliOut, minted.publicKeyBase64);

  let generatedJson = '';
  await runUpdateManifestCli(['--generate-keypair'], {}, { write: (chunk) => { generatedJson += chunk; } });
  const parsed = JSON.parse(generatedJson);
  assert.equal(derivePublicKeyFromEnv('K', { K: parsed.privateKeyBase64 }), parsed.publicKeyBase64);

  const secretFragment = minted.privateKeyBase64.slice(0, 12);
  assert.throws(
    () => loadEd25519KeyPairFromBase64(Buffer.alloc(16, 7).toString('base64')),
    (err) => err instanceof Error && !err.message.includes(secretFragment),
  );
  assert.throws(() => loadEd25519KeyPairFromBase64(Buffer.alloc(48, 9).toString('base64')), /PKCS#8 DER prefix/);
});

test('canonical update payload signing, verification, tamper rejection, arch, and URL validation', () => {
  const { privateKeyBase64, publicKeyBase64 } = generateEd25519UpdateKeyPair();
  const other = generateEd25519UpdateKeyPair();
  const { privateKey } = loadEd25519KeyPairFromBase64(privateKeyBase64);
  const shaUpper = 'A'.repeat(64);
  const payload = canonicalUpdatePayload({
    version: '0.2.0',
    platformKey: 'darwin-aarch64',
    sha256: shaUpper,
    size: 98_445_312,
  });
  assert.equal(payload, `exec-update-v1\n0.2.0\ndarwin-aarch64\n${'a'.repeat(64)}\n98445312`);

  const sig = signUpdatePayload(payload, privateKey);
  assert.equal(Buffer.from(sig, 'base64').length, 64);
  assert.equal(verifyUpdatePayloadSignature(payload, sig, publicKeyBase64), true);
  assert.equal(verifyUpdatePayloadSignature(payload, sig, other.publicKeyBase64), false);

  for (const tampered of [
    canonicalUpdatePayload({ version: '0.2.1', platformKey: 'darwin-aarch64', sha256: shaUpper, size: 98_445_312 }),
    canonicalUpdatePayload({ version: '0.2.0', platformKey: 'darwin-x86_64', sha256: shaUpper, size: 98_445_312 }),
    canonicalUpdatePayload({ version: '0.2.0', platformKey: 'darwin-aarch64', sha256: 'b'.repeat(64), size: 98_445_312 }),
    canonicalUpdatePayload({ version: '0.2.0', platformKey: 'darwin-aarch64', sha256: shaUpper, size: 98_445_313 }),
  ]) {
    assert.equal(verifyUpdatePayloadSignature(tampered, sig, publicKeyBase64), false);
  }
  const flippedSig = Buffer.from(sig, 'base64');
  flippedSig[0] ^= 0xff;
  assert.equal(verifyUpdatePayloadSignature(payload, flippedSig.toString('base64'), publicKeyBase64), false);

  assert.deepEqual(normalizeUpdateArch('arm64'), { archSuffix: 'aarch64', platformKey: 'darwin-aarch64' });
  assert.deepEqual(normalizeUpdateArch('aarch64'), { archSuffix: 'aarch64', platformKey: 'darwin-aarch64' });
  assert.deepEqual(normalizeUpdateArch('x86_64'), { archSuffix: 'x86_64', platformKey: 'darwin-x86_64' });
  assert.throws(() => normalizeUpdateArch('ppc64'), /Unsupported/);

  assert.equal(normalizeAssetBaseUrl('https://releases.exec.so/desktop/v0.2.0/', {}), 'https://releases.exec.so/desktop/v0.2.0');
  assert.throws(() => normalizeAssetBaseUrl('http://releases.exec.so/desktop/v0.2.0', {}), /https/);
  assert.throws(() => normalizeAssetBaseUrl('http://127.0.0.1:8787/updates', {}), /https/);
  assert.equal(
    normalizeAssetBaseUrl('http://127.0.0.1:8787/updates/', { EXEC_ALLOW_LOOPBACK_UPDATE_FEED: '1' }),
    'http://127.0.0.1:8787/updates',
  );
});

test('generateUpdateArtifacts fails closed on missing release key and packages real ditto .app.zip with parity', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-update-manifest-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const appDir = path.join(root, 'Exec.app');
  await mkdir(path.join(appDir, 'Contents', 'MacOS'), { recursive: true });
  await mkdir(path.join(appDir, 'Contents', 'Frameworks', 'Versions', 'A'), { recursive: true });
  await writeFile(path.join(appDir, 'Contents', 'Info.plist'), '<plist><dict></dict></plist>\n');
  await writeFile(path.join(appDir, 'Contents', 'MacOS', 'Exec'), '#!/bin/sh\nexit 0\n');
  await chmod(path.join(appDir, 'Contents', 'MacOS', 'Exec'), 0o755);
  await writeFile(path.join(appDir, 'Contents', 'Frameworks', 'Versions', 'A', 'Lib'), 'macho-stub');
  await symlink('Versions/A', path.join(appDir, 'Contents', 'Frameworks', 'Current'));

  const tauriConfPath = path.join(root, 'tauri.conf.json');
  await writeFile(tauriConfPath, JSON.stringify({ version: '0.2.0' }));
  const outDir = path.join(root, 'desktop-build');

  await assert.rejects(
    generateUpdateArtifacts({ appPath: appDir, outDir, tauriConfPath, arch: 'arm64', requireReleaseKey: true }, {}),
    /Release update signing key is required/,
  );
  await assert.rejects(
    generateUpdateArtifacts(
      { appPath: appDir, outDir, tauriConfPath, arch: 'arm64', ephemeralLocalKey: true },
      { EXEC_REQUIRE_SIGNING: '1', EXEC_REQUIRE_UPDATE_KEY: '1' },
    ),
    /Release update signing key is required/,
  );

  const keys = generateEd25519UpdateKeyPair();
  const signed = await generateUpdateArtifacts(
    { appPath: appDir, outDir, tauriConfPath, arch: 'arm64', notes: 'Signed update.', pubDate: '2026-12-02T00:00:00Z' },
    { EXEC_UPDATE_SIGNING_KEY: keys.privateKeyBase64 },
  );
  assert.equal(path.basename(signed.zipPath), 'Exec_0.2.0_aarch64.app.zip');
  const zipStat = await stat(signed.zipPath);
  assert.equal(signed.size, zipStat.size);

  const diskManifest = JSON.parse(await readFile(signed.manifestPath, 'utf8'));
  assert.equal(diskManifest.schemaVersion, 1);
  assert.equal(diskManifest.version, '0.2.0');
  assert.equal(diskManifest.notes, 'Signed update.');
  const darwinEntry = diskManifest.platforms['darwin-aarch64'];
  assert.equal(darwinEntry.url, 'https://releases.exec.so/desktop/v0.2.0/Exec_0.2.0_aarch64.app.zip');
  assert.equal(darwinEntry.size, signed.size);
  assert.equal(darwinEntry.sha256, signed.sha256);
  assert.equal(
    verifyUpdatePayloadSignature(
      canonicalUpdatePayload({ version: '0.2.0', platformKey: 'darwin-aarch64', sha256: darwinEntry.sha256, size: darwinEntry.size }),
      darwinEntry.signature,
      keys.publicKeyBase64,
    ),
    true,
  );

  const unpackDir = path.join(root, 'unpacked');
  await extractAppZip(signed.zipPath, unpackDir);
  const extractedBin = path.join(unpackDir, 'Exec.app', 'Contents', 'MacOS', 'Exec');
  assert.equal(await readFile(extractedBin, 'utf8'), '#!/bin/sh\nexit 0\n');
  assert.equal((await lstat(extractedBin)).mode & 0o111, 0o111);
  assert.equal(await readlink(path.join(unpackDir, 'Exec.app', 'Contents', 'Frameworks', 'Current')), 'Versions/A');

  const unsigned = await generateUpdateArtifacts({ appPath: appDir, outDir, tauriConfPath, arch: 'arm64' }, {});
  assert.equal(unsigned.manifestPath, null);
  assert.equal(existsSync(path.join(outDir, 'latest.json')), false);
});

test('safe-dotenv and auth-release-safety enforce update env hygiene and ui bypass ban', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-update-hygiene-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const hermetic = buildHermeticOssEnvironment({
    PATH: '/usr/bin',
    EXEC_UPDATE_PUBLIC_KEY: 'pub',
    EXEC_UPDATE_SIGNING_KEY: 'priv',
    EXEC_UPDATE_MANIFEST_URL: 'https://releases.exec.so/latest.json',
    EXEC_OSS_UPDATE_MANIFEST_URL: 'https://oss.exec.so/latest.json',
    EXEC_UPDATE_ASSET_BASE_URL: 'https://releases.exec.so/desktop/v0.2.0',
    EXEC_ALLOW_LOOPBACK_UPDATE_FEED: '1',
    EXEC_UPDATE_TEST_PUBLIC_KEY: 'testpub',
  });
  assert.equal(hermetic.EXEC_UPDATE_PUBLIC_KEY, 'pub');
  assert.equal(hermetic.EXEC_OSS_UPDATE_MANIFEST_URL, 'https://oss.exec.so/latest.json');
  assert.equal(hermetic.EXEC_ALLOW_LOOPBACK_UPDATE_FEED, undefined);
  assert.equal(hermetic.EXEC_UPDATE_TEST_PUBLIC_KEY, undefined);

  const releaseEnv = buildSafeEnvironment(path.join(root, 'missing.env'), {
    EXEC_REQUIRE_SIGNING: '1',
    EXEC_ALLOW_LOOPBACK_UPDATE_FEED: '1',
    EXEC_UPDATE_TEST_PUBLIC_KEY: 'testpub',
  }, { optional: true, refuseOnRelease: true });
  assert.equal(releaseEnv.EXEC_ALLOW_LOOPBACK_UPDATE_FEED, undefined);
  assert.equal(releaseEnv.EXEC_UPDATE_TEST_PUBLIC_KEY, undefined);

  const distDir = path.join(root, 'dist');
  await mkdir(distDir, { recursive: true });
  await writeFile(path.join(distDir, 'app.js'), 'const leak = "EXEC_ALLOW_LOOPBACK_UPDATE_FEED";\n');
  assert.throws(() => verifyOssFrontendDistHygiene(distDir), /EXEC_ALLOW_LOOPBACK_UPDATE_FEED/);

  await mkdir(path.join(root, 'apps/desktop/src-tauri/src/updater'), { recursive: true });
  await mkdir(path.join(root, 'apps/desktop/ui/settings'), { recursive: true });
  await writeFile(path.join(root, 'apps/desktop/src-tauri/src/updater/manifest.rs'), 'const K: &str = "EXEC_ALLOW_LOOPBACK_UPDATE_FEED";\n');
  assert.deepEqual(findAuthReleaseSafetyFindings(root), []);
  await writeFile(path.join(root, 'apps/desktop/ui/settings/Updates.tsx'), 'const bad = "EXEC_ALLOW_LOOPBACK_UPDATE_FEED";\n');
  assert.equal(findAuthReleaseSafetyFindings(root).length, 1);
});
