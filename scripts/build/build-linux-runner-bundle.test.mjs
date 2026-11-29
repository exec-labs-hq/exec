import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import {
  EXEC_MEDIA_WRAPPER,
  PINNED_NODE_VERSION,
  RUNNER_BINARIES,
  buildLinuxRunnerBundle,
  extractTarGzEntry,
  parseRunnerBundleArgs,
  stagePinnedNodeBinary,
  ustarHeader,
  verifyLinuxRunnerBundle,
} from './build-linux-runner-bundle.mjs';
import { REQUIRED_CORE_BUNDLED_ENTRYPOINTS } from './stage-execd-harness-runtime.mjs';
import { stageLinuxRunnerResources } from './stage-linux-runner-resources.mjs';
import { STUDIO_RUNTIME_FILES } from './stage-studio-runtime.mjs';

async function writeFixture(root, rel, content, executable = false) {
  const full = path.join(root, rel);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
  await chmod(full, executable ? 0o755 : 0o644);
  return full;
}

async function createRepoFixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'exec-linux-runner-bundle-'));
  await writeFixture(root, 'packages/core/src/exec-protocol/protocol.schema.json', JSON.stringify({ 'x-protocol-version': 2529129492 }));
  await writeFixture(root, 'apps/desktop/src-tauri/tauri.conf.json', JSON.stringify({ version: '0.4.0' }));
  await writeFixture(root, 'packages/core/package.json', JSON.stringify({ name: 'exec-core', version: '0.0.1', type: 'module' }));
  await writeFixture(root, 'packages/core/package-lock.json', '{"lockfileVersion":3}');
  await writeFixture(root, 'packages/core/node_modules/unshipped/index.js', 'throw new Error("must not ship");\n');
  await writeFixture(root, 'packages/core/dist/node_modules/sneaky/index.js', 'throw new Error("nested node_modules");\n');
  for (const rel of REQUIRED_CORE_BUNDLED_ENTRYPOINTS) {
    await writeFixture(root, `packages/core/dist/${rel}`, `export const entry = ${JSON.stringify(rel)};\n`);
  }
  for (const rel of STUDIO_RUNTIME_FILES) {
    await writeFixture(root, `packages/studio/dist/${rel}`, `studio-asset:${rel}`);
  }
  for (const vf of ['hf-runtime.iife.js', 'gsap.min.js', 'exec-kit.iife.js']) {
    await writeFixture(root, `packages/editor/vendor/${vf}`, `/* vendor:${vf} */\n`);
  }
  const binariesDir = path.join(root, 'prebuilt-linux');
  for (const binName of RUNNER_BINARIES) {
    await writeFixture(binariesDir, binName, `#!/usr/bin/env sh\necho "${binName}:$*"\n`, true);
  }
  await writeFixture(binariesDir, 'exec-audiod', '#!/usr/bin/env sh\n', true);
  await writeFixture(binariesDir, 'exec-notify.app/Contents/MacOS/exec-notify', '#!/usr/bin/env sh\n', true);
  const nodeBinary = await writeFixture(root, 'fixtures/node-v22-linux', '#!/usr/bin/env sh\necho "v22.23.5"\n', true);
  return { root, binariesDir, nodeBinary };
}

