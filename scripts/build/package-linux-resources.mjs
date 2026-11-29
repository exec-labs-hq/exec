import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';

import { LINUX_TARGETS } from './build-linux-runner-bundle.mjs';
import { MAX_LINUX_RUNNER_ARCHIVE_BYTES } from './stage-linux-runner-resources.mjs';

const metadataLimit = 1024 * 1024;
const archiveNames = Object.values(LINUX_TARGETS).map(({ arch }) => `exec-runner-linux-${arch}.tar.gz`);
const expectedNames = new Set([
  'manifest.json',
  ...archiveNames.flatMap((archive) => [archive, `${archive}.sha256`, archive.replace('.tar.gz', '.manifest.json')]),
]);

export async function verifyStagedLinuxRunnerResources(staged, contents, hashTree) {
  const stagedTree = await hashTree(staged);
  const files = new Map(stagedTree.entries.map((entry) => [entry.path, entry]));
  if (files.size !== expectedNames.size || [...expectedNames].some((name) => !files.has(name))) {
    throw new Error('The staged Linux runner resources have an unexpected inventory.');
  }
  const manifestPath = path.join(staged, 'manifest.json');
  const meta = await lstat(manifestPath);
  if (!meta.isFile() || !meta.size || meta.size > metadataLimit) {
    throw new Error('Invalid staged Linux runner release manifest.');
  }
  const { artifacts } = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(artifacts) || artifacts.length !== archiveNames.length) {
    throw new Error('Both Linux runner architectures are required.');
  }
  for (const [targetTriple, { arch }] of Object.entries(LINUX_TARGETS)) {
    const archive = `exec-runner-linux-${arch}.tar.gz`;
    const expected = artifacts.find((artifact) => artifact.architecture === arch);
    const actual = files.get(archive);
    if (expected?.targetTriple !== targetTriple || expected.archive !== archive
        || expected.sha256 !== actual.sha256 || actual.byteLength <= 0
        || actual.byteLength > MAX_LINUX_RUNNER_ARCHIVE_BYTES) {
      throw new Error(`Invalid packaged Linux runner archive for ${targetTriple}.`);
    }
  }
  const { fileCount, logicalBytes, treeSha256 } = stagedTree;
  const evidence = { fileCount, logicalBytes, treeSha256 };
  await verifyRecordedLinuxRunnerResources(contents, evidence, hashTree);
  return evidence;
}

export async function verifyRecordedLinuxRunnerResources(contents, expected, hashTree) {
  if (expected === undefined) return;
  const actual = await hashTree(path.join(contents, 'Resources', 'linux-runner'));
  if (actual.treeSha256 !== expected.treeSha256 || actual.logicalBytes !== expected.logicalBytes
      || actual.fileCount !== expected.fileCount) {
    throw new Error('The packaged Linux runner bytes differ from the verified staging inputs.');
  }
}

// The desktop budget retains its original ceiling. The two separately verified
// compressed runner payloads have their own exact inventory and archive limits.
export function nativePackageLogicalBytes(manifest) {
  const total = manifest.bundleMetrics?.totalLogicalBytes;
  const runners = manifest.inputs?.linuxRunnerResources?.logicalBytes ?? 0;
  return Number.isSafeInteger(total) && Number.isSafeInteger(runners)
    && runners >= 0 && runners <= total ? total - runners : Number.NaN;
}
