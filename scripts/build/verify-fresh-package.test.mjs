import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { resolveConfig } from '../../apps/desktop/node_modules/vite/dist/node/index.js';
import {
  freshPackagePlan, parseFreshPackageArguments, SLICE1_BUNDLE_CEILINGS,
  SLICE2_BUNDLE_CEILINGS, verifySlice1BundleCeilings, verifySlice2BundleCeilings,
} from '../ci/verify-fresh-package.mjs';
import { createPackageManifest, verifyPackagedAppAgainstManifest } from './package-manifest.mjs';
import {
  ALL_RUST_DSYM_BINARIES, archiveBundleDsyms, archiveRollbackArtifact,
  DESKTOP_DSYM_BINARIES, pairBinaryAndDsymUuids, parseDwarfdumpUuids, signPackagedAppBundle,
} from './sign-app-bundle.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

test('desktop Vite static asset plugins honor isolated --outDir without writing to workspace dist', async (t) => {
  const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-vite-outdir-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const isolatedFrontend = path.join(sandbox, 'frontend');
  await mkdir(isolatedFrontend, { recursive: true });
  const workspaceDist = path.join(repoRoot, 'apps/desktop/dist');
  const workspaceMaterialExisted = existsSync(path.join(workspaceDist, 'material-icons'));
  const resolved = await resolveConfig({
    configFile: path.join(repoRoot, 'apps/desktop/vite.config.ts'),
    logLevel: 'silent',
    build: { outDir: isolatedFrontend, emptyOutDir: true },
  }, 'build');

  try {
    for (const pluginName of ['material-icons-assets', 'pdfjs-assets', 'harness-assets']) {
      const plugin = resolved.plugins.find((entry) => entry.name === pluginName);
      assert.ok(plugin && typeof plugin.closeBundle === 'function', `missing ${pluginName}`);
      await plugin.closeBundle.call({});
    }
    assert.equal(existsSync(path.join(isolatedFrontend, 'material-icons/folder.svg')), true);
    assert.equal(existsSync(path.join(isolatedFrontend, 'pdfjs/standard_fonts')), true);
    assert.equal(existsSync(path.join(isolatedFrontend, 'pdfjs/cmaps')), true);
    assert.equal(existsSync(path.join(isolatedFrontend, 'harness-assets')), true);
  } finally {
    if (!workspaceMaterialExisted && existsSync(workspaceDist)) {
      await rm(workspaceDist, { recursive: true, force: true });
    }
  }
});

