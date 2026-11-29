import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { LINUX_TARGETS } from './build-linux-runner-bundle.mjs';
import { hashDirectoryTree } from './package-manifest.mjs';
import { nativePackageLogicalBytes, verifyStagedLinuxRunnerResources } from './package-linux-resources.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'exec-package-linux-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const staging = path.join(directory, 'stage');
  const contents = path.join(directory, 'Exec.app', 'Contents');
  const resources = path.join(contents, 'Resources', 'linux-runner');
  await mkdir(staging);
  const artifacts = [];
  for (const [targetTriple, { arch: architecture }] of Object.entries(LINUX_TARGETS)) {
    const name = `exec-runner-linux-${architecture}`;
    const archive = `${name}.tar.gz`;
    const bytes = Buffer.from(`approved archive fixture ${architecture}`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    artifacts.push({ targetTriple, architecture, archive, sha256 });
    await writeFile(path.join(staging, archive), bytes);
    await writeFile(path.join(staging, `${archive}.sha256`), `${sha256}  ${archive}\n`);
    await writeFile(path.join(staging, `${name}.manifest.json`), '{}\n');
  }
  await writeFile(path.join(staging, 'manifest.json'), JSON.stringify({ artifacts }));
  await cp(staging, resources, { recursive: true });
  return { staging, contents, resources };
}

test('verifies both exact Linux archives in the app and leaves the native budget unchanged', async (t) => {
  const { staging, contents, resources } = await fixture(t);
  const linuxRunnerResources = await verifyStagedLinuxRunnerResources(staging, contents, hashDirectoryTree);
  assert.equal(linuxRunnerResources.fileCount, 7);
  const nativeCeiling = 245 * 1024 * 1024;
  const bundleMetrics = { totalLogicalBytes: nativeCeiling + linuxRunnerResources.logicalBytes };
  const manifest = { bundleMetrics, inputs: { linuxRunnerResources } };
  assert.equal(nativePackageLogicalBytes(manifest), nativeCeiling);
  bundleMetrics.totalLogicalBytes += 1;
  assert.equal(nativePackageLogicalBytes(manifest), nativeCeiling + 1);
  assert.equal(nativePackageLogicalBytes({ bundleMetrics }), bundleMetrics.totalLogicalBytes);
  await writeFile(path.join(resources, 'exec-runner-linux-aarch64.tar.gz'), 'changed bytes');
  await assert.rejects(verifyStagedLinuxRunnerResources(staging, contents, hashDirectoryTree), /differ from/);
});

test('an unexpected staging file cannot be counted as Linux runner payload', async (t) => {
  const { staging, contents } = await fixture(t);
  await writeFile(path.join(staging, 'unexpected.txt'), 'unrelated data');
  await assert.rejects(verifyStagedLinuxRunnerResources(staging, contents, hashDirectoryTree), /unexpected inventory/);
});
