import { execFile as execFileCallback } from 'node:child_process';
import { lstat, mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  ALL_RUST_DSYM_BINARIES,
  archiveBundleDsyms,
  archiveRollbackArtifact,
  DESKTOP_DSYM_BINARIES,
  extractMachOUuids,
  pairBinaryAndDsymUuids,
  parseDwarfdumpUuids,
  resolveContainedDsym,
} from './bundle-dsyms.mjs';
import { listOssRuntimeMachOs } from './oss-postgres-relocate.mjs';
import { ossMachOIdentifier } from './verify-oss-package.mjs';

export {
  ALL_RUST_DSYM_BINARIES,
  archiveBundleDsyms,
  archiveRollbackArtifact,
  DESKTOP_DSYM_BINARIES,
  extractMachOUuids,
  pairBinaryAndDsymUuids,
  parseDwarfdumpUuids,
  resolveContainedDsym,
};

const execFile = promisify(execFileCallback);
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const audioInputEntitlements = path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/audio-input.plist');
const ossPostgresLocalEntitlements = path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/oss-postgres-local.plist');

export const MACOS_DAEMON_FILENAME = 'Exec';

async function defaultRun(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60_000,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
  });
}

export async function resolveSigningConfiguration(environment = process.env, run = defaultRun) {
  const notaryProfile = environment.EXEC_NOTARY_PROFILE?.trim() ?? '';
  if (notaryProfile.length > 0) {
    const identity = environment.APPLE_SIGNING_IDENTITY?.trim() ?? '';
    if (!identity || identity === '-' || /^Exec Local (?:Dev|QA) Code Signing$/i.test(identity)) {
      throw new Error('EXEC_NOTARY_PROFILE requires a valid Developer ID APPLE_SIGNING_IDENTITY.');
    }
    return { mode: 'release', identity };
  }
  if (environment.EXEC_REQUIRE_SIGNING === '1') {
    const identity = environment.APPLE_SIGNING_IDENTITY?.trim() ?? '';
    if (!identity || identity === '-') {
      throw new Error('EXEC_REQUIRE_SIGNING=1 requires APPLE_SIGNING_IDENTITY.');
    }
    return { mode: 'release', identity };
  }
  const explicitLocal = environment.EXEC_LOCAL_SIGNING_IDENTITY?.trim();
  if (explicitLocal) {
    return { mode: 'local', identity: explicitLocal };
  }
  const preferred = 'Exec Local Dev Code Signing';
  const keychain = await run('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning'], {
    timeout: 10_000,
  }).catch(() => ({ stdout: '' }));
  const identity = keychain.stdout.includes(`"${preferred}"`) ? preferred : '-';
  return { mode: 'local', identity };
}

async function assertSeparateRegularBinary(pathname, seenInodes) {
  const meta = await lstat(pathname);
  if (!meta.isFile() || meta.isSymbolicLink()) {
    throw new Error(`Expected regular Mach-O binary at ${pathname}`);
  }
  if (typeof meta.ino === 'number' && meta.ino > 0) {
    if (seenInodes.has(meta.ino)) {
      throw new Error(`Refusing shared hardlinked binary at ${pathname}`);
    }
    seenInodes.add(meta.ino);
  }
}

async function relocateBundledHelper(contents, helperName) {
  const legacyPath = path.join(contents, 'Resources', helperName);
  const helpersDir = path.join(contents, 'Helpers');
  const targetPath = path.join(helpersDir, helperName);
  const legacyMeta = await lstat(legacyPath).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (legacyMeta) {
    if (!legacyMeta.isDirectory() || legacyMeta.isSymbolicLink()) {
      throw new Error(`Expected helper bundle directory at ${legacyPath}`);
    }
    await mkdir(helpersDir, { recursive: true });
    await rm(targetPath, { recursive: true, force: true });
    await rename(legacyPath, targetPath);
  }
  const leftover = await lstat(legacyPath).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (leftover) {
    throw new Error(`Helper bundle was not relocated from Resources: ${legacyPath}`);
  }
  const targetMeta = await lstat(targetPath).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!targetMeta || !targetMeta.isDirectory() || targetMeta.isSymbolicLink()) {
    throw new Error(`Expected helper bundle directory at ${targetPath}`);
  }
  return targetPath;
}