test('freshPackagePlan isolates directories, pairs target/arch, and parses cross-target options', () => {
  const workDir = '/private/tmp/fresh-pkg-fixture';
  const plan = freshPackagePlan(
    repoRoot, workDir, 'aarch64-apple-darwin', 'arm64', { mode: 'local', identity: '-' },
    { PATH: '/usr/bin:/bin', APPLE_ID: 'secret@example.com', APPLE_PASSWORD: 'secret', APPLE_API_KEY: 'key' },
    { nodeRuntimePath: '/opt/node/bin/node' },
  );

  assert.equal(plan.tauriConfigValue.build.frontendDist, `${workDir}/frontend`);
  assert.equal(plan.tauriConfigValue.build.beforeBuildCommand, '');
  assert.equal(plan.tauriConfigValue.bundle.resources['resources/exec-harness'], null);
  assert.equal(plan.tauriConfigValue.bundle.resources['resources/exec-notify.app'], null);
  assert.equal(plan.tauriConfigValue.bundle.resources['resources/exec-media.app'], null);
  assert.equal(plan.tauriConfigValue.bundle.resources[`${workDir}/resources/exec-harness`], 'exec-harness');
  assert.equal(plan.tauriConfigValue.bundle.resources[`${workDir}/resources/exec-notify.app`], 'exec-notify.app');
  assert.equal(plan.tauriConfigValue.bundle.resources[`${workDir}/resources/exec-media.app`], 'exec-media.app');
  assert.deepEqual(plan.tauriConfigValue.bundle.externalBin, [
    `${workDir}/binaries/execd`, `${workDir}/binaries/exec-mcp`,
    `${workDir}/binaries/exec-memoryd`, `${workDir}/binaries/exec-memory-ingest`,
  ]);
  assert.equal(plan.tauriBuildEnv.APPLE_ID, undefined);
  assert.equal(plan.tauriBuildEnv.APPLE_PASSWORD, undefined);
  assert.equal(plan.tauriBuildEnv.APPLE_API_KEY, undefined);
  assert.notEqual(plan.cargoTargetDir, path.join(repoRoot, 'apps/desktop/src-tauri/target'));
  assert.notEqual(plan.engineTargetDir, path.join(repoRoot, 'packages/engine/target'));
  assert.equal(plan.engineEnv.EXEC_ENGINE_CARGO_TARGET_DIR, plan.engineTargetDir);
  assert.equal(plan.nodeRuntimePath, '/opt/node/bin/node');
  assert.equal(plan.engineDsymDirectory, path.join(plan.engineTargetDir, 'aarch64-apple-darwin/release'));
  assert.equal(plan.archivedDsymDirectory, `${workDir}/dsyms`);
  assert.throws(() => freshPackagePlan(repoRoot, workDir, 'aarch64-apple-darwin', 'x86_64', { mode: 'local', identity: '-' }), /requires architecture arm64/);
  assert.throws(() => freshPackagePlan(repoRoot, workDir, 'x86_64-apple-darwin', 'arm64', { mode: 'local', identity: '-' }), /requires architecture x86_64/);
  assert.deepEqual(
    parseFreshPackageArguments(['--target', 'x86_64-apple-darwin', '--node-runtime', '/opt/node-x64/bin/node']),
    { keepWorkDir: false, manifestOut: null, nodeRuntimePath: '/opt/node-x64/bin/node', outputApp: null, rollbackDir: null, targetTriple: 'x86_64-apple-darwin', workDir: null },
  );
  const releasePlan = freshPackagePlan(
    repoRoot, workDir, 'aarch64-apple-darwin', 'arm64', { mode: 'release', identity: 'Developer ID Application: Exec' },
    { PATH: '/usr/bin:/bin', APPLE_ID: 'secret@example.com', APPLE_PASSWORD: 'secret', APPLE_API_KEY: 'key', APPLE_API_ISSUER: 'issuer', APPLE_API_KEY_PATH: '/secret/AuthKey.p8' },
  );
  for (const key of ['APPLE_ID', 'APPLE_PASSWORD', 'APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH']) {
    assert.equal(releasePlan.tauriBuildEnv[key], undefined, `expected ${key} stripped in release mode`);
  }
  assert.throws(() => parseFreshPackageArguments(['--output-app', '/Applications/Exec.app']), /dedicated staging directory/);
  assert.throws(() => parseFreshPackageArguments(['--output-app', path.join(os.homedir(), 'Applications/Exec.app')]), /dedicated staging directory/);
  assert.throws(() => parseFreshPackageArguments(['--output-app', '/tmp/Exec.app']), /dedicated staging directory/);
  assert.throws(() => parseFreshPackageArguments(['--output-app', path.join(os.tmpdir(), 'Exec.app')]), /dedicated staging directory/);
  assert.throws(() => parseFreshPackageArguments(['--output-app', '/tmp/not-an-app']), /\.app bundle/);
  assert.equal(
    parseFreshPackageArguments(['--output-app', '/tmp/isolated-bundle-out/Exec.app']).outputApp,
    '/tmp/isolated-bundle-out/Exec.app',
  );
});

