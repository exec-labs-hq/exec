import { execFile as execFileCallback } from 'node:child_process';
import { copyFile, lstat, mkdir, realpath, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFile = promisify(execFileCallback);

export const DESKTOP_DSYM_BINARIES = Object.freeze([
  'app-native',
  'execd',
  'exec-mcp',
  'exec-memoryd',
  'exec-memory-ingest',
]);

export const ALL_RUST_DSYM_BINARIES = Object.freeze([
  ...DESKTOP_DSYM_BINARIES,
  'exec-audiod',
]);

async function defaultRun(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 60_000,
    maxBuffer: options.maxBuffer ?? 4 * 1024 * 1024,
  });
}

export function parseDwarfdumpUuids(output) {
  const uuids = {};
  for (const match of output.matchAll(/^UUID:\s+([0-9A-Fa-f-]+)\s+\(([^)]+)\)\s+/gm)) {
    uuids[match[2].trim()] = match[1].toUpperCase();
  }
  return uuids;
}

export async function extractMachOUuids(pathname, run = defaultRun) {
  const { stdout } = await run('/usr/bin/dwarfdump', ['--uuid', pathname], { timeout: 15_000 });
  return parseDwarfdumpUuids(stdout);
}

export function pairBinaryAndDsymUuids(binaryUuids, dsymUuids, label) {
  if (!binaryUuids || Object.keys(binaryUuids).length === 0) {
    throw new Error(`Missing Mach-O UUID entries for ${label}`);
  }
  if (!dsymUuids || Object.keys(dsymUuids).length === 0) {
    throw new Error(`Missing dSYM UUID entries for ${label}`);
  }
  for (const [arch, uuid] of Object.entries(binaryUuids)) {
    if (dsymUuids[arch] !== uuid) {
      throw new Error(
        `dSYM UUID mismatch for ${label} (${arch}): binary=${uuid}, dsym=${String(dsymUuids[arch])}`,
      );
    }
  }
  return dsymUuids;
}

export async function resolveSigningConfiguration(environment = process.env, run = defaultRun) {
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
  const notifyApp = path.join(contents, 'Resources', 'exec-notify.app');
  const mediaApp = path.join(contents, 'Resources', 'exec-media.app');
  const mainBin = path.join(macos, mainExecutable);
  const seenMacosInodes = new Set();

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

  // Strip after dSYMs are archived and sign nested executables before the app.
  if (stripSymbols) await stripStep(engine);
  await signStep(engine, 'com.exec.app.exec-audiod');
  if (stripSymbols) await stripStep(nodeBin);
  await signStep(nodeBin, 'com.exec.app.node', ['--entitlements', entitlementsPath]);
  await signStep(notifyApp, 'com.exec.app.exec-notify');
  await signStep(mediaApp, 'com.exec.app.exec-media');
  for (const sidecar of ['execd', 'exec-mcp', 'exec-memoryd', 'exec-memory-ingest']) {
    const sidecarPath = path.join(macos, sidecar);
    await assertSeparateRegularBinary(sidecarPath, seenMacosInodes);
    // execd loads dynamic libraries. Keep undefined and dynamically referenced symbols.
    if (stripSymbols) await stripStep(sidecarPath, sidecar === 'execd' ? ['-u', '-r'] : ['-x']);
    await signStep(sidecarPath, `com.exec.app.${sidecar}`);
  }
  await assertSeparateRegularBinary(mainBin, seenMacosInodes);
  if (stripSymbols) await stripStep(mainBin);
  await signStep(app, 'com.exec.app');
}

