import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  canonicalUpdatePayload,
  generateEd25519UpdateKeyPair,
  loadEd25519KeyPairFromBase64,
  sha256AndSize,
  signUpdatePayload,
} from '../build/generate-update-manifest.mjs';
import {
  parseVerifyReleaseArgs,
  runVerifyReleaseCli,
  verifyReleaseArtifacts,
} from './verify-release-artifacts.mjs';
import { resolveDesktopDsymFallbackDir } from '../build/sign-app-bundle.mjs';

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url));
const { parse: parseYaml } = require('yaml');
const workflowPath = new URL('../../.github/workflows/desktop-release.yml', import.meta.url);

async function createSignedReleaseFixture({
  outDir,
  version = '0.1.2',
  archSuffix = 'aarch64',
  platformKey = 'darwin-aarch64',
  repo = 'exec-org/exec',
  privateKeyBase64,
}) {
  const dmgPath = path.join(outDir, `Exec_${version}_${archSuffix}.dmg`);
  const zipPath = path.join(outDir, `Exec_${version}_${archSuffix}.app.zip`);
  const dsymsPath = path.join(outDir, `Exec_${version}_${archSuffix}.dsyms.zip`);
  const manifestPath = path.join(outDir, 'latest.json');

  await writeFile(dmgPath, Buffer.from('fake-dmg-binary-payload'));
  await writeFile(zipPath, Buffer.from('fake-ditto-app-zip-payload'));
  await writeFile(dsymsPath, Buffer.from('fake-dsyms-zip-payload'));

  const { sha256, size } = await sha256AndSize(zipPath);
  const { privateKey } = loadEd25519KeyPairFromBase64(privateKeyBase64);
  const payload = canonicalUpdatePayload({ version, platformKey, sha256, size });
  const signature = signUpdatePayload(payload, privateKey);
  const manifest = {
    schemaVersion: 1,
    version,
    pubDate: '2026-12-02T00:00:00.000Z',
    notes: null,
    platforms: {
      [platformKey]: {
        url: `https://github.com/${repo}/releases/download/v${version}/Exec_${version}_${archSuffix}.app.zip`,
        sha256,
        size,
        signature,
      },
    },
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  return { dmgPath, zipPath, dsymsPath, manifestPath, manifest, sha256, size };
}

test('verifyReleaseArtifacts accepts valid Ed25519 release bundle and rejects tampering or missing files', async (t) => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), 'exec-verify-release-'));
  t.after(() => rm(outDir, { recursive: true, force: true }));

  const keyPair = generateEd25519UpdateKeyPair();
  const wrongKeyPair = generateEd25519UpdateKeyPair();
  const fixture = await createSignedReleaseFixture({
    outDir,
    privateKeyBase64: keyPair.privateKeyBase64,
  });
  const env = { EXEC_UPDATE_SIGNING_KEY: keyPair.privateKeyBase64 };

  const verified = await verifyReleaseArtifacts(
    { outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' },
    env,
  );
  assert.equal(verified.version, '0.1.2');
  assert.equal(verified.platformKey, 'darwin-aarch64');
  assert.equal(verified.publicKeyBase64, keyPair.publicKeyBase64);

  let cliStdout = '';
  await runVerifyReleaseCli(
    ['--out-dir', outDir, '--version', '0.1.2', '--arch', 'arm64', '--repo', 'exec-org/exec'],
    env,
    { write: (chunk) => { cliStdout += chunk; } },
  );
  assert.match(cliStdout, /Verified release v0\.1\.2 \(darwin-aarch64\)/);
  assert.throws(() => parseVerifyReleaseArgs(['--out-dir', outDir]), /Usage:/);

  await assert.rejects(
    () => verifyReleaseArtifacts({ outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' }, {}),
    /Missing release update signing key/,
  );
  await assert.rejects(
    () => verifyReleaseArtifacts(
      { outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' },
      { EXEC_UPDATE_SIGNING_KEY: wrongKeyPair.privateKeyBase64 },
    ),
    /Ed25519 signature verification failed/,
  );

  await writeFile(fixture.zipPath, Buffer.from('fake-ditto-app-zip-payload-tampered'));
  await assert.rejects(
    () => verifyReleaseArtifacts({ outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' }, env),
    /SHA-256 mismatch/,
  );

  await createSignedReleaseFixture({ outDir, privateKeyBase64: keyPair.privateKeyBase64 });
  const badUrlManifest = structuredClone(fixture.manifest);
  badUrlManifest.platforms['darwin-aarch64'].url = 'https://evil.example/Exec_0.1.2_aarch64.app.zip';
  await writeFile(fixture.manifestPath, `${JSON.stringify(badUrlManifest, null, 2)}\n`, 'utf8');
  await assert.rejects(
    () => verifyReleaseArtifacts({ outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' }, env),
    /Expected latest\.json download URL/,
  );

  await createSignedReleaseFixture({ outDir, privateKeyBase64: keyPair.privateKeyBase64 });
  await writeFile(fixture.dsymsPath, Buffer.alloc(0));
  await assert.rejects(
    () => verifyReleaseArtifacts({ outDir, version: '0.1.2', arch: 'arm64', repo: 'exec-org/exec' }, env),
    /must not be empty/,
  );
});

test('desktop-release.yml enforces Release environment, main-only guard, Developer ID distribution, and atomic publish', () => {
  const workflow = parseYaml(readFileSync(workflowPath, 'utf8'));
  assert.equal(workflow.name, 'desktop-release');
  assert.equal(Object.hasOwn(workflow.on, 'push'), false);
  assert.deepEqual(workflow.on.workflow_dispatch.inputs.version, {
    description: 'Optional explicit X.Y.Z override (leave blank for automatic +1)',
    required: false,
    default: '',
    type: 'string',
  });
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.deepEqual(workflow.concurrency, {
    group: 'desktop-release-production',
    'cancel-in-progress': false,
  });

  const job = workflow.jobs.release;
  assert.ok(job, 'expected release job');
  assert.equal(job.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(job['runs-on'], ['self-hosted', 'macOS', 'ARM64', 'exec-ci']);
  assert.equal(job.environment, 'Release');
  assert.deepEqual(job.permissions, { contents: 'write' });

  const checkout = job.steps.find((step) => step.uses === 'actions/checkout@v4');
  assert.equal(checkout?.with?.['persist-credentials'], false);

  const signingStep = job.steps.find((step) => String(step.name).startsWith('Configure Developer ID signing'));
  assert.match(String(signingStep?.run), /EXEC_REQUIRE_SIGNING=1/);
  assert.match(String(signingStep?.run), /APPLE_CERTIFICATE_P12_BASE64.*APPLE_CERTIFICATE_PASSWORD/);
  assert.doesNotMatch(String(signingStep?.run), /RELEASE_SIGNING_MODE|exit 0/);
  assert.match(String(signingStep?.run), /notarytool store-credentials exec-ci-notary/);

  const buildStep = job.steps.find((step) => String(step.name).startsWith('Build hermetic OSS Exec.app'));
  const makefile = readFileSync(new URL('../../Makefile', import.meta.url), 'utf8');
  const ossAppTarget = makefile.slice(makefile.indexOf('\ndesktop-app-oss:'), makefile.indexOf('\nbuild-dmg:'));
  assert.match(ossAppTarget, /build-oss-postgres\.sh.*\$\$EXEC_OSS_POSTGRES_PREFIX/);
  assert.match(String(buildStep?.run), /make build-dmg-oss/);
  assert.match(String(buildStep?.run), /smoke-oss-dmg\.mjs/);
  assert.match(String(buildStep?.run), /verify-release-artifacts\.mjs/);

  const publishStep = job.steps.find((step) => String(step.name).startsWith('Publish GitHub Release atomically'));
  assert.ok(job.steps.indexOf(buildStep) < job.steps.indexOf(publishStep));
  assert.doesNotMatch(String(publishStep?.run), /xattr|indie/);
  const draftIdx = String(publishStep?.run).indexOf('gh release create "$RELEASE_TAG" \\\n  --draft');
  const countIdx = String(publishStep?.run).indexOf("gh release view \"$RELEASE_TAG\" --json assets --jq '.assets | length'");
  const promoteIdx = String(publishStep?.run).indexOf('gh release edit "$RELEASE_TAG" --draft=false --latest');
  assert.ok(draftIdx >= 0 && countIdx > draftIdx && promoteIdx > countIdx, 'must draft -> verify 4 assets -> promote latest');

  const cleanupStep = job.steps.at(-1);
  assert.equal(cleanupStep?.if, 'always()');
  assert.match(String(cleanupStep?.run), /prev-keychains\.txt/);
  assert.match(String(cleanupStep?.run), /exec-release\.keychain-db/);
});

test('Makefile and hermetic env honor CARGO_TARGET_DIR, notarize Commercial builds, and do not require Linux runners for OSS notary releases', () => {
  const makefile = readFileSync(new URL('../../Makefile', import.meta.url), 'utf8');
  const safeDotenv = readFileSync(new URL('../build/safe-dotenv.mjs', import.meta.url), 'utf8');
  const ossTarget = makefile.slice(makefile.indexOf('\ndesktop-app-oss:'), makefile.indexOf('\nbuild-dmg:'));
  const commercialDmg = makefile.slice(makefile.indexOf('\nbuild-dmg:'), makefile.indexOf('\nbuild-dmg-oss:'));

  assert.match(ossTarget, /CARGO_TARGET_DIR/, 'desktop-app-oss must locate Exec.app under CARGO_TARGET_DIR');
  assert.doesNotMatch(
    ossTarget,
    /EXEC_LINUX_RUNNER_BUNDLE_DIR:-.*EXEC_NOTARY_PROFILE:-/,
    'OSS notarized release must not require Linux runner bundles when EXEC_LINUX_RUNNER_BUNDLE_DIR is unset',
  );
  assert.match(commercialDmg, /CARGO_TARGET_DIR/, 'build-dmg must locate Exec.app under CARGO_TARGET_DIR');
  assert.match(commercialDmg, /notarize-app\.sh/, 'Commercial build-dmg must notarize Exec.app before app.zip and make-dmg.sh');
  assert.match(commercialDmg, /EXEC_OSS_MODE=false/, 'Commercial build-dmg must force EXEC_OSS_MODE=false');
  for (const key of ['EXEC_SIDECAR_CARGO_TARGET_DIR', 'EXEC_ENGINE_CARGO_TARGET_DIR', 'CARGO_INCREMENTAL']) {
    assert.ok(safeDotenv.includes(`'${key}'`), `HERMETIC_OSS_ALLOWED_KEYS must preserve ${key}`);
  }
  assert.equal(
    resolveDesktopDsymFallbackDir('aarch64-apple-darwin', { CARGO_TARGET_DIR: '/tmp/ci-target' }),
    '/tmp/ci-target/aarch64-apple-darwin/release',
  );
  assert.equal(
    resolveDesktopDsymFallbackDir('aarch64-apple-darwin', {
      CARGO_TARGET_DIR: '/tmp/ci-target',
      EXEC_SIDECAR_CARGO_TARGET_DIR: '/tmp/sidecar-target',
    }),
    '/tmp/sidecar-target/aarch64-apple-darwin/release',
  );
});