test('manifest verifier and archiveBundleDsyms pair all 6 Rust dSYMs before strip -x / codesign', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-manifest-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const frontendDist = path.join(root, 'frontend');
  const coreDist = path.join(root, 'core-dist');
  const studioDist = path.join(root, 'studio-dist');
  const desktopDsymDir = path.join(root, 'desktop-release');
  const engineDsymDir = path.join(root, 'engine-release');
  const dsymDir = path.join(root, 'dsyms');
  const app = path.join(root, 'Exec.app');
  const nonceKey = '/__exec_fresh_frontend_fixture123.txt';

  await mkdir(path.join(frontendDist, 'assets'), { recursive: true });
  await writeFile(path.join(frontendDist, 'assets/console-fresh.js'), 'console.log("fresh");\n');
  await writeFile(path.join(frontendDist, nonceKey.slice(1)), 'sha\n');
  await mkdir(coreDist, { recursive: true });
  await writeFile(path.join(coreDist, 'main.js'), 'export const v = 1;\n');
  await mkdir(studioDist, { recursive: true });
  await writeFile(path.join(studioDist, 'host.mjs'), 'export const s = 1;\n');

  const macos = path.join(app, 'Contents/MacOS');
  const harness = path.join(app, 'Contents/Resources/exec-harness');
  await mkdir(macos, { recursive: true });
  await mkdir(path.join(harness, 'core/dist'), { recursive: true });
  await mkdir(path.join(harness, 'studio'), { recursive: true });
  await mkdir(path.join(harness, 'engine/target/release'), { recursive: true });
  await writeFile(path.join(harness, 'core/package.json'), '{"name":"exec-core"}\n');
  await writeFile(path.join(harness, 'core/dist/main.js'), 'export const v = 1;\n');
  await writeFile(path.join(harness, 'studio/host.mjs'), 'export const s = 1;\n');
  for (const helper of ['exec-notify', 'exec-media']) {
    await mkdir(path.join(app, `Contents/Resources/${helper}.app/Contents/MacOS`), { recursive: true });
    await writeFile(path.join(app, `Contents/Resources/${helper}.app/Contents/Info.plist`), '<plist/>\n');
    await writeFile(path.join(app, `Contents/Resources/${helper}.app/Contents/MacOS/${helper}`), `BIN:${helper}`);
  }
  const mediaResources = path.join(app, 'Contents/Resources/exec-media.app/Contents/Resources');
  await mkdir(mediaResources, { recursive: true });
  await copyFile(path.join(repoRoot, 'apps/desktop/native/exec-media/Resources/exec-export-watermark.png'), path.join(mediaResources, 'exec-export-watermark.png'));
  const embeddedKeys = [
    nonceKey, '/assets/console-fresh.js', '/material-icons/folder.svg', '/pdfjs/standard_fonts', '/studio/canvaskit.wasm',
  ].join('\0');
  await writeFile(path.join(macos, 'app-native'), `MACHO\0${embeddedKeys}\0`);
  for (const bin of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    await writeFile(path.join(macos, bin), `BIN:${bin}`);
  }
  await writeFile(path.join(harness, 'node'), 'BIN:node');
  await writeFile(path.join(harness, 'engine/target/release/exec-audiod'), 'BIN:audiod');

  await mkdir(path.join(desktopDsymDir, 'deps'), { recursive: true });
  await mkdir(path.join(engineDsymDir, 'deps'), { recursive: true });
  const { symlink } = await import('node:fs/promises');
  for (const rustBin of ALL_RUST_DSYM_BINARIES) {
    const srcRoot = rustBin === 'exec-audiod' ? engineDsymDir : desktopDsymDir;
    const realDsym = path.join(srcRoot, 'deps', `${rustBin.replaceAll('-', '_')}-deadbeef.dSYM`);
    await mkdir(realDsym, { recursive: true });
    await writeFile(path.join(realDsym, 'dwarf'), rustBin);
    await symlink(`deps/${path.basename(realDsym)}`, path.join(srcRoot, `${rustBin}.dSYM`));
  }

  const orderedOps = [];
  await archiveBundleDsyms({
    desktopDsymDir, engineDsymDir, outputDsymDir: dsymDir,
    run: async (_cmd, args) => {
      orderedOps.push(`archive:${path.basename(args[1])}`);
      await mkdir(args[1], { recursive: true });
      await writeFile(path.join(args[1], 'dwarf'), await readFile(path.join(args[0], 'dwarf')));
    },
  });
  await signPackagedAppBundle(app, {
    mode: 'local', identity: '-', entitlementsPath: path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/node.plist'),
    run: async (cmd, args) => { orderedOps.push(`${path.basename(cmd)}:${args.join(' ')}`); },
  });
  const lastArchive = orderedOps.findLastIndex((op) => op.startsWith('archive:'));
  const firstStrip = orderedOps.findIndex((op) => op.startsWith('strip:'));
  const firstCodesign = orderedOps.findIndex((op) => op.startsWith('codesign:'));
  assert.equal(DESKTOP_DSYM_BINARIES.length, 5);
  assert.ok(lastArchive === 5 && firstStrip > lastArchive && firstCodesign > firstStrip);
  const producerSrc = await readFile(path.join(repoRoot, 'scripts/ci/verify-fresh-package.mjs'), 'utf8');
  assert.ok(producerSrc.indexOf('await archiveBundleDsyms(') < producerSrc.indexOf('await signPackagedAppBundle('));

  const fakeUuidFor = (target) => {
    const raw = path.basename(target).replace(/^Exec$/, 'execd').replace(/\.dSYM$/, '').replace(/-[0-9a-f]+$/, '').replaceAll('_', '-');
    const hex = Buffer.from(raw.padEnd(16, 'x').slice(0, 16)).toString('hex').toUpperCase();
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  };
  const fakeRun = async (cmd, args) => {
    if (cmd === 'git' && args[0] === 'rev-parse') return { stdout: `${'a'.repeat(40)}\n` };
    if (cmd === 'git' && args[0] === 'status') return { stdout: '' };
    if (cmd === '/usr/bin/dwarfdump') return { stdout: `UUID: ${fakeUuidFor(args[1])} (arm64) ${args[1]}\n` };
    throw new Error(`Unexpected command: ${cmd}`);
  };

  assert.deepEqual(
    parseDwarfdumpUuids('UUID: 11223344-5566-7788-99AA-BBCCDDEEFF00 (arm64) /tmp/app\n'),
    { arm64: '11223344-5566-7788-99AA-BBCCDDEEFF00' },
  );
  assert.throws(() => pairBinaryAndDsymUuids({}, { arm64: 'AAA' }, 'app-native'), /Missing Mach-O UUID/);
  assert.throws(() => pairBinaryAndDsymUuids({ arm64: 'AAA' }, { arm64: 'BBB' }, 'app-native'), /mismatch/);

  const manifest = await createPackageManifest({
    repoRoot, app, targetTriple: 'aarch64-apple-darwin', architecture: 'arm64',
    signingMode: 'local', signingIdentity: '-', frontendDist, nonceAssetKey: nonceKey,
    coreDist, studioDist, dsymDirectory: dsymDir, run: fakeRun,
  });

  assert.ok(manifest.lockfiles['packages/editor/package-lock.json']);
  assert.ok(manifest.lockfiles['packages/editor/vendor.lock.json']);
  assert.ok(manifest.inputs.mediaApp.watermarkSha256 && manifest.inputs.mediaApp.treeSha256);
  assert.deepEqual(manifest.binaries.find(({ relativePath }) => relativePath === 'Contents/MacOS/Exec')?.dsymUuids, { arm64: fakeUuidFor('execd.dSYM') });
  await verifyPackagedAppAgainstManifest(app, manifest, { staleSentinels: ['/assets/console-stale.js'] });
  const smallerBaseline = structuredClone(manifest);
  smallerBaseline.bundleMetrics.totalLogicalBytes -= 1;
  await assert.rejects(
    verifyPackagedAppAgainstManifest(app, manifest, { staleSentinels: ['/assets/console-stale.js'], baselineManifest: smallerBaseline }),
    /Zero-growth bundle size ledger failed[\s\S]*totalLogicalBytes/,
  );
  assert.doesNotThrow(() => verifySlice2BundleCeilings(manifest));
  for (const [key, limit] of [['totalLogicalBytes', SLICE2_BUNDLE_CEILINGS.maxTotalLogicalBytes], ['mediaLogicalBytes', SLICE2_BUNDLE_CEILINGS.maxMediaLogicalBytes]]) {
    assert.throws(() => verifySlice2BundleCeilings({ ...manifest, bundleMetrics: { ...manifest.bundleMetrics, [key]: limit + 1 } }), /Slice 2 ceiling/);
  }
  // Stale workspace dist embedded instead of isolated frontendDist must fail closed.
  await writeFile(path.join(macos, 'app-native'), `MACHO\0${embeddedKeys}\0/assets/console-stale.js\0`);
  const badHashManifest = {
    ...manifest,
    binaries: [
      { ...manifest.binaries[0], sha256: (await createPackageManifest({
        repoRoot, app, targetTriple: 'aarch64-apple-darwin', architecture: 'arm64',
        signingMode: 'local', signingIdentity: '-', frontendDist, nonceAssetKey: nonceKey,
        coreDist, studioDist, dsymDirectory: dsymDir, run: fakeRun,
      })).binaries[0].sha256 },
      ...manifest.binaries.slice(1),
    ],
  };
  await assert.rejects(verifyPackagedAppAgainstManifest(app, badHashManifest, { staleSentinels: ['/assets/console-stale.js'] }), /stale workspace asset/);
  const packagedMediaResources = path.join(app, 'Contents/Helpers/exec-media.app/Contents/Resources');
  const watermarkSrc = path.join(repoRoot, 'apps/desktop/native/exec-media/Resources/exec-export-watermark.png');
  await writeFile(path.join(packagedMediaResources, 'exec-export-watermark.png'), 'tampered');
  await assert.rejects(verifyPackagedAppAgainstManifest(app, manifest), /Packaged exec-media watermark/);
  await copyFile(watermarkSrc, path.join(packagedMediaResources, 'exec-export-watermark.png'));
  await mkdir(path.join(app, 'Contents/Resources/exec-media.app'), { recursive: true });
  await assert.rejects(verifyPackagedAppAgainstManifest(app, manifest), /must not exist under Contents\/Resources/);
  await rm(path.join(app, 'Contents/Resources/exec-media.app'), { recursive: true, force: true });
  await writeFile(path.join(harness, 'core/dist/main.js'), 'export const v = "stale";\n');
  await assert.rejects(verifyPackagedAppAgainstManifest(app, manifest), /Packaged Core dist bytes/);
});