export async function archiveBundleDsyms({
  desktopDsymDir,
  engineDsymDir,
  outputDsymDir,
  run = defaultRun,
}) {
  if (!desktopDsymDir || !engineDsymDir || !outputDsymDir) {
    throw new Error('archiveBundleDsyms requires desktopDsymDir, engineDsymDir, and outputDsymDir.');
  }
  const canonicalDesktop = await realpath(desktopDsymDir).catch(() => null);
  const canonicalEngine = await realpath(engineDsymDir).catch(() => null);
  if (!canonicalDesktop || !canonicalEngine) {
    throw new Error('Missing desktop or engine dSYM source directory.');
  }
  const absOut = path.resolve(outputDsymDir);
  const parentReal = await realpath(path.dirname(absOut)).catch(() => null);
  const existingOut = await realpath(absOut).catch(() => null);
  const targetOut = existingOut ?? (parentReal ? path.join(parentReal, path.basename(absOut)) : absOut);
  for (const sourceRoot of [canonicalDesktop, canonicalEngine, path.resolve(desktopDsymDir), path.resolve(engineDsymDir)]) {
    const rel = path.relative(targetOut, sourceRoot);
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      throw new Error(`outputDsymDir must not alias or contain dSYM source directory: ${outputDsymDir}`);
    }
  }
  const sources = [];
  for (const name of DESKTOP_DSYM_BINARIES) {
    const candidate = path.join(desktopDsymDir, `${name}.dSYM`);
    const resolved = await resolveContainedDsym(candidate, desktopDsymDir);
    if (!resolved) throw new Error(`Missing required desktop dSYM bundle at ${candidate}`);
    sources.push([name, resolved]);
  }
  const engineCandidate = path.join(engineDsymDir, 'exec-audiod.dSYM');
  const resolvedEngine = await resolveContainedDsym(engineCandidate, engineDsymDir);
  if (!resolvedEngine) throw new Error(`Missing required engine dSYM bundle at ${engineCandidate}`);
  sources.push(['exec-audiod', resolvedEngine]);

  await rm(outputDsymDir, { recursive: true, force: true });
  await mkdir(outputDsymDir, { recursive: true });
  for (const [name, source] of sources) {
    await run('/usr/bin/ditto', [source, path.join(outputDsymDir, `${name}.dSYM`)], { timeout: 60_000 });
  }
  return outputDsymDir;
}

export async function resolveContainedDsym(candidateDsym, allowedRoot) {
  const canonicalRoot = await realpath(allowedRoot).catch(() => null);
  const resolved = await realpath(candidateDsym).catch(() => null);
  if (!canonicalRoot || !resolved) return null;
  const rel = path.relative(canonicalRoot, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Refusing dSYM outside target root: ${candidateDsym} -> ${resolved}`);
  }
  const meta = await lstat(resolved);
  return meta.isDirectory() && !meta.isSymbolicLink() ? resolved : null;
}

export async function archiveRollbackArtifact({
  existingApp,
  existingDsyms = [],
  existingManifest = null,
  rollbackDir,
  run = defaultRun,
}) {
  const exists = await lstat(existingApp).then((m) => m.isDirectory() && !m.isSymbolicLink(), () => false);
  if (!exists) return null;
  await mkdir(rollbackDir, { recursive: true });
  const staging = path.join(rollbackDir, `.staging-${process.pid}-${Date.now()}`);
  const destination = path.join(rollbackDir, 'previous-signed-bundle');
  await mkdir(path.join(staging, 'dsyms'), { recursive: true });
  try {
    await run('/usr/bin/ditto', [existingApp, path.join(staging, path.basename(existingApp))], { timeout: 120_000 });
    for (const dsym of existingDsyms) {
      const resolvedDsym = await resolveContainedDsym(dsym, path.dirname(dsym));
      if (resolvedDsym) {
        await run('/usr/bin/ditto', [resolvedDsym, path.join(staging, 'dsyms', path.basename(dsym))], { timeout: 60_000 });
      }
    }
    if (existingManifest) {
      const hasManifest = await lstat(existingManifest).then((m) => m.isFile() && !m.isSymbolicLink(), () => false);
      if (hasManifest) await copyFile(existingManifest, path.join(staging, 'build-manifest.json'));
    }
    await rm(destination, { recursive: true, force: true });
    await rename(staging, destination);
    return destination;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
