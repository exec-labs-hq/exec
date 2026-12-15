import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

import { MEDIA_WATERMARK_SOURCE, PACKAGING_LOCKFILES } from './fresh-package-plan.mjs';
import { verifyRecordedLinuxRunnerResources } from './package-linux-resources.mjs';
import {
  MAX_EXEC_MEDIA_LOGICAL_BYTES,
  assertZeroGrowthSizeLedger,
  compareBaselineSizeLedger,
} from './package-size-delta.mjs';
import {
  collectDirtyInputDigest,
  defaultManifestRun,
  hashDirectoryTree,
  hashFile,
} from './package-tree-hash.mjs';
import {
  ALL_RUST_DSYM_BINARIES,
  MACOS_DAEMON_FILENAME,
  extractMachOUuids,
  pairBinaryAndDsymUuids,
  resolveContainedDsym,
} from './sign-app-bundle.mjs';

export {
  MAX_EXEC_MEDIA_LOGICAL_BYTES,
  assertZeroGrowthSizeLedger,
  collectDirtyInputDigest,
  compareBaselineSizeLedger,
  hashDirectoryTree,
  hashFile,
};

const PACKAGED_DAEMON_PATH = `Contents/MacOS/${MACOS_DAEMON_FILENAME}`;
const dsymName = (relativePath) => (relativePath === PACKAGED_DAEMON_PATH ? 'execd' : path.basename(relativePath));
export const DESKTOP_RUST_DSYM_BINARIES = new Set(ALL_RUST_DSYM_BINARIES);
export const PACKAGED_MACHO_BINARIES = Object.freeze([
  'Contents/MacOS/app-native',
  PACKAGED_DAEMON_PATH,
  'Contents/MacOS/exec-mcp',
  'Contents/MacOS/exec-memoryd',
  'Contents/MacOS/exec-memory-ingest',
  'Contents/Helpers/exec-notify.app/Contents/MacOS/exec-notify',
  'Contents/Helpers/exec-media.app/Contents/MacOS/exec-media',
  'Contents/Resources/exec-harness/node',
  'Contents/Resources/exec-harness/engine/target/release/exec-audiod',
]);
const PACKAGED_OSS_BINARIES = Object.freeze([
  'Contents/Resources/oss-runtime/bin/exec-api',
  'Contents/Resources/oss-runtime/postgres/bin/postgres',
  'Contents/Resources/oss-runtime/postgres/bin/initdb',
  'Contents/Resources/oss-runtime/postgres/bin/pg_dump',
  'Contents/Resources/oss-runtime/postgres/bin/psql',
]);

async function detectOssRuntimeDir(contents) {
  const candidate = path.join(contents, 'Resources', 'oss-runtime');
  const meta = await lstat(candidate).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!meta) return null;
  if (!meta.isDirectory() || meta.isSymbolicLink()) {
    throw new Error(`Expected ordinary directory for packaged oss-runtime: ${candidate}`);
  }
  return candidate;
}

