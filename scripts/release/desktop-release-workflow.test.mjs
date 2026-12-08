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
import { PINNED_NODE_VERSION } from '../build/node-archive.mjs';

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

test('desktop-release.yml is manual, dry-runs by default, and publishes both architectures only from main with the Release environment', () => {
  const workflow = parseYaml(readFileSync(workflowPath, 'utf8'));
  assert.equal(workflow.name, 'desktop-release');
  assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch'], 'releases are manual: no push, tag, or schedule trigger');
  assert.equal(workflow.on.workflow_dispatch.inputs.publish.default, false, 'the default must never publish');
  assert.equal(workflow.on.workflow_dispatch.inputs.publish.type, 'boolean');
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.match(workflow.concurrency.group, /inputs\.publish && 'production' \|\| github\.run_id/);
  assert.equal(workflow.concurrency['cancel-in-progress'], false);

  const { plan, build, assemble } = workflow.jobs;
  assert.deepEqual(Object.keys(workflow.jobs), ['plan', 'build', 'assemble']);
  const planRun = plan.steps.map((step) => String(step.run ?? '')).join('\n');
  assert.match(planRun, /publish=true must run on main/);
  assert.match(planRun, /require-green-ci\.mjs/);
  assert.equal(plan.steps.find((step) => String(step.name).startsWith('Require green CI'))?.if, 'inputs.publish');

  assert.equal(build.environment, "${{ inputs.publish && 'Release' || '' }}", 'only a publish run touches the Release environment');
  assert.equal(build.strategy['fail-fast'], false, 'one architecture failing must not hide the other');
  assert.equal(build.strategy.matrix, '${{ fromJSON(needs.plan.outputs.matrix) }}');
  assert.equal(workflow.on.workflow_dispatch.inputs.intel, undefined, 'Intel is always built, never opt-in');
  const names = build.steps.map((step) => step.name);
  assert.ok(names.indexOf('Save Rust build cache') > names.indexOf('Compile the app and bundled runtimes (warms the Rust cache)'));
  assert.ok(names.indexOf('Save Rust build cache') < names.indexOf('Build hermetic OSS Exec.app, update archive, manifest, and DMG'), 'the cache must be saved before the step that can time out');
  assert.equal(build.steps.find((step) => step.name === 'Prepare isolated Rust build cache').env.EXEC_CI_MAX_RUST_CACHE_KB, '12582912', 'the default cap wipes the release cache on restore');
  assert.equal(build.steps.find((step) => step.id === 'rust').with['key-version'], '${{ github.run_id }}'.replace(/^/, '-'), 'every run must save its own cache');
  assert.equal(build.steps[0].with['fetch-depth'], 0, 'the cached commit must be diffable against HEAD');
  assert.ok(names.indexOf('Match source file times to the cached build') < names.indexOf('Compile the app and bundled runtimes (warms the Rust cache)'));
  assert.ok(names.indexOf('Record the commit this cache was built from') < names.indexOf('Save Rust build cache'));
  assert.equal(build.steps.find((step) => step.id === 'rust').with['key-suffix'], '-${{ matrix.arch }}', 'architectures must not share a Rust cache');
  const targets = plan.steps.find((step) => step.id === 'targets').run;
  assert.match(targets, /"arch":"arm64","suffix":"aarch64","runner":"macos-15"/);
  assert.match(targets, /"arch":"x86_64","suffix":"x86_64","runner":"macos-15-intel"/);
  const buildRun = build.steps.map((step) => String(step.run ?? '')).join('\n');
  assert.doesNotMatch(buildRun, /APPLE_|notarytool|EXEC_REQUIRE_SIGNING/, 'there is no Apple Developer ID, so nothing may require one');
  assert.match(buildRun, /brew install meson ninja cmake pkgconf/, 'the audio engine needs meson on a hosted runner');
  assert.match(buildRun, /make build-dmg-oss/);
  assert.match(buildRun, /smoke-oss-dmg\.mjs/, 'the packaged DMG must boot before it can ship');
  assert.match(buildRun, /verify-release-artifacts\.mjs/);
  assert.match(buildRun, /dry-run-keys\.mjs/);
  const checkout = build.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
  assert.equal(checkout?.with?.['persist-credentials'], false);

  const assembleRun = assemble.steps.map((step) => String(step.run ?? '')).join('\n');
  assert.match(assembleRun, /merge-update-manifests\.mjs.*merge_args/s);
  assert.match(assembleRun, /--arch "\$arch"/);
  const publish = assemble.steps.find((step) => String(step.name).startsWith('Publish GitHub Release atomically'));
  assert.equal(publish?.if, 'inputs.publish');
  const draftIdx = publish.run.indexOf('--draft');
  const countIdx = publish.run.indexOf("gh release view \"$RELEASE_TAG\" --json assets --jq '.assets | length'");
  const promoteIdx = publish.run.indexOf('gh release edit "$RELEASE_TAG" --draft=false --latest');
  assert.ok(draftIdx >= 0 && countIdx > draftIdx && promoteIdx > countIdx, 'must draft -> verify every asset -> promote latest');
  assert.match(publish.run, /"\$asset_count" != "\$expected"/);
  for (const name of ['out/Exec-macOS-*.dmg', 'out/latest.json']) assert.ok(publish.run.includes(name), name);
  const verify = assemble.steps.find((step) => String(step.name).startsWith('Verify what the world now downloads'));
  assert.match(verify.run, /releases\/latest\/download/);
  assert.ok(assemble.steps.indexOf(publish) < assemble.steps.indexOf(verify));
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

test('the Intel release supplies a pinned static runtime and checks inference in the installed DMG', () => {
  const { build } = parseYaml(readFileSync(workflowPath, 'utf8')).jobs;
  const steps = build.steps;
  const setupNode = steps.find((step) => step.name === 'Setup Node.js');
  assert.ok(setupNode.with['node-version'].includes(`matrix.arch == 'x86_64' && '${PINNED_NODE_VERSION}'`));
  const standaloneNode = steps.find((step) => step.name === 'Prepare pinned Intel Node runtime');
  assert.ok(standaloneNode, 'Intel must verify the pinned standalone Node before the native build');
  assert.equal(standaloneNode.if, "matrix.arch == 'x86_64'");
  assert.match(standaloneNode.run, /selectStandaloneNode\(\{ architecture: 'x64', hermetic: true, allowDownload: false \}\)/);
  assert.ok(steps.indexOf(standaloneNode) < steps.findIndex((step) => step.name === 'Prepare Intel ONNX Runtime'));
  const provision = steps.find((step) => step.name === 'Prepare Intel ONNX Runtime');
  assert.ok(provision, 'Intel must provision ONNX Runtime before building the bundle');
  assert.equal(provision.if, "matrix.arch == 'x86_64'");
  assert.match(build.env.EXEC_INTEL_ORT_SOURCE, /^[0-9a-f]{40}$/);
  assert.match(provision.run, /build-intel-onnxruntime\.sh/);
  assert.match(provision.run, /EXEC_INTEL_ORT_LIB_DIR=.*GITHUB_ENV/);
  assert.ok(steps.indexOf(provision) < steps.findIndex((step) => step.run?.includes('make build-dmg-oss')));
  const smoke = steps.find((step) => step.name === 'Smoke test the installed DMG');
  assert.match(smoke.run, /--intel-silero/);
  assert.match(smoke.run, /provision-models\.ts/);
  const installedSmoke = readFileSync(new URL('./smoke-oss-dmg.mjs', import.meta.url), 'utf8');
  assert.match(installedSmoke, /if \(intel\) \{\s*await verifyInstalledExec\(\{\s*app,\s*architecture: 'x86_64',/);
  const wake = steps.find((step) => step.name === 'Verify native Intel wake-word inference');
  assert.equal(wake.if, "matrix.arch == 'x86_64'");
  assert.equal(wake.env.EXEC_WAKE_MODEL_REQUIRED, '1');
  assert.match(wake.run, /shipped_wake_pipeline_wakes_on_hey_exec_and_stays_silent_on_decoys/);
  assert.match(wake.run, /grep -Fx "test \$wake_test \.\.\. ok"/,
    'a stale cargo test filter must fail the wake-word check');
});