test('stages clean x86_64 and aarch64 bundles, excludes node_modules/macOS files, and produces deterministic tar.gz', async () => {
  const fx = await createRepoFixture();
  try {
    const outOne = path.join(fx.root, 'out-one');
    const outTwo = path.join(fx.root, 'out-two');
    const first = await buildLinuxRunnerBundle({
      target: 'x86_64-unknown-linux-gnu', outDir: outOne, binariesDir: fx.binariesDir, nodeBinary: fx.nodeBinary, version: '1.2.3',
    }, { root: fx.root });
    const second = await buildLinuxRunnerBundle({
      target: 'x86_64-unknown-linux-gnu', outDir: outTwo, binariesDir: fx.binariesDir, nodeBinary: fx.nodeBinary, version: '1.2.3',
    }, { root: fx.root });
    const arm = await buildLinuxRunnerBundle({
      target: 'aarch64-unknown-linux-gnu', outDir: outOne, binariesDir: fx.binariesDir, nodeBinary: fx.nodeBinary,
    }, { root: fx.root });

    assert.equal(first.tarballSha256, second.tarballSha256);
    assert.equal(createHash('sha256').update(await readFile(first.tarballPath)).digest('hex'), first.tarballSha256);
    assert.equal(await readFile(first.checksumPath, 'utf8'), `${first.tarballSha256}  exec-runner-linux-x86_64.tar.gz\n`);
    assert.equal(first.manifest.formatVersion, 1);
    assert.equal(first.manifest.execVersion, '1.2.3');
    assert.equal(first.manifest.protocolVersion, 2529129492);
    assert.equal(first.manifest.targetTriple, 'x86_64-unknown-linux-gnu');
    assert.equal(arm.manifest.execVersion, '0.4.0');
    assert.equal(arm.manifest.targetTriple, 'aarch64-unknown-linux-gnu');

    for (const forbidden of [
      'lib/exec-harness/core/node_modules',
      'lib/exec-harness/core/package-lock.json',
      'lib/exec-harness/core/dist/node_modules',
      'lib/exec-harness/engine',
      'bin/exec-audiod',
      'exec-notify.app',
    ]) {
      await assert.rejects(lstat(path.join(first.bundleDir, forbidden)), { code: 'ENOENT' });
    }

    const extractedManifest = path.join(fx.root, 'extracted-manifest.json');
    await extractTarGzEntry(first.tarballPath, 'manifest.json', extractedManifest);
    assert.deepEqual(JSON.parse(await readFile(extractedManifest, 'utf8')), first.manifest);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test('stages 0755 exec-media wrapper and hardened systemd user unit template', async () => {
  const fx = await createRepoFixture();
  try {
    const built = await buildLinuxRunnerBundle({
      target: 'x86_64-unknown-linux-gnu', outDir: path.join(fx.root, 'out'), binariesDir: fx.binariesDir, nodeBinary: fx.nodeBinary, version: '0.9.1',
    }, { root: fx.root });

    const wrapperPath = path.join(built.bundleDir, 'bin/exec-media');
    const wrapperStat = await lstat(wrapperPath);
    assert.equal(wrapperStat.isFile(), true);
    assert.equal(wrapperStat.mode & 0o777, 0o755);
    assert.equal(await readFile(wrapperPath, 'utf8'), EXEC_MEDIA_WRAPPER);
    assert.match(EXEC_MEDIA_WRAPPER, /exec "\$DIR\/execd" media "\$@"/u);

    const unit = await readFile(path.join(built.bundleDir, 'share/systemd/execd.service.template'), 'utf8');
    assert.match(unit, /ExecStart=%h\/\.local\/share\/exec\/current\/bin\/execd --runner-mode --data-root %h\/\.local\/share\/exec\/data --home-root %h\/exec/u);
    assert.match(unit, /Restart=always/u);
    assert.match(unit, /RestartSec=2/u);
    assert.match(unit, /Environment=PATH=%h\/\.local\/bin:\/usr\/local\/bin:\/usr\/bin:\/bin/u);
    assert.match(unit, /NoNewPrivileges=false/u);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test('verifyLinuxRunnerBundle rejects tampered digests and forbidden core/node_modules', async () => {
  const fx = await createRepoFixture();
  try {
    const built = await buildLinuxRunnerBundle({
      target: 'x86_64-unknown-linux-gnu', outDir: path.join(fx.root, 'out'), binariesDir: fx.binariesDir, nodeBinary: fx.nodeBinary, version: '1.0.0',
    }, { root: fx.root });

    await writeFile(path.join(built.bundleDir, 'lib/exec-harness/core/package.json'), '{"tampered":true}\n');
    await assert.rejects(verifyLinuxRunnerBundle(built.bundleDir), /do not match manifest\.json/u);

    await mkdir(path.join(built.bundleDir, 'lib/exec-harness/core/node_modules/pkg'), { recursive: true });
    await assert.rejects(verifyLinuxRunnerBundle(built.bundleDir), /Forbidden path present/u);
  } finally {
    await rm(fx.root, { recursive: true, force: true });
  }
});

test('parseRunnerBundleArgs validates CLI flags and stagePinnedNodeBinary enforces SHA-256', async () => {
  const parsed = parseRunnerBundleArgs(['--target', 'aarch64-unknown-linux-gnu', '--out-dir', '/tmp/bundle-out', '--download-node', '--version', '2.0.0-rc.1']);
  assert.equal(parsed.target, 'aarch64-unknown-linux-gnu');
  assert.equal(parsed.downloadNode, true);
  assert.throws(() => parseRunnerBundleArgs(['--target', 'x86_64-apple-darwin', '--out-dir', '/tmp/x']), /Unsupported Linux target/u);
  assert.throws(() => parseRunnerBundleArgs(['--target', 'x86_64-unknown-linux-gnu', '--out-dir', '/tmp/x', '--version', 'bad']), /Invalid semver/u);
  assert.throws(() => parseRunnerBundleArgs(['--target', 'x86_64-unknown-linux-gnu', '--out-dir', '/tmp/x', '--node-binary', '/tmp/n', '--download-node']), /not both/u);

  const cacheDir = await mkdtemp(path.join(tmpdir(), 'exec-node-cache-'));
  try {
    const entryName = `node-v${PINNED_NODE_VERSION}-linux-x64/bin/node`;
    const body = Buffer.from('#!/usr/bin/env sh\necho pinned\n', 'utf8');
    const pad = Buffer.alloc((512 - (body.length % 512)) % 512);
    const tarGz = gzipSync(Buffer.concat([ustarHeader(entryName, body.length, 0o755, '0'), body, pad, Buffer.alloc(1024)]));
    const tarSha = createHash('sha256').update(tarGz).digest('hex');
    await assert.rejects(
      stagePinnedNodeBinary('x86_64-unknown-linux-gnu', cacheDir, {
        fetchImpl: async () => ({ ok: true, status: 200, body: Readable.from([tarGz]) }),
        baseUrl: 'https://fixture.invalid/dist',
      }),
      /Pinned Node SHA-256 mismatch/u,
    );
    const stagedNode = await stagePinnedNodeBinary('x86_64-unknown-linux-gnu', cacheDir, {
      fetchImpl: async () => ({ ok: true, status: 200, body: Readable.from([tarGz]) }),
      baseUrl: 'https://fixture.invalid/dist',
      expectedSha256: tarSha,
    });
    assert.equal(await readFile(stagedNode, 'utf8'), '#!/usr/bin/env sh\necho pinned\n');
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});

test('desktop release resources require both matching archives and preserve the previous set on checksum failure', async () => {
  const fixture = await createRepoFixture();
  const inputDirectory = path.join(fixture.root, 'input');
  const outputDirectory = path.join(fixture.root, 'resources/linux-runner');
  const options = { root: fixture.root, inputDirectory, outputDirectory };
  try {
    for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']) {
      await buildLinuxRunnerBundle({
        target, outDir: inputDirectory, binariesDir: fixture.binariesDir, nodeBinary: fixture.nodeBinary,
      }, { root: fixture.root });
    }
    await stageLinuxRunnerResources(options);
    const index = path.join(outputDirectory, 'manifest.json');
    const previous = await readFile(index, 'utf8');
    const manifest = JSON.parse(previous);
    assert.equal(manifest.execVersion, '0.4.0');
    assert.deepEqual(manifest.artifacts.map(({ architecture }) => architecture), ['x86_64', 'aarch64']);
    for (const { archive, sha256 } of manifest.artifacts) {
      assert.equal(await readFile(path.join(outputDirectory, archive + '.sha256'), 'utf8'), sha256 + '  ' + archive + '\n');
    }
    await writeFile(path.join(inputDirectory, manifest.artifacts[1].archive), 'incorrect fixture archive');
    await assert.rejects(stageLinuxRunnerResources(options), /checksum mismatch/);
    assert.equal(await readFile(index, 'utf8'), previous);
  } finally {
    await rm(fixture.root, { recursive: true, force: true });
  }
});
