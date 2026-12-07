import assert from 'node:assert/strict';
import test from 'node:test';

import {
  canonicalUpdatePayload,
  generateEd25519UpdateKeyPair,
  loadEd25519KeyPairFromBase64,
  signUpdatePayload,
} from '../build/generate-update-manifest.mjs';
import { mergeUpdateManifests, parseMergeArgs } from './merge-update-manifests.mjs';

const repo = 'exec-labs-hq/exec';
const version = '0.1.3';
const keys = generateEd25519UpdateKeyPair();
const signer = loadEd25519KeyPairFromBase64(keys.privateKeyBase64).privateKey;
const sha = (char) => char.repeat(64);

function manifestFor(platformKey, suffix, { size = 100, pubDate = '2026-12-01T00:00:00.000Z', signKey = signer, tamper = false } = {}) {
  const sha256 = sha(suffix === 'aarch64' ? 'a' : 'b');
  const signature = signUpdatePayload(canonicalUpdatePayload({ version, platformKey, sha256, size }), signKey);
  return {
    schemaVersion: 1, version, pubDate, notes: null,
    platforms: { [platformKey]: {
      url: `https://github.com/${repo}/releases/download/v${version}/Exec_${version}_${suffix}.app.zip`,
      sha256, size: tamper ? size + 1 : size, signature,
    } },
  };
}

const arm = () => manifestFor('darwin-aarch64', 'aarch64');
const intel = () => manifestFor('darwin-x86_64', 'x86_64', { pubDate: '2026-12-01T00:10:00.000Z' });
const options = { version, repo, publicKeyBase64: keys.publicKeyBase64, requiredArchs: ['arm64', 'x86_64'] };

test('merges both architectures into one manifest with sorted platforms and the newest pubDate', () => {
  const merged = mergeUpdateManifests([intel(), arm()], options);
  assert.deepEqual(Object.keys(merged.platforms), ['darwin-aarch64', 'darwin-x86_64']);
  assert.equal(merged.pubDate, '2026-12-01T00:10:00.000Z');
  assert.equal(merged.schemaVersion, 1);
});

test('refuses a release that is missing an architecture', () => {
  assert.throws(() => mergeUpdateManifests([arm()], options), /missing platform darwin-x86_64/);
});

test('refuses an entry whose signature does not verify (tampered size or other key)', () => {
  assert.throws(
    () => mergeUpdateManifests([arm(), manifestFor('darwin-x86_64', 'x86_64', { tamper: true })], options),
    /signature does not verify/,
  );
  const other = loadEd25519KeyPairFromBase64(generateEd25519UpdateKeyPair().privateKeyBase64).privateKey;
  assert.throws(
    () => mergeUpdateManifests([arm(), manifestFor('darwin-x86_64', 'x86_64', { signKey: other })], options),
    /signature does not verify/,
  );
});

test('refuses duplicates, unexpected platforms, wrong versions and foreign download urls', () => {
  assert.throws(() => mergeUpdateManifests([arm(), arm()], options), /appears twice/);
  assert.throws(() => mergeUpdateManifests([arm(), intel()], { ...options, requiredArchs: ['arm64'] }), /unexpected platform/);
  assert.throws(() => mergeUpdateManifests([arm(), intel()], { ...options, version: '0.1.4' }), /does not match/);
  const foreign = intel();
  foreign.platforms['darwin-x86_64'].url = 'https://example.com/Exec.app.zip';
  assert.throws(() => mergeUpdateManifests([arm(), foreign], options), /url must be/);
});

test('argument parsing requires every input', () => {
  assert.throws(() => parseMergeArgs(['--out', 'x']), /usage/);
  const parsed = parseMergeArgs(['--out', 'o', '--version', version, '--repo', repo, '--public-key', 'k', '--arch', 'arm64', '--arch', 'x86_64', 'a.json', 'b.json']);
  assert.deepEqual(parsed.archs, ['arm64', 'x86_64']);
  assert.deepEqual(parsed.inputs, ['a.json', 'b.json']);
});