async function signOssRuntimeIfPresent(ossRuntimeDir, { mode, stripSymbols, stripStep, signStep }) {
  const meta = await lstat(ossRuntimeDir).catch((err) => (err.code === 'ENOENT' ? null : Promise.reject(err)));
  if (!meta) return;
  if (!meta.isDirectory() || meta.isSymbolicLink()) {
    throw new Error(`Expected ordinary directory at ${ossRuntimeDir}`);
  }
  const machos = await listOssRuntimeMachOs(ossRuntimeDir);
  const rank = (file) => {
    const rel = path.relative(ossRuntimeDir, file).replaceAll('\\', '/');
    if (rel.startsWith('postgres/lib/') && !rel.startsWith('postgres/lib/postgresql/')) return 0;
    if (rel.startsWith('postgres/lib/postgresql/')) return 1;
    if (rel.startsWith('postgres/bin/')) return 2;
    return 3;
  };
  machos.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));

  for (const targetPath of machos) {
    const rel = path.relative(ossRuntimeDir, targetPath).replaceAll('\\', '/');
    // Go's exec-api is built with -ldflags="-s -w"; never run /usr/bin/strip on Go binaries.
    if (stripSymbols && rel.startsWith('postgres/')) {
      await stripStep(targetPath, ['-x']);
    }
    const extra = mode !== 'release' && rel.startsWith('postgres/bin/')
      ? ['--entitlements', ossPostgresLocalEntitlements]
      : [];
    await signStep(targetPath, ossMachOIdentifier(ossRuntimeDir, targetPath), extra);
  }
}

export async function signPackagedAppBundle(app, {
  mode,
  identity,
  entitlementsPath,
  mainExecutable = 'app-native',
  stripSymbols = true,
  run = defaultRun,
}) {
  if (mode !== 'local' && mode !== 'release') {
    throw new Error(`Unsupported bundle signing mode: ${String(mode)}`);
  }
  if (mode === 'release' && (!identity || identity === '-')) {
    throw new Error('Release bundle signing requires a Developer ID signing identity.');
  }
  if (!entitlementsPath) {
    throw new Error('Bundle signing requires entitlementsPath for the packaged Node runtime.');
  }
  const signer = identity || '-';
  const releaseFlags = mode === 'release' ? ['--timestamp'] : [];
  const contents = path.join(app, 'Contents');
  const macos = path.join(contents, 'MacOS');
  const harness = path.join(contents, 'Resources', 'exec-harness');
  const engine = path.join(harness, 'engine', 'target', 'release', 'exec-audiod');
  const nodeBin = path.join(harness, 'node');
  const ossRuntimeDir = path.join(contents, 'Resources', 'oss-runtime');
  if (mainExecutable.toLowerCase() === MACOS_DAEMON_FILENAME.toLowerCase()) {
    throw new Error('The app executable and background executable must have distinct names.');
  }
  const mainBin = path.join(macos, mainExecutable);
  const daemonBin = path.join(macos, MACOS_DAEMON_FILENAME);
  const seenMacosInodes = new Set();

  try {
    await rename(path.join(macos, 'execd'), daemonBin);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }

  const notifyApp = await relocateBundledHelper(contents, 'exec-notify.app');
  const mediaApp = await relocateBundledHelper(contents, 'exec-media.app');

  const stripStep = (targetPath, flags = ['-x']) => run(
    '/usr/bin/strip', [...flags, targetPath], { timeout: 60_000 },
  );
  const signStep = (targetPath, identifier, extraArgs = []) => run(
    '/usr/bin/codesign',
    [
      '--force',
      '--options', 'runtime',
      ...releaseFlags,
      '--identifier', identifier,
      ...extraArgs,
      '--sign', signer,
      targetPath,
    ],
    { timeout: 60_000 },
  );

  if (stripSymbols) await stripStep(engine);
  await signStep(engine, 'com.exec.app.exec-audiod', ['--entitlements', audioInputEntitlements]);
  if (stripSymbols) await stripStep(nodeBin);
  await signStep(nodeBin, 'com.exec.app.node', ['--entitlements', entitlementsPath]);
  await signStep(notifyApp, 'com.exec.app.exec-notify');
  await signStep(mediaApp, 'com.exec.app.exec-media');
  await signOssRuntimeIfPresent(ossRuntimeDir, { mode, stripSymbols, stripStep, signStep });
  for (const sidecar of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    const sidecarPath = sidecar === 'execd' ? daemonBin : path.join(macos, sidecar);
    await assertSeparateRegularBinary(sidecarPath, seenMacosInodes);
    if (stripSymbols) await stripStep(sidecarPath, sidecar === 'execd' ? ['-u', '-r'] : ['-x']);
    await signStep(sidecarPath, `com.exec.app.${sidecar}`);
  }
  await assertSeparateRegularBinary(mainBin, seenMacosInodes);
  if (stripSymbols) await stripStep(mainBin);
  await signStep(app, 'com.exec.app', ['--entitlements', audioInputEntitlements]);
}

