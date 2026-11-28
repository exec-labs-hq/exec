import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import * as manifestModule from './package-manifest.mjs';
import {
  MAX_EXEC_MEDIA_LOGICAL_BYTES, assertZeroGrowthSizeLedger, compareBaselineSizeLedger,
} from './package-size-delta.mjs';

const APP_NATIVE_REL = 'Contents/MacOS/app-native';
const EXEC_MEDIA_REL = 'Contents/Resources/exec-media.app/Contents/MacOS/exec-media';

function makeManifest({
  architecture = 'arm64',
  targetTriple = 'aarch64-apple-darwin',
  appNativeBytes = 18_500_000,
  execMediaBinBytes = 240_000,
  mediaLogicalBytes = 310_000,
  frontendLogicalBytes = 4_200_000,
  totalLogicalBytes = 62_000_000,
  assetKeys = ['/assets/index-fresh.js', '/assets/index-fresh.css'],
} = {}) {
  return {
    schemaVersion: 1,
    architecture,
    targetTriple,
    inputs: {
      frontendDist: { fileCount: assetKeys.length, logicalBytes: frontendLogicalBytes, assetKeys: [...assetKeys] },
    },
    binaries: [
      { relativePath: APP_NATIVE_REL, byteLength: appNativeBytes },
      { relativePath: EXEC_MEDIA_REL, byteLength: execMediaBinBytes },
    ],
    bundleMetrics: { totalLogicalBytes, mediaLogicalBytes },
  };
}

test('zero-delta and negative-delta manifests pass and report optionalComponent separately', async (t) => {
  assert.equal(manifestModule.compareBaselineSizeLedger, compareBaselineSizeLedger);
  assert.equal(manifestModule.assertZeroGrowthSizeLedger, assertZeroGrowthSizeLedger);
  assert.equal(manifestModule.MAX_EXEC_MEDIA_LOGICAL_BYTES, MAX_EXEC_MEDIA_LOGICAL_BYTES);

  const baseline = makeManifest();
  const zeroReport = assertZeroGrowthSizeLedger(baseline, makeManifest(), {
    baselineArchiveBytes: 40_000_000, candidateArchiveBytes: 40_000_000,
  });
  assert.equal(zeroReport.ok, true);
  assert.deepEqual(zeroReport.violations, []);
  assert.deepEqual(zeroReport.deltas, {
    mainExecutableBytes: 0, execMediaBytes: 0, frontendDistBytes: 0, totalLogicalBytes: 0, archiveBytes: 0,
  });
  assert.equal('optionalComponent' in zeroReport, false);

  const shrunk = makeManifest({
    appNativeBytes: 18_499_488, execMediaBinBytes: 239_872, mediaLogicalBytes: 309_744,
    frontendLogicalBytes: 4_198_976, totalLogicalBytes: 61_997_952,
  });
  const negReport = assertZeroGrowthSizeLedger(baseline, shrunk, {
    baselineArchiveBytes: 40_000_000, candidateArchiveBytes: 39_995_904,
    optionalComponent: { downloadBytes: 612_345, installedCacheBytes: 1_845_000 },
  });
  assert.equal(negReport.ok, true);
  assert.deepEqual(negReport.deltas, {
    mainExecutableBytes: -512, execMediaBytes: -256, frontendDistBytes: -1024, totalLogicalBytes: -2048, archiveBytes: -4096,
  });
  assert.deepEqual(negReport.optionalComponent, { downloadBytes: 612_345, installedCacheBytes: 1_845_000 });

  const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-size-ledger-comp-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  await writeFile(path.join(sandbox, 'motion3d-runtime.iife.js'), 'x'.repeat(1024));
  await writeFile(path.join(sandbox, 'manifest.json'), '{}');
  const dirReport = assertZeroGrowthSizeLedger(baseline, makeManifest(), { componentDir: sandbox });
  assert.deepEqual(dirReport.optionalComponent, { downloadBytes: 1026, installedCacheBytes: 1026 });
});

test('fail-before-fix +1 byte fixtures deterministically fail every zero-growth ledger gate', () => {
  const baseline = makeManifest();
  const cases = [
    ['mainExecutable +1B', makeManifest({ appNativeBytes: 18_500_001 }), {}, 'mainExecutableBytes', /mainExecutable \(Contents\/MacOS\/app-native\) grew by \+1 B/],
    ['exec-media bin +1B', makeManifest({ execMediaBinBytes: 240_001 }), {}, 'execMediaBytes', /execMedia binary .* grew by \+1 B/],
    ['exec-media logical +1B', makeManifest({ mediaLogicalBytes: 310_001 }), {}, 'execMediaBytes', /execMedia bundleMetrics\.mediaLogicalBytes grew by \+1 B/],
    ['frontendDist +1B', makeManifest({ frontendLogicalBytes: 4_200_001 }), {}, 'frontendDistBytes', /frontendDist logicalBytes grew by \+1 B/],
    ['totalLogicalBytes +1B', makeManifest({ totalLogicalBytes: 62_000_001 }), {}, 'totalLogicalBytes', /baseAppPayload \(bundleMetrics\.totalLogicalBytes\) grew by \+1 B/],
    ['candidateArchiveBytes +1B', makeManifest(), { baselineArchiveBytes: 40_000_000, candidateArchiveBytes: 40_000_001 }, 'archiveBytes', /archiveBytes grew by \+1 B/],
  ];

  for (const [name, candidate, options, deltaKey, pattern] of cases) {
    const report = compareBaselineSizeLedger(baseline, candidate, options);
    assert.equal(report.ok, false, `expected ${name} to fail`);
    assert.equal(report.deltas[deltaKey], 1, `expected +1 delta for ${name}`);
    assert.ok(report.violations.some((msg) => pattern.test(msg)), `missing violation for ${name}: ${report.violations.join('; ')}`);
    assert.throws(() => assertZeroGrowthSizeLedger(baseline, candidate, options), pattern);
  }
});

