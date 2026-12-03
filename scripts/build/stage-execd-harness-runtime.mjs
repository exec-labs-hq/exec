import { randomUUID } from 'node:crypto';
import { chmod, cp, lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile as execFileCallback } from 'node:child_process';
import { selectStandaloneNode } from './standalone-node.mjs';
import { stageStudioRuntime, studioRuntimeBuildPlan } from './stage-studio-runtime.mjs';

const execFile = promisify(execFileCallback);

export const MACOS_TARGETS = Object.freeze({
  'aarch64-apple-darwin': 'arm64',
  'x86_64-apple-darwin': 'x64',
});

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(scriptDirectory, '../..');
const LOCK_RETRY_MS = 200;
const LOCK_TIMEOUT_MS = 60_000;
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 3, retryDelay: 100 };

export function targetForArchitecture(architecture = process.arch) {
  const target = Object.entries(MACOS_TARGETS).find(([, expected]) => expected === architecture)?.[0];
  if (!target) {
    throw new Error(`No supported macOS target matches Node architecture ${architecture}.`);
  }
  return target;
}

export function parseTarget(args, architecture = process.arch) {
  if (args.length === 1 && args[0] === '--host') return targetForArchitecture(architecture);
  if (args.length !== 2 || args[0] !== '--target') {
    throw new Error('Specify --host or exactly --target <macOS Rust target triple>.');
  }
  const target = args[1];
  if (!(target in MACOS_TARGETS)) throw new Error(`Unsupported macOS target: ${target}`);
  return target;
}

export function assertNativeRuntimeTarget(target, architecture = process.arch) {
  const expected = MACOS_TARGETS[target];
  if (!expected) throw new Error(`Unsupported macOS target: ${target}`);
  if (architecture !== expected) {
    throw new Error(`A ${target} bundle requires a native ${expected} Node runtime.`);
  }
}

export function parseRuntimeCliArguments(args, architecture = process.arch) {
  const targetArgs = [];
  let outputDirectory;
  let coreDistDirectory;
  let studioDistDirectory;
  let runtimePath;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--output-dir' || arg === '--core-dist-dir' || arg === '--studio-dist-dir' || arg === '--runtime') {
      const value = args[index + 1];
      if (!value || value.startsWith('--') || !path.isAbsolute(value)) {
        throw new Error(`${arg} requires an absolute path.`);
      }
      if (arg === '--output-dir') outputDirectory = value;
      else if (arg === '--core-dist-dir') coreDistDirectory = value;
      else if (arg === '--studio-dist-dir') studioDistDirectory = value;
      else runtimePath = value;
      index += 1;
      continue;
    }
    targetArgs.push(arg);
  }

  return {
    target: parseTarget(targetArgs, architecture),
    ...(outputDirectory !== undefined ? { outputDirectory } : {}),
    ...(coreDistDirectory !== undefined ? { coreDistDirectory } : {}),
    ...(studioDistDirectory !== undefined ? { studioDistDirectory } : {}),
    ...(runtimePath !== undefined ? { runtimePath } : {}),
  };
}

export function harnessRuntimePaths(root = repositoryRoot, outputDirectory = undefined) {
  if (outputDirectory !== undefined && !path.isAbsolute(outputDirectory)) {
    throw new Error('Harness runtime output directory must be absolute.');
  }
  const resources = outputDirectory ?? path.join(root, 'apps', 'desktop', 'src-tauri', 'resources');
  return {
    core: path.join(root, 'packages', 'core'),
    destination: path.join(resources, 'exec-harness'),
    temporary: path.join(resources, `.exec-harness-${process.pid}.staging`),
    lock: path.join(resources, '.exec-harness.lock'),
  };
}

// Engine lives beside Core in staged resources so Node and Voice Input resolve it relative to Core.
export function bundledAudioEnginePath(runtimeRoot) {
  return path.join(runtimeRoot, 'engine', 'target', 'release', 'exec-audiod');
}