export async function createPackageManifest({
  repoRoot, app, mainExecutable = 'app-native', targetTriple, architecture,
  signingMode, signingIdentity, frontendDist, nonceAssetKey, coreDist, studioDist,
  dsymDirectory = null, run = defaultManifestRun,
}) {
  const [{ stdout: headStdout }, dirtyInputDigest, frontendTree, coreDistTree, studioTree] = await Promise.all([
    run('git', ['rev-parse', '--verify', 'HEAD'], { cwd: repoRoot, timeout: 10_000 }),
    collectDirtyInputDigest(repoRoot, run),
    hashDirectoryTree(frontendDist),
    hashDirectoryTree(coreDist),
    hashDirectoryTree(studioDist),
  ]);
  const lockfiles = {};
  for (const rel of PACKAGING_LOCKFILES) lockfiles[rel] = (await hashFile(path.join(repoRoot, rel))).sha256;

  const contents = path.join(app, 'Contents');
  const ossRuntimeDir = await detectOssRuntimeDir(contents);
  const notifyPlist = path.join(contents, 'Helpers', 'exec-notify.app', 'Contents', 'Info.plist');
  const mediaPlist = path.join(contents, 'Helpers', 'exec-media.app', 'Contents', 'Info.plist');
  const mediaWatermark = path.join(contents, 'Helpers', 'exec-media.app', 'Contents', 'Resources', 'exec-export-watermark.png');
  const [sourceWatermark, stagedWatermark] = await Promise.all([
    hashFile(path.join(repoRoot, MEDIA_WATERMARK_SOURCE)),
    hashFile(mediaWatermark),
  ]);
  if (stagedWatermark.sha256 !== sourceWatermark.sha256) {
    throw new Error('Packaged exec-media watermark does not match source watermark.');
  }
  const baseBinaryPaths = mainExecutable === 'app-native'
    ? PACKAGED_MACHO_BINARIES
    : [`Contents/MacOS/${mainExecutable}`, ...PACKAGED_MACHO_BINARIES.slice(1)];
  const binaryRelPaths = ossRuntimeDir ? [...baseBinaryPaths, ...PACKAGED_OSS_BINARIES] : baseBinaryPaths;
  const binaries = [];
  for (const relativePath of binaryRelPaths) {
    const fullPath = path.join(app, relativePath);
    const digest = await hashFile(fullPath);
    const uuids = await extractMachOUuids(fullPath, run);
    if (!uuids[architecture]) {
      throw new Error(`Missing ${String(architecture)} Mach-O UUID for ${relativePath}`);
    }
    const base = dsymName(relativePath);
    let dsymUuids = null;
    if (dsymDirectory && !relativePath.startsWith('Contents/Resources/oss-runtime/')) {
      const candidateDsym = path.join(dsymDirectory, `${base}.dSYM`);
      const resolvedDsym = await resolveContainedDsym(candidateDsym, dsymDirectory);
      if (resolvedDsym || DESKTOP_RUST_DSYM_BINARIES.has(base)) {
        if (!resolvedDsym) throw new Error(`Missing required dSYM bundle at ${candidateDsym}`);
        dsymUuids = pairBinaryAndDsymUuids(uuids, await extractMachOUuids(resolvedDsym, run), relativePath);
      }
    }
    binaries.push({
      relativePath, sha256: digest.sha256, byteLength: digest.byteLength,
      allocatedBytes: digest.allocatedBytes, archs: Object.keys(uuids).sort(), uuids, dsymUuids,
    });
  }

  const [totalTree, coreTree, studioBundledTree, macosTree, notifyTree, mediaTree, ossTree] = await Promise.all([
    hashDirectoryTree(app),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'core')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'studio')),
    hashDirectoryTree(path.join(contents, 'MacOS')),
    hashDirectoryTree(path.join(contents, 'Helpers', 'exec-notify.app')),
    hashDirectoryTree(path.join(contents, 'Helpers', 'exec-media.app')),
    ossRuntimeDir ? hashDirectoryTree(ossRuntimeDir) : Promise.resolve(null),
  ]);
  const nodeDigest = await hashFile(path.join(contents, 'Resources', 'exec-harness', 'node'));
  const engineDigest = await hashFile(path.join(contents, 'Resources/exec-harness/engine/target/release/exec-audiod'));

  return {
    schemaVersion: 1,
    builtAt: new Date().toISOString(),
    gitSha: headStdout.trim(),
    dirtyInputDigest,
    targetTriple,
    architecture,
    signingMode,
    signingIdentity,
    nodeVersion: process.version,
    lockfiles,
    inputs: {
      frontendDist: {
        fileCount: frontendTree.fileCount,
        logicalBytes: frontendTree.logicalBytes,
        treeSha256: frontendTree.treeSha256,
        nonceAssetKey,
        assetKeys: frontendTree.entries.filter((e) => e.path.startsWith('assets/')).map((e) => `/${e.path}`),
      },
      harnessCoreDist: {
        fileCount: coreDistTree.fileCount,
        logicalBytes: coreDistTree.logicalBytes,
        treeSha256: coreDistTree.treeSha256,
      },
      studioRuntime: {
        fileCount: studioBundledTree.fileCount,
        logicalBytes: studioBundledTree.logicalBytes,
        treeSha256: studioBundledTree.treeSha256,
        sourceDistTreeSha256: studioTree.treeSha256,
      },
      notifyApp: { infoPlistSha256: (await hashFile(notifyPlist)).sha256 },
      mediaApp: {
        infoPlistSha256: (await hashFile(mediaPlist)).sha256,
        watermarkSha256: sourceWatermark.sha256,
        treeSha256: mediaTree.treeSha256,
      },
      ...(ossTree ? {
        ossRuntime: {
          fileCount: ossTree.fileCount,
          logicalBytes: ossTree.logicalBytes,
          treeSha256: ossTree.treeSha256,
        },
      } : {}),
    },
    binaries,
    bundleMetrics: {
      totalLogicalBytes: totalTree.logicalBytes,
      totalAllocatedBytes: totalTree.allocatedBytes,
      coreLogicalBytes: coreTree.logicalBytes,
      coreAllocatedBytes: coreTree.allocatedBytes,
      coreFileCount: coreTree.fileCount,
      nodeLogicalBytes: nodeDigest.byteLength,
      studioLogicalBytes: studioBundledTree.logicalBytes,
      engineLogicalBytes: engineDigest.byteLength,
      macosBinariesLogicalBytes: macosTree.logicalBytes,
      notifyLogicalBytes: notifyTree.logicalBytes,
      mediaLogicalBytes: mediaTree.logicalBytes,
      ...(ossTree ? { ossRuntimeLogicalBytes: ossTree.logicalBytes } : {}),
    },
  };
}