test('exec-media exceeding 512 KiB (524_289 B) fails even when baseline also exceeded it', () => {
  assert.equal(MAX_EXEC_MEDIA_LOGICAL_BYTES, 524_288);
  const atCeiling = makeManifest({ execMediaBinBytes: 524_288, mediaLogicalBytes: 524_288 });
  assert.equal(assertZeroGrowthSizeLedger(atCeiling, makeManifest({ execMediaBinBytes: 524_288, mediaLogicalBytes: 524_288 })).ok, true);

  for (const [override, pattern] of [
    [{ execMediaBinBytes: 524_289 }, /execMedia binary .* 524289 B exceeded 524288 B ceiling/],
    [{ mediaLogicalBytes: 524_289 }, /execMedia bundleMetrics\.mediaLogicalBytes 524289 B exceeded 524288 B ceiling/],
  ]) {
    const report = compareBaselineSizeLedger(makeManifest(override), makeManifest(override));
    assert.equal(report.ok, false);
    assert.ok(report.violations.some((v) => pattern.test(v)));
    assert.throws(() => assertZeroGrowthSizeLedger(makeManifest(override), makeManifest(override)), pattern);
  }
});

test('architecture and targetTriple mismatches fail cleanly', () => {
  const armBase = makeManifest({ architecture: 'arm64', targetTriple: 'aarch64-apple-darwin' });
  const x64Cand = makeManifest({ architecture: 'x86_64', targetTriple: 'x86_64-apple-darwin' });
  const report = compareBaselineSizeLedger(armBase, x64Cand);
  assert.equal(report.ok, false);
  assert.ok(report.violations.some((v) => /Architecture mismatch: baseline=arm64 candidate=x86_64/.test(v)));
  assert.ok(report.violations.some((v) => /Target triple mismatch: baseline=aarch64-apple-darwin candidate=x86_64-apple-darwin/.test(v)));
  assert.throws(() => assertZeroGrowthSizeLedger(armBase, x64Cand), /Architecture mismatch/);
});

test('embedding forbidden 3D runtime artifacts in assetKeys, mainBytes, frontendDist, or app fails', async (t) => {
  const baseline = makeManifest();
  for (const key of ['studio/video/motion3d-runtime.iife.js', 'three.min.js', 'product-orbit.glb', 'presets.json', '/studio/video/presets.json']) {
    const cand = makeManifest({ assetKeys: ['/assets/index-fresh.js', key] });
    assert.equal(compareBaselineSizeLedger(baseline, cand).ok, false, `expected assetKey ${key} to fail`);
    assert.throws(() => assertZeroGrowthSizeLedger(baseline, cand), /forbidden 3D runtime artifact/);
  }

  for (const marker of ['/studio/video/motion3d-runtime.iife.js', 'three.min.js', '/studio/video/product-orbit.glb', '/studio/video/presets.json']) {
    const mainBytes = Buffer.from(`MACHO\0/assets/index-fresh.js\0${marker}\0`, 'utf8');
    assert.equal(compareBaselineSizeLedger(baseline, makeManifest(), { mainBytes }).ok, false, `expected marker ${marker} to fail`);
    assert.throws(() => assertZeroGrowthSizeLedger(baseline, makeManifest(), { mainBytes }), /Main executable embeds forbidden 3D runtime marker/);
  }

  const sandbox = await realpath(await mkdtemp(path.join(os.tmpdir(), 'exec-size-forbidden-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const forbiddenRelFiles = [
    'studio/video/motion3d-runtime.iife.js',
    'studio/video/three.min.js',
    'studio/video/product-orbit.glb',
    'studio/video/presets.json',
  ];
  for (const [idx, relFile] of forbiddenRelFiles.entries()) {
    const appDir = path.join(sandbox, `app-${idx}.app`);
    await mkdir(path.dirname(path.join(appDir, 'Contents/Resources', relFile)), { recursive: true });
    await writeFile(path.join(appDir, 'Contents/Resources', relFile), 'forbidden');
    assert.equal(compareBaselineSizeLedger(baseline, makeManifest(), { app: appDir }).ok, false);
    assert.throws(() => assertZeroGrowthSizeLedger(baseline, makeManifest(), { app: appDir }), /Packaged app contains forbidden 3D runtime file/);

    const distDir = path.join(sandbox, `dist-${idx}`);
    await mkdir(path.dirname(path.join(distDir, relFile)), { recursive: true });
    await writeFile(path.join(distDir, relFile), 'forbidden');
    assert.equal(compareBaselineSizeLedger(baseline, makeManifest(), { frontendDist: distDir }).ok, false);
    assert.throws(() => assertZeroGrowthSizeLedger(baseline, makeManifest(), { frontendDist: distDir }), /frontendDist contains forbidden 3D runtime file/);
  }
});