test('archiveRollbackArtifact retains previous complete app, dSYMs and manifest', async (t) => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-rollback-test-')));
  t.after(() => rm(root, { recursive: true, force: true }));

  const existingApp = path.join(root, 'current/Exec.app');
  const realDsym = path.join(root, 'current/deps/app_native-deadbeef.dSYM');
  const existingDsym = path.join(root, 'current/app-native.dSYM');
  const existingManifest = path.join(root, 'current/build-manifest.json');
  const rollbackDir = path.join(root, 'rollback');

  await mkdir(path.join(existingApp, 'Contents/MacOS'), { recursive: true });
  await writeFile(path.join(existingApp, 'Contents/MacOS/app-native'), 'signed-prev');
  await mkdir(realDsym, { recursive: true });
  await writeFile(path.join(realDsym, 'dwarf'), 'symbols');
  const { symlink } = await import('node:fs/promises');
  await symlink('deps/app_native-deadbeef.dSYM', existingDsym);
  await writeFile(existingManifest, '{"schemaVersion":1}\n');

  const archived = await archiveRollbackArtifact({
    existingApp, existingDsyms: [existingDsym], existingManifest, rollbackDir,
  });
  assert.equal(archived, path.join(rollbackDir, 'previous-signed-bundle'));
  assert.equal(await readFile(path.join(archived, 'Exec.app/Contents/MacOS/app-native'), 'utf8'), 'signed-prev');
  assert.equal(await readFile(path.join(archived, 'dsyms/app-native.dSYM/dwarf'), 'utf8'), 'symbols');
  assert.equal(await readFile(path.join(archived, 'build-manifest.json'), 'utf8'), '{"schemaVersion":1}\n');
});

