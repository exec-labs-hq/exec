import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, lstat, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  verifyStagedCoreEngineHandshake,
  verifyStagedVoiceInputRuntime,
} from './verify-staged-voice-runtime.mjs';

export { verifyStagedCoreEngineHandshake, verifyStagedVoiceInputRuntime };

const execFile = promisify(execFileCallback);
const START_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 5_000;

export function parseArguments(args) {
  let app;
  let architecture;
  let requireSignature = false;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--require-signature') {
      requireSignature = true;
      continue;
    }
    if (argument === '--app' || argument === '--architecture') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value.`);
      if (argument === '--app') app = value;
      else architecture = value;
      index += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${argument}`);
  }

  if (!app || !architecture) {
    throw new Error('Specify --app <Exec.app> and --architecture <arm64|x86_64>.');
  }
  if (!['arm64', 'x86_64'].includes(architecture)) {
    throw new Error(`Unsupported macOS architecture: ${architecture}`);
  }
  return { app: path.resolve(app), architecture, requireSignature };
}

export function packagePaths(app, mainExecutable) {
  if (!/^[A-Za-z0-9._-]+$/.test(mainExecutable)) {
    throw new Error(`Invalid CFBundleExecutable value: ${mainExecutable}`);
  }
  const contents = path.join(app, 'Contents');
  const macos = path.join(contents, 'MacOS');
  const harness = path.join(contents, 'Resources', 'exec-harness');
  const harnessCore = path.join(harness, 'core');
  const engine = path.join(harness, 'engine', 'target', 'release', 'exec-audiod');
  return {
    daemon: path.join(macos, 'execd'),
    harnessCore,
    node: path.join(harness, 'node'),
    engine,
    executables: [
      path.join(macos, mainExecutable),
      path.join(macos, 'execd'),
      path.join(macos, 'execctl'),
      path.join(macos, 'exec-mcp'),
      path.join(macos, 'exec-memoryd'),
      path.join(macos, 'exec-memory-ingest'),
      path.join(harness, 'node'),
      engine,
    ],
    harnessEntrypoint: path.join(harnessCore, 'dist', 'harness-host', 'main.js'),
    voiceInputEntrypoint: path.join(harnessCore, 'dist', 'voice-input', 'main.js'),
    voiceInputProtocol: path.join(harnessCore, 'dist', 'voice-input', 'protocol.generated.js'),
    engineClient: path.join(harnessCore, 'dist', 'audio', 'engineClient.js'),
    engineProtocol: path.join(harnessCore, 'dist', 'protocol', 'engine.js'),
    harnessDependencies: path.join(harnessCore, 'node_modules'),
  };
}

async function bundleMainExecutable(app) {
  const infoPlist = path.join(app, 'Contents', 'Info.plist');
  const { stdout } = await execFile('plutil', [
    '-extract',
    'CFBundleExecutable',
    'raw',
    '-o',
    '-',
    infoPlist,
  ]);
  return stdout.trim();
}

async function assertRegularExecutable(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`Expected a regular executable at ${pathname}`);
  }
  await access(pathname, 0o1);
}

async function assertRegularFile(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`Expected a regular file at ${pathname}`);
  }
}

async function assertDirectory(pathname) {
  const metadata = await lstat(pathname);
  if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
    throw new Error(`Expected a directory at ${pathname}`);
  }
}

async function verifyArchitecture(executable, architecture) {
  const { stdout } = await execFile('lipo', ['-archs', executable]);
  if (!stdout.trim().split(/\s+/).includes(architecture)) {
    throw new Error(`${executable} does not contain the ${architecture} architecture.`);
  }
}

async function verifySignature(executable) {
  await execFile('codesign', ['--verify', '--strict', '--verbose=2', executable]);
}

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function waitForSocket(socketPath, child) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const exited = child.exitCode !== null || child.signalCode !== null;
    if (exited) throw new Error(`Packaged execd exited before it became ready (${child.exitCode ?? child.signalCode}).`);
    try {
      const metadata = await lstat(socketPath);
      if (metadata.isSocket()) return;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await delay(100);
  }
  throw new Error('Packaged execd did not create its local socket before the startup deadline.');
}

async function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await Promise.race([
    once(child, 'exit'),
    delay(EXIT_TIMEOUT_MS).then(() => {
      throw new Error('Packaged execd did not stop after SIGTERM.');
    }),
  ]);
}

export async function verifyDaemonLifecycle(daemon, { waitForReady = waitForSocket } = {}) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'execd-package-'));
  const homeRoot = path.join(dataRoot, 'home');
  const child = spawn(daemon, ['--data-root', dataRoot, '--home-root', homeRoot], {
    env: { HOME: homeRoot, PATH: process.env.PATH ?? '' },
    stdio: 'ignore',
  });
  try {
    await waitForReady(path.join(dataRoot, 'execd.sock'), child);
    assert.ok(child.kill('SIGTERM'), 'Packaged execd could not receive SIGTERM.');
    await waitForExit(child);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await Promise.race([once(child, 'exit'), delay(EXIT_TIMEOUT_MS)]);
    }
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

export async function verifyPackage({ app, architecture, requireSignature }) {
  const paths = packagePaths(app, await bundleMainExecutable(app));
  for (const executable of paths.executables) {
    await assertRegularExecutable(executable);
    await verifyArchitecture(executable, architecture);
    if (requireSignature) await verifySignature(executable);
  }
  await assertRegularFile(paths.harnessEntrypoint);
  await assertRegularFile(paths.voiceInputEntrypoint);
  await assertRegularFile(paths.voiceInputProtocol);
  await assertRegularFile(paths.engineClient);
  await assertRegularFile(paths.engineProtocol);
  await assertDirectory(paths.harnessDependencies);
  await verifyStagedVoiceInputRuntime(paths, START_TIMEOUT_MS);
  await verifyStagedCoreEngineHandshake(paths, START_TIMEOUT_MS, EXIT_TIMEOUT_MS);
  await verifyDaemonLifecycle(paths.daemon);
}

async function main() {
  await verifyPackage(parseArguments(process.argv.slice(2)));
  console.log('Verified packaged sidecars, staged Core and exec-audiod pairing, and daemon lifecycle.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
