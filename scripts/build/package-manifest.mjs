import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { verifyRecordedLinuxRunnerResources } from './package-linux-resources.mjs';
import { MEDIA_WATERMARK_SOURCE, PACKAGING_LOCKFILES } from './fresh-package-plan.mjs';
import { MAX_EXEC_MEDIA_LOGICAL_BYTES, assertZeroGrowthSizeLedger, compareBaselineSizeLedger } from './package-size-delta.mjs';
import {
  ALL_RUST_DSYM_BINARIES, extractMachOUuids, pairBinaryAndDsymUuids, resolveContainedDsym,
} from './sign-app-bundle.mjs';

const execFile = promisify(execFileCallback);
export const DESKTOP_RUST_DSYM_BINARIES = new Set(ALL_RUST_DSYM_BINARIES);
export const PACKAGED_MACHO_BINARIES = Object.freeze([
  'Contents/MacOS/app-native',
  'Contents/MacOS/execd',
  'Contents/MacOS/exec-mcp',
  'Contents/MacOS/exec-memoryd',
  'Contents/MacOS/exec-memory-ingest',
  'Contents/Resources/exec-notify.app/Contents/MacOS/exec-notify',
  'Contents/Resources/exec-media.app/Contents/MacOS/exec-media',
  'Contents/Resources/exec-harness/node',
  'Contents/Resources/exec-harness/engine/target/release/exec-audiod',
]);

async function defaultRun(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60_000,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
  });
}

export async function hashFile(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`Expected regular file for hashing: ${pathname}`);
  }
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(pathname)) sha256.update(chunk);
  const allocatedBytes = typeof metadata.blocks === 'number' && metadata.blocks > 0
    ? metadata.blocks * 512
    : metadata.size;
  return {
    sha256: sha256.digest('hex'),
    byteLength: metadata.size,
    allocatedBytes,
  };
}

export async function hashDirectoryTree(rootDirectory) {
  const rootMeta = await lstat(rootDirectory);
  if (!rootMeta.isDirectory() || rootMeta.isSymbolicLink()) {
    throw new Error(`Expected ordinary directory for tree hash: ${rootDirectory}`);
  }
  const entries = [];
  let logicalBytes = 0;
  let allocatedBytes = 0;

  async function walk(currentDir, relativePrefix) {
    const names = (await readdir(currentDir)).sort();
    for (const name of names) {
      const fullPath = path.join(currentDir, name);
      const relativePath = relativePrefix ? `${relativePrefix}/${name}` : name;
      const meta = await lstat(fullPath);
      if (meta.isSymbolicLink()) {
        throw new Error(`Refusing symlink inside packaged tree: ${fullPath}`);
      }
      if (meta.isDirectory()) {
        await walk(fullPath, relativePath);
      } else if (meta.isFile()) {
        const digest = await hashFile(fullPath);
        logicalBytes += digest.byteLength;
        allocatedBytes += digest.allocatedBytes;
        entries.push({
          path: relativePath,
          sha256: digest.sha256,
          byteLength: digest.byteLength,
        });
      }
    }
  }

  await walk(rootDirectory, '');
  const treeHash = createHash('sha256');
  for (const entry of entries) {
    treeHash.update(`${entry.path}\0${entry.sha256}\0${entry.byteLength}\n`);
  }
  return {
    fileCount: entries.length,
    logicalBytes,
    allocatedBytes,
    treeSha256: treeHash.digest('hex'),
    entries,
  };
}

export async function collectDirtyInputDigest(repoRoot, run = defaultRun) {
  const { stdout } = await run('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all'], {
    cwd: repoRoot,
    timeout: 15_000,
  });
  if (!stdout) return 'clean';
  const hash = createHash('sha256');
  const tokens = stdout.split('\0').filter(Boolean);
  for (let index = 0; index < tokens.length; index += 1) {
    const entry = tokens[index];
    const status = entry.slice(0, 2);
    const relPath = entry.slice(3);
    hash.update(`${status}:${relPath}\n`);
    if (status.startsWith('R') || status.startsWith('C')) index += 1;
    const candidate = path.join(repoRoot, relPath);
    const meta = await lstat(candidate).catch(() => null);
    if (meta && meta.isFile() && !meta.isSymbolicLink()) {
      hash.update(await readFile(candidate));
    }
  }
  return hash.digest('hex');
}