test('verifySlice1BundleCeilings enforces Core and Studio file and byte ceilings', () => {
  const valid = {
    inputs: { studioRuntime: { fileCount: SLICE1_BUNDLE_CEILINGS.studioFileCount } },
    bundleMetrics: {
      // The four runnable entrypoints, the wake model, and package.json.
      coreFileCount: 6,
      coreLogicalBytes: 5_510_158,
      studioLogicalBytes: 18_280_211,
    },
  };
  assert.doesNotThrow(() => verifySlice1BundleCeilings(valid));
  for (const coreFileCount of [5, 7]) {
    assert.throws(() => verifySlice1BundleCeilings({ ...valid, bundleMetrics: { ...valid.bundleMetrics, coreFileCount } }), /Core file count/);
  }
  assert.throws(() => verifySlice1BundleCeilings({ ...valid, bundleMetrics: { ...valid.bundleMetrics, coreLogicalBytes: SLICE1_BUNDLE_CEILINGS.maxCoreLogicalBytes + 1 } }), /Core logical size/);
  assert.throws(() => verifySlice1BundleCeilings({ ...valid, bundleMetrics: { ...valid.bundleMetrics, studioLogicalBytes: SLICE1_BUNDLE_CEILINGS.maxStudioLogicalBytes + 1 } }), /Studio logical size/);
});