export function audioEngineBuildPlan(root, target, environment = {}) {
  const configured = environment.EXEC_ENGINE_CARGO_TARGET_DIR;
  const targetDir = typeof configured === 'string' && configured.trim().length > 0
    ? path.resolve(root, configured)
    : null;
  return {
    command: 'cargo',
    args: [
      'build', '--manifest-path', path.join(root, 'packages', 'engine', 'Cargo.toml'),
      ...(targetDir ? ['--target-dir', targetDir] : []),
      '--locked', '--release', '--target', target, '--bin', 'exec-audiod',
    ],
    source: path.join(targetDir ?? path.join(root, 'packages', 'engine', 'target'), target, 'release', 'exec-audiod'),
  };
}

export function audioEngineEnvironment(environment = process.env) {
  const configured = environment.EXEC_ENGINE_CARGO_TARGET_DIR;
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return environment;
  }
  const { CARGO_TARGET_DIR: _ignored, ...sanitized } = environment;
  return sanitized;
}

async function run(command, args, cwd, env = process.env) {
  return execFile(command, args, { cwd, env, maxBuffer: 1024 * 1024 });
}

async function assertExecutable(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink() || (metadata.mode & 0o111) === 0) {
    throw new Error(`Expected a regular executable at ${pathname}`);
  }
}

export const REQUIRED_CORE_BUNDLED_ENTRYPOINTS = Object.freeze([
  'harness-host/main.js',
  'voice-input/main.js',
  'harness-host/mcp/checkExecUiCli.js',
  'harness-host/packs/pi/mcp/extension.js',
]);

async function assertRegularFile(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error(`Expected a regular file at ${pathname}`);
}

async function assertPathAbsent(pathname) {
  const exists = await lstat(pathname).then(() => true, (e) => { if (e.code === 'ENOENT') return false; throw e; });
  if (exists) throw new Error(`Unexpected path in staged runtime: ${pathname}`);
}

export async function ensureHostBuildDependencies(root = repositoryRoot, runCommand = run) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const checks = [
    [path.join(root, 'packages', 'core'), [`tsc${ext}`, `esbuild${ext}`]],
    [path.join(root, 'packages', 'studio'), [`tsc${ext}`]],
  ];
  for (const [pkg, bins] of checks) {
    const present = await Promise.all(bins.map((b) => lstat(path.join(pkg, 'node_modules', '.bin', b)).then(() => true, () => false)));
    if (present.includes(false)) await runCommand('npm', ['--prefix', pkg, 'ci', '--include=dev'], root);
  }
}