export async function createPackageManifest({
  repoRoot, app, mainExecutable = 'app-native', targetTriple, architecture,
  signingMode, signingIdentity, frontendDist, nonceAssetKey, coreDist, studioDist,
  dsymDirectory = null, run = defaultRun,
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
  const notifyPlist = path.join(contents, 'Resources', 'exec-notify.app', 'Contents', 'Info.plist');
  const mediaPlist = path.join(contents, 'Resources', 'exec-media.app', 'Contents', 'Info.plist');
  const mediaWatermark = path.join(contents, 'Resources', 'exec-media.app', 'Contents', 'Resources', 'exec-export-watermark.png');
  const [sourceWatermark, stagedWatermark] = await Promise.all([
    hashFile(path.join(repoRoot, MEDIA_WATERMARK_SOURCE)),
    hashFile(mediaWatermark),
  ]);
  if (stagedWatermark.sha256 !== sourceWatermark.sha256) {
    throw new Error('Packaged exec-media watermark does not match source watermark.');
  }
  const binaryRelPaths = mainExecutable === 'app-native'
    ? PACKAGED_MACHO_BINARIES
    : [`Contents/MacOS/${mainExecutable}`, ...PACKAGED_MACHO_BINARIES.slice(1)];
  const binaries = [];
  for (const relativePath of binaryRelPaths) {
    const fullPath = path.join(app, relativePath);
    const digest = await hashFile(fullPath);
    const uuids = await extractMachOUuids(fullPath, run);
    if (!uuids[architecture]) {
      throw new Error(`Missing ${String(architecture)} Mach-O UUID for ${relativePath}`);
    }
    const base = path.basename(relativePath);
    let dsymUuids = null;
    if (dsymDirectory) {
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

  const [totalTree, coreTree, studioBundledTree, macosTree, notifyTree, mediaTree] = await Promise.all([
    hashDirectoryTree(app),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'core')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'studio')),
    hashDirectoryTree(path.join(contents, 'MacOS')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-notify.app')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-media.app')),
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
      mediaApp: { infoPlistSha256: (await hashFile(mediaPlist)).sha256, watermarkSha256: sourceWatermark.sha256, treeSha256: mediaTree.treeSha256 },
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
    },
  };
}

export async function verifyPackagedAppAgainstManifest(app, manifest, { staleSentinels = [], baselineManifest } = {}) {
  const contents = path.join(app, 'Contents');
  await verifyRecordedLinuxRunnerResources(contents, manifest.inputs.linuxRunnerResources, hashDirectoryTree);
  const [packagedCoreDist, packagedStudio, packagedNotifyPlist, packagedMediaPlist, packagedMediaWatermark, packagedMediaTree] = await Promise.all([
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'core', 'dist')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-harness', 'studio')),
    hashFile(path.join(contents, 'Resources', 'exec-notify.app', 'Contents', 'Info.plist')),
    hashFile(path.join(contents, 'Resources', 'exec-media.app', 'Contents', 'Info.plist')),
    hashFile(path.join(contents, 'Resources', 'exec-media.app', 'Contents', 'Resources', 'exec-export-watermark.png')),
    hashDirectoryTree(path.join(contents, 'Resources', 'exec-media.app')),
  ]);
  if (packagedCoreDist.treeSha256 !== manifest.inputs.harnessCoreDist.treeSha256) throw new Error('Packaged Core dist bytes do not match the isolated build manifest.');
  if (packagedStudio.treeSha256 !== manifest.inputs.studioRuntime.treeSha256) throw new Error('Packaged Studio runtime bytes do not match the isolated build manifest.');
  if (packagedNotifyPlist.sha256 !== manifest.inputs.notifyApp.infoPlistSha256) throw new Error('Packaged exec-notify Info.plist does not match the isolated build manifest.');
  if (packagedMediaPlist.sha256 !== manifest.inputs.mediaApp.infoPlistSha256) throw new Error('Packaged exec-media Info.plist does not match the isolated build manifest.');
  if (packagedMediaWatermark.sha256 !== manifest.inputs.mediaApp.watermarkSha256) throw new Error('Packaged exec-media watermark does not match the isolated build manifest.');
  if (packagedMediaTree.treeSha256 !== manifest.inputs.mediaApp.treeSha256) throw new Error('Packaged exec-media bundle tree does not match the isolated build manifest.');
  for (const binary of manifest.binaries) {
    if (manifest.architecture && !binary.uuids?.[manifest.architecture]) {
      throw new Error(`Missing ${manifest.architecture} Mach-O UUID for ${binary.relativePath}`);
    }
    const actual = await hashFile(path.join(app, binary.relativePath));
    if (actual.sha256 !== binary.sha256) {
      throw new Error(`Packaged binary ${binary.relativePath} drifted from manifest digest.`);
    }
    if (binary.dsymUuids || DESKTOP_RUST_DSYM_BINARIES.has(path.basename(binary.relativePath))) {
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
  // The optional 3D runtime must stay out of the base app. Without a baseline the manifest is compared to itself,
  // which still enforces the exec-media ceiling and every forbidden-embedding check; with one, nothing may grow.
  assertZeroGrowthSizeLedger(baselineManifest ?? manifest, manifest, { app, mainBytes });
}

export {
  MAX_EXEC_MEDIA_LOGICAL_BYTES, assertZeroGrowthSizeLedger, compareBaselineSizeLedger,
};
