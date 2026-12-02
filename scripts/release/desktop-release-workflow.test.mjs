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

test('desktop-release.yml enforces Release environment, main-only guard, Indie/Apple dual-mode, and atomic publish', () => {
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

  const brewSteps = job.steps.filter((step) => /\bbrew\s+install\b/.test(String(step.run ?? '')));
  assert.ok(brewSteps.length > 0, 'expected postgresql@16 brew install step');
  for (const step of brewSteps) {
    assert.equal(String(step.env?.HOMEBREW_NO_AUTO_UPDATE ?? ''), '1');
  }

  const signingStep = job.steps.find((step) => String(step.name).startsWith('Configure signing mode'));
  assert.match(String(signingStep?.run), /RELEASE_SIGNING_MODE=indie/);
  assert.match(String(signingStep?.run), /RELEASE_SIGNING_MODE=apple/);
  assert.match(String(signingStep?.run), /notarytool store-credentials exec-ci-notary/);

  const buildStep = job.steps.find((step) => String(step.name).startsWith('Build hermetic OSS Exec.app'));
  assert.match(String(buildStep?.run), /make desktop-app-oss/);
  assert.match(String(buildStep?.run), /verify-release-artifacts\.mjs/);

  const publishStep = job.steps.find((step) => String(step.name).startsWith('Publish GitHub Release atomically'));
  const draftIdx = String(publishStep?.run).indexOf('gh release create "$RELEASE_TAG" \\\n  --draft');
  const countIdx = String(publishStep?.run).indexOf("gh release view \"$RELEASE_TAG\" --json assets --jq '.assets | length'");
  const promoteIdx = String(publishStep?.run).indexOf('gh release edit "$RELEASE_TAG" --draft=false --latest');
  assert.ok(draftIdx >= 0 && countIdx > draftIdx && promoteIdx > countIdx, 'must draft -> verify 4 assets -> promote latest');

  const cleanupStep = job.steps.at(-1);
  assert.equal(cleanupStep?.if, 'always()');
  assert.match(String(cleanupStep?.run), /prev-keychains\.txt/);
  assert.match(String(cleanupStep?.run), /exec-release\.keychain-db/);
});
