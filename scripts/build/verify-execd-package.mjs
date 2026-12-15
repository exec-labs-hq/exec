import assert from 'node:assert/strict';
import { execFile as execFileCallback, spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, lstat, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { MACOS_DAEMON_FILENAME } from './sign-app-bundle.mjs';
import {
  verifyMediaHelperMetadata,
  verifyMediaHelperResources,
  verifyPackagedExecMediaProbe,
} from './verify-exec-media-package.mjs';
import {
  verifyStagedCheckExecUiCli,
  verifyStagedCoreRuntime,
  verifyStagedHarnessHostRuntime,
  verifyStagedPiExtension,
  verifyStagedVoiceInputRuntime,
} from './verify-staged-voice-runtime.mjs';
import {
  parseCodesignDisplay,
  REQUIRED_NODE_ENTITLEMENTS,
  validateExecutableSigningPolicy,
  validateNodeEntitlements,
  verifyBundleSigningPolicy,
  verifyPackagedNodeWasm,
  verifyStagedStudioRuntime,
} from './verify-staged-studio-runtime.mjs';
import { verifyPackagedOssRuntimeIfPresent } from './verify-oss-package.mjs';

export {
  parseCodesignDisplay,
  REQUIRED_NODE_ENTITLEMENTS,
  validateExecutableSigningPolicy,
  validateNodeEntitlements,
  verifyBundleSigningPolicy,
  verifyPackagedNodeWasm,
  verifyStagedCheckExecUiCli,
  verifyStagedCoreRuntime,
  verifyStagedHarnessHostRuntime,
  verifyStagedPiExtension,
  verifyStagedStudioRuntime,
  verifyStagedVoiceInputRuntime,
};

const execFile = promisify(execFileCallback);
const START_TIMEOUT_MS = 15_000;
const EXIT_TIMEOUT_MS = 5_000;

export function parseArguments(args, environment = process.env) {
  let app;
  let architecture;
  let requireSignature = false;
  let explicitSigningMode = null;

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--require-signature') {
      requireSignature = true;
      continue;
    }
    if (argument === '--app' || argument === '--architecture' || argument === '--signing-mode') {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value.`);
      if (argument === '--app') app = value;
      else if (argument === '--architecture') architecture = value;
      else explicitSigningMode = value;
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
  if (explicitSigningMode !== null && !['none', 'local', 'release'].includes(explicitSigningMode)) {
    throw new Error(`Unsupported --signing-mode value: ${explicitSigningMode}`);
  }
  const signingMode = explicitSigningMode
    ?? (requireSignature
      ? (environment.EXEC_REQUIRE_SIGNING === '1' ? 'release' : 'local')
      : 'none');
  return {
    app: path.resolve(app),
    architecture,
    requireSignature: requireSignature || signingMode !== 'none',
    signingMode,
  };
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
  const daemon = path.join(macos, MACOS_DAEMON_FILENAME);
  const helpers = path.join(contents, 'Helpers');
  const notifyApp = path.join(helpers, 'exec-notify.app');
  const mediaApp = path.join(helpers, 'exec-media.app');
  const mediaBinary = path.join(mediaApp, 'Contents', 'MacOS', 'exec-media');
  return {
    daemon,
    notifyApp,
    mediaApp,
    mediaBinary,
    harnessCore,
    node: path.join(harness, 'node'),
    engine,
    studioHostEntrypoint: path.join(harness, 'studio', 'host.mjs'),
    executables: [
      path.join(macos, mainExecutable),
      daemon,
      path.join(macos, 'exec-mcp'),
      path.join(macos, 'exec-memoryd'),
      path.join(macos, 'exec-memory-ingest'),
      path.join(notifyApp, 'Contents', 'MacOS', 'exec-notify'),
      mediaBinary,
      path.join(harness, 'node'),
      engine,
    ],
    harnessPackageManifest: path.join(harnessCore, 'package.json'),
    harnessEntrypoint: path.join(harnessCore, 'dist', 'harness-host', 'main.js'),
    voiceInputEntrypoint: path.join(harnessCore, 'dist', 'voice-input', 'main.js'),
    checkExecUiEntrypoint: path.join(harnessCore, 'dist', 'harness-host', 'mcp', 'checkExecUiCli.js'),
    piExtensionEntrypoint: path.join(harnessCore, 'dist', 'harness-host', 'packs', 'pi', 'mcp', 'extension.js'),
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

export async function assertPathAbsent(pathname, label = pathname) {
  try {
    await lstat(pathname);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`Unexpected packaged directory or file present: ${label}`);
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

async function waitForExit(child, timeoutMs = EXIT_TIMEOUT_MS) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  let timer;
  try {
    await Promise.race([
      once(child, 'exit'),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Packaged execd did not stop after SIGTERM.')), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function verifyDaemonLifecycle(daemon, { waitForReady = waitForSocket } = {}) {
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), 'execd-package-'));
  const homeRoot = path.join(dataRoot, 'home');
  // A headless verifier owns its private socket and leaves the desktop's macOS alias alone.
  const child = spawn(daemon, ['--headless', '--data-root', dataRoot, '--home-root', homeRoot], {
    env: { HOME: homeRoot, PATH: process.env.PATH ?? '' },
    stdio: 'ignore',
    detached: process.platform !== 'win32',
  });
  try {
    await waitForReady(path.join(dataRoot, 'execd.sock'), child);
    assert.ok(child.kill('SIGTERM'), 'Packaged execd could not receive SIGTERM.');
    await waitForExit(child);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        if (process.platform !== 'win32' && child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* child already exited */ }
      await waitForExit(child).catch(() => {});
    }
    await rm(dataRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

export async function verifyPackage({
  app,
  architecture,
  requireSignature,
  signingMode = requireSignature ? 'local' : 'none',
}) {
  const paths = packagePaths(app, await bundleMainExecutable(app));
  for (const executable of paths.executables) {
    await assertRegularExecutable(executable);
    await verifyArchitecture(executable, architecture);
    if (requireSignature || signingMode !== 'none') await verifySignature(executable);
  }
  if (signingMode !== 'none') {
    await verifyBundleSigningPolicy(app, paths, signingMode);
  }
  await assertRegularFile(paths.harnessPackageManifest);
  await assertRegularFile(paths.harnessEntrypoint);
  await assertRegularFile(paths.voiceInputEntrypoint);
  await assertRegularFile(paths.checkExecUiEntrypoint);
  await assertRegularFile(paths.piExtensionEntrypoint);
  await assertRegularFile(paths.studioHostEntrypoint);
  await assertPathAbsent(paths.harnessDependencies, 'Contents/Resources/exec-harness/core/node_modules');
  await assertPathAbsent(path.join(app, 'Contents', 'Resources', 'exec-notify.app'), 'Contents/Resources/exec-notify.app');
  await assertPathAbsent(path.join(app, 'Contents', 'Resources', 'exec-media.app'), 'Contents/Resources/exec-media.app');
  await verifyPackagedOssRuntimeIfPresent(app, architecture, signingMode);
  await verifyMediaHelperMetadata(path.join(paths.mediaApp, 'Contents', 'Info.plist'));
  await verifyMediaHelperResources(paths.mediaApp);
  await verifyPackagedExecMediaProbe(paths.mediaBinary, START_TIMEOUT_MS);
  await verifyPackagedNodeWasm(paths, START_TIMEOUT_MS);
  await verifyStagedStudioRuntime(paths, START_TIMEOUT_MS, EXIT_TIMEOUT_MS);
  await verifyStagedCoreRuntime(paths, START_TIMEOUT_MS, EXIT_TIMEOUT_MS);
  await verifyDaemonLifecycle(paths.daemon);
}

async function main() {
  await verifyPackage(parseArguments(process.argv.slice(2)));
  console.log('Verified packaged sidecars, staged Core and exec-audiod pairing, and daemon lifecycle.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
