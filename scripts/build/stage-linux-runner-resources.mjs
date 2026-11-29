import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  buildLinuxRunnerBundle,
  extractTarGzEntry,
  LINUX_TARGETS,
  RUNNER_BINARIES,
  repositoryRoot,
} from './build-linux-runner-bundle.mjs';

export const MAX_LINUX_RUNNER_ARCHIVE_BYTES = 512 * 1024 * 1024;
const maxMetadataBytes = 1024 * 1024;

async function regularFile(file, max) {
  const metadata = await lstat(file);
  if (!metadata.isFile() || metadata.size === 0 || metadata.size > max) {
    throw new Error(`Invalid Linux runner file: ${file}`);
  }
}

async function validateArchive(source, stage, target, spec, version, protocol) {
  const archive = `exec-runner-linux-${spec.arch}.tar.gz`;
  const tar = path.join(source, archive);
  const checksum = `${tar}.sha256`;
  await regularFile(tar, MAX_LINUX_RUNNER_ARCHIVE_BYTES);
  await regularFile(checksum, 256);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(tar)) hash.update(chunk);
  const digest = hash.digest('hex');
  if ((await readFile(checksum, 'utf8')).trim() !== `${digest}  ${archive}`) {
    throw new Error(`Linux runner archive checksum mismatch for ${target}.`);
  }
  const manifestPath = path.join(stage, `exec-runner-linux-${spec.arch}.manifest.json`);
  await extractTarGzEntry(tar, 'manifest.json', manifestPath);
  await regularFile(manifestPath, maxMetadataBytes);
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (manifest.formatVersion !== 1 || manifest.targetTriple !== target
      || manifest.architecture !== spec.arch || manifest.execVersion !== version
      || manifest.protocolVersion !== protocol) {
    throw new Error(`Linux runner archive metadata does not match desktop release for ${target}.`);
  }
  await copyFile(tar, path.join(stage, archive));
  await copyFile(checksum, path.join(stage, `${archive}.sha256`));
  return { architecture: spec.arch, targetTriple: target, archive, sha256: digest };
}

async function publish(stage, outputDirectory) {
  const backup = `${outputDirectory}.previous-${randomUUID()}`;
  let backedUp = false;
  try {
    await rename(outputDirectory, backup);
    backedUp = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  try {
    await rename(stage, outputDirectory);
  } catch (error) {
    if (backedUp) await rename(backup, outputDirectory);
    throw error;
  }
  if (backedUp) await rm(backup, { recursive: true, force: true });
}

export async function stageLinuxRunnerResources({
  root = repositoryRoot,
  outputDirectory = path.join(root, 'apps/desktop/src-tauri/resources/linux-runner'),
  inputDirectory = process.env.EXEC_LINUX_RUNNER_BUNDLE_DIR,
  coreDistDir, studioDistDir, development = false,
} = {}) {
  const targets = Object.entries(LINUX_TARGETS);
  const nativeBuilds = await Promise.all(targets.map(([target]) => Promise.all(
    RUNNER_BINARIES.map((bin) => regularFile(
      path.join(root, 'apps/desktop/src-tauri/target', target, 'release', bin),
      MAX_LINUX_RUNNER_ARCHIVE_BYTES,
    ).then(() => true, () => false)),
  )));
  if (!inputDirectory && !nativeBuilds.every((files) => files.every(Boolean))) {
    if (development) {
      await mkdir(outputDirectory, { recursive: true });
      return;
    }
    throw new Error('Build both Linux runner targets or configure EXEC_LINUX_RUNNER_BUNDLE_DIR with their archives and checksums.');
  }
  const config = JSON.parse(await readFile(path.join(root, 'apps/desktop/src-tauri/tauri.conf.json')));
  const schema = JSON.parse(await readFile(path.join(root, 'packages/core/src/exec-protocol/protocol.schema.json')));
  const protocol = schema['x-protocol-version'];
  await mkdir(path.dirname(outputDirectory), { recursive: true });
  const stage = await mkdtemp(`${outputDirectory}.staging-`);
  const built = await mkdtemp(`${outputDirectory}.build-`);
  try {
    const artifacts = [];
    for (const [target, spec] of targets) {
      if (!inputDirectory) await buildLinuxRunnerBundle({ target, outDir: built, coreDistDir, studioDistDir }, { root });
      artifacts.push(await validateArchive(inputDirectory ?? built, stage, target, spec, config.version, protocol));
    }
    await writeFile(path.join(stage, 'manifest.json'), `${JSON.stringify({
      formatVersion: 1, execVersion: config.version, protocolVersion: protocol, artifacts,
    }, null, 2)}\n`);
    await publish(stage, outputDirectory);
  } finally {
    await Promise.all([stage, built].map((entry) => rm(entry, { recursive: true, force: true })));
  }
}

function optionsFromCli(args) {
  const opts = {};
  const paths = { '--output-dir': 'outputDirectory', '--core-dist-dir': 'coreDistDir', '--studio-dist-dir': 'studioDistDir' };
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    if (key === '--development') {
      opts.development = true;
    } else if (key in paths && args[i + 1] && !args[i + 1].startsWith('--')) {
      opts[paths[key]] = path.resolve(args[++i]);
    } else {
      throw new Error('Invalid Linux runner staging options.');
    }
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await stageLinuxRunnerResources(optionsFromCli(process.argv.slice(2)));
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