export function parseSignCliArgs(argv) {
  let app = null;
  let dsymOut = null;
  let desktopDsymDir = null;
  let engineDsymDir = null;
  let stripSymbols = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--no-strip') {
      stripSymbols = false;
    } else if (arg === '--dsym-out' || arg === '--desktop-dsym-dir' || arg === '--engine-dsym-dir') {
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error(`${arg} requires a directory path.`);
      if (arg === '--dsym-out') dsymOut = path.resolve(val);
      else if (arg === '--desktop-dsym-dir') desktopDsymDir = path.resolve(val);
      else engineDsymDir = path.resolve(val);
    } else if (!arg.startsWith('--') && !app) {
      app = path.resolve(arg);
    } else {
      throw new Error(`Usage: sign-app-bundle.mjs <Exec.app> [--dsym-out <dir>] [--no-strip]`);
    }
  }
  if (!app) throw new Error('Usage: sign-app-bundle.mjs <Exec.app> [--dsym-out <dir>] [--no-strip]');
  return { app, dsymOut, desktopDsymDir, engineDsymDir, stripSymbols };
}

export function resolveDesktopDsymFallbackDir(triple, environment = process.env, root = repoRoot) {
  const targetDir = environment.EXEC_SIDECAR_CARGO_TARGET_DIR?.trim()
    || environment.CARGO_TARGET_DIR?.trim()
    || path.join(root, 'apps/desktop/src-tauri/target');
  return path.join(path.resolve(root, targetDir), triple, 'release');
}

async function resolveDefaultEngineDsymDir(environment = process.env) {
  const triple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  const engineTarget = environment.EXEC_ENGINE_CARGO_TARGET_DIR?.trim()
    ? path.resolve(repoRoot, environment.EXEC_ENGINE_CARGO_TARGET_DIR.trim())
    : path.join(repoRoot, 'packages/engine/target');
  const tripleDir = path.join(engineTarget, triple, 'release');
  const hasTriple = await lstat(path.join(tripleDir, 'exec-audiod.dSYM')).then(() => true, () => false);
  return hasTriple ? tripleDir : path.join(engineTarget, 'release');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const cli = parseSignCliArgs(process.argv.slice(2));
  const signing = await resolveSigningConfiguration({
    ...process.env,
    EXEC_REQUIRE_SIGNING: process.env.EXEC_REQUIRE_SIGNING
      ?? (process.env.APPLE_SIGNING_IDENTITY?.trim() ? '1' : '0'),
  });
  if (cli.dsymOut) {
    const triple = process.arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
    const primaryDesktopDir = cli.desktopDsymDir ?? path.resolve(cli.app, '../../..');
    const tripleDesktopDir = resolveDesktopDsymFallbackDir(triple, process.env, repoRoot);
    await archiveBundleDsyms({
      desktopDsymDir: primaryDesktopDir,
      desktopFallbackDsymDir: cli.desktopDsymDir ? null : tripleDesktopDir,
      engineDsymDir: cli.engineDsymDir ?? await resolveDefaultEngineDsymDir(process.env),
      outputDsymDir: cli.dsymOut,
    });
  }
  const entitlementsPath = path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/node.plist');
  await signPackagedAppBundle(cli.app, { ...signing, entitlementsPath, stripSymbols: cli.stripSymbols });
  await defaultRun('/usr/bin/codesign', ['--verify', '--deep', '--strict', cli.app]);
  if (signing.identity === '-') {
    process.stdout.write('Ad hoc signature for local testing. macOS permissions can reset after rebuilds.\n');
  }
}