export async function verifyPackagedAppAgainstManifest(app, manifest, { staleSentinels = [], baselineManifest } = {}) {
  const contents = path.join(app, 'Contents');
  await verifyRecordedLinuxRunnerResources(contents, manifest.inputs.linuxRunnerResources, hashDirectoryTree);
  for (const helper of ['exec-notify.app', 'exec-media.app']) {
    const legacy = path.join(contents, 'Resources', helper);
    const meta = await lstat(legacy).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
    if (meta) throw new Error(`Legacy helper bundle must not exist under Contents/Resources: ${helper}`);
  }
  const [packagedCoreDist, packagedStudio, packagedNotifyPlist, packagedMediaPlist, packagedMediaWatermark, packagedMediaTree] = await Promise.all([
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'core', 'dist')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'studio')),
    hashFile(path.join(contents, 'Helpers', 'exec-notify.app', 'Contents', 'Info.plist')),
    hashFile(path.join(contents, 'Helpers', 'exec-media.app', 'Contents', 'Info.plist')),
    hashFile(path.join(contents, 'Helpers', 'exec-media.app', 'Contents', 'Resources', 'exec-export-watermark.png')),
    hashDirectoryTree(path.join(contents, 'Helpers', 'exec-media.app')),
  ]);
  if (packagedCoreDist.treeSha256 !== manifest.inputs.harnessCoreDist.treeSha256) throw new Error('Packaged Core dist bytes do not match the isolated build manifest.');
  if (packagedStudio.treeSha256 !== manifest.inputs.studioRuntime.treeSha256) throw new Error('Packaged Studio runtime bytes do not match the isolated build manifest.');
  if (packagedNotifyPlist.sha256 !== manifest.inputs.notifyApp.infoPlistSha256) throw new Error('Packaged exec-notify Info.plist does not match the isolated build manifest.');
  if (packagedMediaPlist.sha256 !== manifest.inputs.mediaApp.infoPlistSha256) throw new Error('Packaged exec-media Info.plist does not match the isolated build manifest.');
  if (packagedMediaWatermark.sha256 !== manifest.inputs.mediaApp.watermarkSha256) throw new Error('Packaged exec-media watermark does not match the isolated build manifest.');
  if (packagedMediaTree.treeSha256 !== manifest.inputs.mediaApp.treeSha256) throw new Error('Packaged exec-media bundle tree does not match the isolated build manifest.');
  if (manifest.inputs.ossRuntime) {
    const packagedOss = await hashDirectoryTree(path.join(contents, 'Resources', 'oss-runtime'));
    if (packagedOss.treeSha256 !== manifest.inputs.ossRuntime.treeSha256) {
      throw new Error('Packaged OSS runtime bytes do not match the isolated build manifest.');
    }
  }
  for (const binary of manifest.binaries) {
    if (manifest.architecture && !binary.uuids?.[manifest.architecture]) {
      throw new Error(`Missing ${manifest.architecture} Mach-O UUID for ${binary.relativePath}`);
    }
    const actual = await hashFile(path.join(app, binary.relativePath));
    if (actual.sha256 !== binary.sha256) {
      throw new Error(`Packaged binary ${binary.relativePath} drifted from manifest digest.`);
    }
    const isOssRuntimeBin = binary.relativePath.startsWith('Contents/Resources/oss-runtime/');
    if (binary.dsymUuids || (!isOssRuntimeBin && DESKTOP_RUST_DSYM_BINARIES.has(dsymName(binary.relativePath)))) {
      pairBinaryAndDsymUuids(binary.uuids, binary.dsymUuids, binary.relativePath);
    }
  }
  const mainBytes = await readFile(path.join(app, manifest.binaries[0].relativePath));
  const nonceKey = manifest.inputs.frontendDist.nonceAssetKey;
  if (!nonceKey || !mainBytes.includes(Buffer.from(nonceKey, 'utf8'))) {
    throw new Error(`Packaged app is missing fresh frontend marker ${String(nonceKey)}.`);
  }
  for (const assetKey of manifest.inputs.frontendDist.assetKeys) {
    if (!mainBytes.includes(Buffer.from(assetKey, 'utf8'))) {
      throw new Error(`Packaged app is missing frontend asset ${assetKey}.`);
    }
  }
  for (const sentinel of staleSentinels) {
    if (sentinel && mainBytes.includes(Buffer.from(sentinel, 'utf8'))) {
      throw new Error(`Packaged app embedded stale workspace asset ${sentinel}.`);
    }
  }
  for (const requiredAsset of ['material-icons/folder.svg', 'pdfjs/standard_fonts', 'studio/canvaskit.wasm']) {
    if (!mainBytes.includes(Buffer.from(`/${requiredAsset}`, 'utf8'))) {
      throw new Error(`Packaged app is missing required embedded frontend asset /${requiredAsset}.`);
    }
  }
  assertZeroGrowthSizeLedger(baselineManifest ?? manifest, manifest, { app, mainBytes });
}
