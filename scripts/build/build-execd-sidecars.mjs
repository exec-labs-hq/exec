import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

export const MACOS_TARGETS = Object.freeze([
  'aarch64-apple-darwin',
  'x86_64-apple-darwin',
]);

export const SIDECAR_NAMES = Object.freeze([
  'execd',
  'exec-mcp',
  'exec-memoryd',
  'exec-memory-ingest',
]);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(scriptDirectory, '../..');

function requireMacosTarget(target) {
  if (!MACOS_TARGETS.includes(target)) {
    throw new Error(`Unsupported macOS target: ${target}`);
  }
  return target;
}

function uniqueTargets(targets) {
  return [...new Set(targets.map(requireMacosTarget))];
}

export function parseStageArguments(args) {
  const targets = [];
  let useHost = false;
  let outputDirectory;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--host') {
      useHost = true;
      continue;
    }
    if (argument === '--all-macos') {
      targets.push(...MACOS_TARGETS);
      continue;
    }
    if (argument === '--target') {
      const target = args[index + 1];
      if (!target || target.startsWith('--')) {
        throw new Error('--target requires a macOS Rust target triple.');
      }
      targets.push(target);
      index += 1;
      continue;
    }
    if (argument === '--output-dir') {
      const directory = args[index + 1];
      if (!directory || directory.startsWith('--') || !path.isAbsolute(directory)) {
        throw new Error('--output-dir requires an absolute directory path.');
      }
      outputDirectory = directory;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }

  if (useHost && targets.length > 0) {
    throw new Error('Use either --host or explicit --target values, not both.');
  }
  if (!useHost && targets.length === 0) {
    throw new Error('Specify --host, --target <triple>, or --all-macos.');
  }
  return {
    targets: uniqueTargets(targets),
    useHost,
    ...(outputDirectory !== undefined ? { outputDirectory } : {}),
  };
}

export async function hostTarget(run = runCommand) {
  const { stdout } = await run('rustc', ['-vV'], { cwd: repositoryRoot });
  const target = /^host: (.+)$/m.exec(stdout)?.[1];
  if (!target) throw new Error('Could not determine the Rust host target.');
  return requireMacosTarget(target);
}

export function resolveTargetDir(root = repositoryRoot, isolatedQa = false, environment = {}) {
  if (isolatedQa) {
    return path.join(root, 'apps', 'desktop', 'src-tauri', 'target', 'qa');
  }
  const configured = environment.EXEC_SIDECAR_CARGO_TARGET_DIR || environment.CARGO_TARGET_DIR;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return path.resolve(root, configured);
  }
  return path.join(root, 'apps', 'desktop', 'src-tauri', 'target');
}

export function stagePlan(
  targets,
  root = repositoryRoot,
  isolatedQa = false,
  environment = {},
  outputDirectory = undefined,
) {
  if (outputDirectory !== undefined) {
    if (!path.isAbsolute(outputDirectory)) {
      throw new Error('Sidecar output directory must be absolute.');
    }
    if (isolatedQa) {
      throw new Error('Cannot combine isolated QA staging with an explicit output directory.');
    }
  }
  const targetDir = resolveTargetDir(root, isolatedQa, environment);
  const binariesDir = outputDirectory
    ?? path.join(root, 'apps', 'desktop', 'src-tauri', 'binaries', ...(isolatedQa ? ['qa'] : []));
  return uniqueTargets(targets).flatMap((target) => SIDECAR_NAMES.map((name) => ({
    name,
    target,
    source: path.join(targetDir, target, 'release', name),
    destination: path.join(binariesDir, `${name}-${target}`),
  })));
}

async function runCommand(command, args, options) {
  return execFile(command, args, {
    cwd: options.cwd,
    maxBuffer: 1024 * 1024,
  });
}

async function assertExecutable(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o111) === 0) {
    throw new Error(`Expected a regular executable at ${pathname}`);
  }
}

async function stageOne({ source, destination }) {
  await assertExecutable(source);
  // Watched native rebuilds must not modify unchanged packaging inputs.
  try {
    await assertExecutable(destination);
    if (await digest(source) === await digest(destination)) return;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await mkdir(path.dirname(destination), { recursive: true });
  const temporary = `${destination}.${process.pid}.staging`;
  await copyFile(source, temporary);
  await chmod(temporary, 0o755);
  await rename(temporary, destination);
}

async function digest(pathname) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(pathname)) hash.update(chunk);
  return hash.digest('hex');
}

export function releaseSigning(environment) {
  const identity = environment.APPLE_SIGNING_IDENTITY;
  if (environment.EXEC_REQUIRE_SIGNING === '1' && (!identity || identity === '-')) {
    throw new Error('Release packaging requires an Apple signing identity.');
  }
  return identity && identity !== '-' ? identity : null;
}

export async function buildAndStage(targets, {
  root = repositoryRoot,
  run = runCommand,
  environment = process.env,
  outputDirectory = undefined,
} = {}) {
  const localIdentity = environment.EXEC_REQUIRE_SIGNING === '1' ? null :
    environment.EXEC_LOCAL_SIGNING_IDENTITY;
  const identity = localIdentity ? null : releaseSigning(environment);
  const isolatedQa = environment.EXEC_ISOLATED_QA === '1';
  const targetDir = resolveTargetDir(root, isolatedQa, environment);
  const selectedTargets = uniqueTargets(targets);
  for (const target of selectedTargets) {
    await run('cargo', [
      'build',
      '--config', 'profile.release.package.exec-daemon.opt-level="z"',
      '--manifest-path', path.join(root, 'apps', 'desktop', 'src-tauri', 'Cargo.toml'),
      '--target-dir', targetDir,
      '--locked',
      '--release',
      '--target', target,
      '--package', 'exec-daemon',
      '--bin', 'execd',
      '--package', 'exec-mcp',
      '--bin', 'exec-mcp',
      '--package', 'exec-memoryd',
      '--bin', 'exec-memoryd',
      '--bin', 'exec-memory-ingest',
    ], { cwd: root });
  }
  const plan = stagePlan(selectedTargets, root, isolatedQa, environment, outputDirectory);
  for (const entry of plan) {
    if (localIdentity && entry.name === 'execd') {
      const signed = await run('/usr/bin/codesign', ['--display', '--verbose=4', entry.source],
        { cwd: root }).catch(() => null);
      const details = `${signed?.stdout ?? ''}\n${signed?.stderr ?? ''}`;
      const authority = localIdentity === '-' ? 'Signature=adhoc' : `Authority=${localIdentity}`;
      if (!details.includes(`${authority}\n`) ||
          !details.includes('Identifier=com.exec.app.execd\n')) {
        await run('/usr/bin/codesign', ['--force', '--identifier', 'com.exec.app.execd',
          '--sign', localIdentity, entry.source], { cwd: root });
      }
    }
    await stageOne(entry);
    if (identity) await run('/usr/bin/codesign', ['--force', '--options', 'runtime',
      '--timestamp', '--identifier', `com.exec.app.${entry.name}`, '--sign', identity,
      entry.destination], {cwd: root});
  }
  return plan;
}

async function main() {
  const options = parseStageArguments(process.argv.slice(2));
  const targets = options.useHost ? [await hostTarget()] : options.targets;
  const plan = await buildAndStage(targets, { outputDirectory: options.outputDirectory });
  for (const entry of plan) console.log(`Staged ${entry.name} for ${entry.target}: ${entry.destination}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