export async function copyRuntimeFiles(paths, runtimePath, audioEngine, coreDistSource = path.join(paths.core, 'dist')) {
  const coreDestination = path.join(paths.temporary, 'core');
  const distDestination = path.join(coreDestination, 'dist');
  const engineDestination = bundledAudioEnginePath(paths.temporary);
  await mkdir(coreDestination, { recursive: true });
  await Promise.all([
    cp(path.join(paths.core, 'package.json'), path.join(coreDestination, 'package.json')),
    cp(coreDistSource, distDestination, { recursive: true }),
  ]);
  await Promise.all(REQUIRED_CORE_BUNDLED_ENTRYPOINTS.map((rel) => assertRegularFile(path.join(distDestination, rel))));
  await assertPathAbsent(path.join(coreDestination, 'node_modules'));
  await assertPathAbsent(path.join(coreDestination, 'package-lock.json'));
  const nodeDestination = path.join(paths.temporary, 'node');
  await cp(runtimePath, nodeDestination);
  await assertExecutable(nodeDestination);
  // Tauri copies the staged mode and needs to overwrite the copy on the next dev build.
  await chmod(nodeDestination, 0o755);
  await assertExecutable(audioEngine);
  await mkdir(path.dirname(engineDestination), { recursive: true });
  await cp(audioEngine, engineDestination);
  await assertExecutable(engineDestination);
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function lockOwnerIsRunning(lock) {
  let owner;
  try {
    owner = Number.parseInt(await readFile(path.join(lock, 'pid'), 'utf8'), 10);
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  if (!Number.isSafeInteger(owner) || owner <= 0) return false;
  try {
    process.kill(owner, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function acquireStageLock(paths) {
  await mkdir(path.dirname(paths.lock), { recursive: true });
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  const candidate = `${paths.lock}.${process.pid}.${randomUUID()}.candidate`;
  while (Date.now() < deadline) {
    try {
      // Publish the lock with its owner pid already inside, so no waiter can
      // observe an ownerless lock and mistake it for a stale one.
      await mkdir(candidate);
      await writeFile(path.join(candidate, 'pid'), `${process.pid}\n`, { mode: 0o600 });
      await rename(candidate, paths.lock);
      return;
    } catch (error) {
      await rm(candidate, REMOVE_OPTIONS);
      if (error.code !== 'EEXIST' && error.code !== 'ENOTEMPTY') throw error;
      if (!(await lockOwnerIsRunning(paths.lock))) await rm(paths.lock, REMOVE_OPTIONS);
      else await delay(LOCK_RETRY_MS);
    }
  }
  throw new Error('Timed out waiting for another Harness Host resource build.');
}

async function replaceRuntimeDirectory(paths) {
  const previous = `${paths.destination}.${process.pid}.previous`;
  await rm(previous, REMOVE_OPTIONS);
  try {
    await rename(paths.destination, previous);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  await rename(paths.temporary, paths.destination);
  await rm(previous, REMOVE_OPTIONS);
}

export async function stageHarnessRuntime(target, {
  root = repositoryRoot, runtimePath = process.execPath, runCommand = run,
  environment = process.env, outputDirectory = undefined,
  coreDistDirectory = undefined, studioDistDirectory = undefined,
} = {}) {
  const crossRuntime = runtimePath !== process.execPath && process.platform === 'darwin' && target in MACOS_TARGETS;
  if (!crossRuntime) assertNativeRuntimeTarget(target);
  if (coreDistDirectory !== undefined && !path.isAbsolute(coreDistDirectory)) {
    throw new Error('Core dist directory must be absolute.');
  }
  const paths = harnessRuntimePaths(root, outputDirectory);
  const audioEngine = audioEngineBuildPlan(root, target, environment);
  const studio = studioRuntimeBuildPlan(root, studioDistDirectory);
  const resolvedRuntime = await realpath(runtimePath);
  await assertExecutable(resolvedRuntime);
  if (crossRuntime) {
    const expectedArch = target === 'aarch64-apple-darwin' ? 'arm64' : 'x86_64';
    const { stdout = '' } = await runCommand('/usr/bin/lipo', ['-archs', resolvedRuntime], root, environment) ?? {};
    if (!stdout.trim().split(/\s+/).includes(expectedArch)) {
      throw new Error(`A ${target} bundle requires an ${expectedArch} Mach-O Node runtime (${resolvedRuntime}).`);
    }
  }
  await acquireStageLock(paths);
  try {
    await ensureHostBuildDependencies(root, runCommand);
    await runCommand(audioEngine.command, audioEngine.args, root, audioEngineEnvironment(environment));
    const coreBuildArgs = ['--prefix', paths.core, 'run', 'build', ...(coreDistDirectory ? ['--', '--outDir', coreDistDirectory] : [])];
    await runCommand('npm', coreBuildArgs, root);
    await runCommand(studio.command, studio.args, root);
    await rm(paths.temporary, REMOVE_OPTIONS);
    await copyRuntimeFiles(paths, resolvedRuntime, audioEngine.source, coreDistDirectory ?? path.join(paths.core, 'dist'));
    await stageStudioRuntime(root, paths.temporary, studioDistDirectory);
    await replaceRuntimeDirectory(paths);
  } catch (error) {
    await rm(paths.temporary, REMOVE_OPTIONS);
    throw error;
  } finally {
    await rm(paths.lock, REMOVE_OPTIONS);
  }
  return paths.destination;
}

async function main() {
  const { target, ...options } = parseRuntimeCliArguments(process.argv.slice(2));
  const runtimePath = await selectStandaloneNode({
    explicitPath: options.runtimePath, architecture: MACOS_TARGETS[target],
    ...(process.env.EXEC_OSS_HERMETIC === '1' ? { execPath: null, searchPath: '' } : {}),
  });
  const destination = await stageHarnessRuntime(target, { ...options, runtimePath });
  console.log(`Staged Core, Studio and exec-audiod runtime for ${target}: ${destination}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
