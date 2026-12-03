#!/usr/bin/env node
import { chmod, copyFile, lstat, mkdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  locatePostgres16,
  runBounded,
  stageAndRelocatePostgres16,
  verifyRelocatedRuntimeMachOs,
} from './oss-postgres-relocate.mjs';
import { requireReleasePostgresVersion, verifyMachODeploymentTarget } from './oss-postgres-compat.mjs';

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(scriptDirectory, '../..');

export function normalizeGoArch(rawArch = process.arch) {
  if (rawArch === 'arm64' || rawArch === 'aarch64') return 'arm64';
  if (rawArch === 'x64' || rawArch === 'x86_64' || rawArch === 'amd64') return 'amd64';
  throw new Error(`Unsupported macOS architecture for OSS runtime staging: ${String(rawArch)}`);
}

export function validateStageOutputDirectory(output, repoRoot = repositoryRoot) {
  if (!output || typeof output !== 'string') {
    throw new Error('Usage: stage-oss-runtime.mjs --output <dir> [--arch <arm64|x86_64|amd64>]');
  }
  const resolved = path.resolve(output);
  const forbidden = new Set([
    '/',
    path.resolve(os.homedir()),
    path.resolve(repoRoot),
    path.join(path.resolve(repoRoot), 'services'),
    path.join(path.resolve(repoRoot), 'apps'),
  ]);
  if (forbidden.has(resolved)) {
    throw new Error(`Refusing unsafe --output directory: ${resolved}`);
  }
  return resolved;
}

export function parseStageOssRuntimeArgs(args, defaultArch = process.arch) {
  let output = null;
  let goArch = normalizeGoArch(defaultArch);
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    const value = args[index + 1];
    if (arg === '--output') {
      if (!value || value.startsWith('--')) throw new Error('--output requires a directory path.');
      output = validateStageOutputDirectory(value);
      index += 1;
    } else if (arg === '--arch') {
      if (!value || value.startsWith('--')) throw new Error('--arch requires an architecture value.');
      goArch = normalizeGoArch(value);
      index += 1;
    } else {
      throw new Error(`Unknown stage-oss-runtime option: ${arg}`);
    }
  }
  if (!output) {
    throw new Error('Usage: stage-oss-runtime.mjs --output <dir> [--arch <arm64|x86_64|amd64>]');
  }
  return { output, goArch };
}

export async function readDesktopBuildVersion(repoRoot = repositoryRoot) {
  const tauriConfPath = path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json');
  const parsed = JSON.parse(await readFile(tauriConfPath, 'utf8'));
  const version = typeof parsed.version === 'string' ? parsed.version.trim() : '';
  if (!version) throw new Error(`Missing version in ${tauriConfPath}`);
  return version;
}

export async function buildOssApiBinary({
  repoRoot = repositoryRoot,
  outputBin,
  goArch,
  environment = process.env,
  run = runBounded,
}) {
  const version = await readDesktopBuildVersion(repoRoot);
  const commit = await run('git', ['rev-parse', '--short=12', 'HEAD'], {
    cwd: repoRoot,
    timeout: 10_000,
    env: environment,
  }).then((res) => res.stdout.trim() || 'unknown', () => 'unknown');

  await mkdir(path.dirname(outputBin), { recursive: true });
  const ldflags = `-s -w -X main.buildVersion=${version} -X main.buildCommit=${commit}`;
  await run(
    'go',
    ['build', '-trimpath', `-ldflags=${ldflags}`, '-o', outputBin, './cmd/api'],
    {
      cwd: path.join(repoRoot, 'services/api'),
      env: {
        ...environment,
        CGO_ENABLED: '0',
        GOOS: 'darwin',
        GOARCH: goArch,
      },
      timeout: 300_000,
    },
  );
  await chmod(outputBin, 0o755);
  const meta = await lstat(outputBin);
  if (!meta.isFile() || meta.isSymbolicLink() || meta.size <= 0) {
    throw new Error(`Failed to produce regular exec-api binary at ${outputBin}`);
  }
  return { version, commit, byteLength: meta.size };
}

export async function stageOssRuntime({
  output,
  goArch = normalizeGoArch(process.arch),
  repoRoot = repositoryRoot,
  environment = process.env,
  run = runBounded,
}) {
  const outputDir = validateStageOutputDirectory(output, repoRoot);
  const pgLayout = await locatePostgres16({ environment, run });
  const distribution = environment.EXEC_REQUIRE_SIGNING === '1' || Boolean(environment.EXEC_NOTARY_PROFILE);
  if (distribution) {
    requireReleasePostgresVersion(pgLayout.version);
  }

  await rm(outputDir, { recursive: true, force: true });
  await mkdir(outputDir, { recursive: true });

  const apiInfo = await buildOssApiBinary({
    repoRoot,
    outputBin: path.join(outputDir, 'bin/exec-api'),
    goArch,
    environment,
    run,
  });
  await stageAndRelocatePostgres16(path.join(outputDir, 'postgres'), pgLayout, { run });
  const verifiedMachOs = await verifyRelocatedRuntimeMachOs(outputDir, { run });
  if (distribution) {
    const conf = JSON.parse(await readFile(path.join(repoRoot, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8'));
    const target = conf.bundle.macOS.minimumSystemVersion;
    for (const binary of verifiedMachOs) {
      const { stdout } = await run('/usr/bin/otool', ['-l', binary], { timeout: 10_000 });
      verifyMachODeploymentTarget(stdout, target, path.relative(outputDir, binary));
    }
  }
  await copyFile(path.join(pgLayout.prefix, 'COPYRIGHT'), path.join(outputDir, 'postgres/COPYRIGHT'))
    .catch((error) => {
      if (distribution || error.code !== 'ENOENT') throw error;
    });
  return {
    outputDir,
    goArch,
    postgresPrefix: pgLayout.prefix,
    api: apiInfo,
    machoCount: verifiedMachOs.length,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  stageOssRuntime(parseStageOssRuntimeArgs(process.argv.slice(2)))
    .then((summary) => {
      process.stdout.write(
        `Staged OSS runtime (${summary.goArch}, ${summary.machoCount} verified Mach-O files) -> ${summary.outputDir}\n`,
      );
    })
    .catch((error) => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
