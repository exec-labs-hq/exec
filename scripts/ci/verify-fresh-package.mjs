#!/usr/bin/env node
import { execFile as execFileCallback } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { build as buildMedia } from '../build/build-exec-media.mjs';
import { build as buildNotify } from '../build/build-exec-notify.mjs';
import { buildAndStage, hostTarget } from '../build/build-execd-sidecars.mjs';
import {
  freshPackagePlan,
  parseFreshPackageArguments,
  SLICE1_BUNDLE_CEILINGS,
  SLICE2_BUNDLE_CEILINGS,
  validateOutputAppPath,
  verifySlice1BundleCeilings,
  verifySlice2BundleCeilings,
} from '../build/fresh-package-plan.mjs';
import { createPackageManifest, hashDirectoryTree, verifyPackagedAppAgainstManifest } from '../build/package-manifest.mjs';
import { verifyStagedLinuxRunnerResources } from '../build/package-linux-resources.mjs';
import {
  ALL_RUST_DSYM_BINARIES,
  archiveBundleDsyms,
  archiveRollbackArtifact,
  resolveContainedDsym,
  resolveSigningConfiguration,
  signPackagedAppBundle,
} from '../build/sign-app-bundle.mjs';
import {
  verifyDesktopFatalEvidenceSuite,
  verifyDesktopFatalSymbolication,
} from '../build/verify-desktop-fatal-evidence.mjs';
import { verify as verifyMediaPackage } from '../build/verify-exec-media-package.mjs';
import { verify as verifyNotifyPackage } from '../build/verify-exec-notify-package.mjs';
import { verifyPackage } from '../build/verify-execd-package.mjs';

export {
  freshPackagePlan,
  parseFreshPackageArguments,
  SLICE1_BUNDLE_CEILINGS,
  SLICE2_BUNDLE_CEILINGS,
  verifySlice1BundleCeilings,
  verifySlice2BundleCeilings,
};

const execFile = promisify(execFileCallback);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
export const repositoryRoot = path.resolve(scriptDir, '../..');

async function defaultRun(command, args, options = {}) {
  return execFile(command, args, {
    cwd: options.cwd,
    env: options.env ?? process.env,
    timeout: options.timeout ?? 1_200_000,
    maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
  });
}

async function listWorkspaceAssetNames(desktopDir) {
  const names = await readdir(path.join(desktopDir, 'dist/assets')).catch(() => []);
  return names.map((name) => `/assets/${name}`);
}

export async function buildAndVerifyFreshPackage({
  repoRoot = repositoryRoot,
  workDir: requestedWorkDir = null,
  keepWorkDir = false,
  manifestOut = null,
  outputApp = null,
  rollbackDir = null,
  targetTriple: requestedTargetTriple = null,
  nodeRuntimePath = null,
  environment = process.env,
  run = defaultRun,
} = {}) {
  if (outputApp !== null) validateOutputAppPath(outputApp);
  const ownsTempWorkDir = requestedWorkDir === null;
  const rawWorkDir = requestedWorkDir ?? await mkdtemp(path.join(os.tmpdir(), 'exec-fresh-package-'));
  await mkdir(rawWorkDir, { recursive: true });
  const workDir = await realpath(rawWorkDir);

  try {
    const targetTriple = requestedTargetTriple ?? await hostTarget(run);
    const architecture = targetTriple === 'aarch64-apple-darwin' ? 'arm64' : 'x86_64';
    const signing = await resolveSigningConfiguration(environment, run);
    const { stdout: headStdout } = await run('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: repoRoot,
      timeout: 10_000,
    });
    const gitSha = headStdout.trim();
    const plan = freshPackagePlan(
      repoRoot, workDir, targetTriple, architecture, signing, environment, { nodeRuntimePath },
    );
    const workspaceAssetsBefore = await listWorkspaceAssetNames(plan.desktopDir);

    let stagedRollback = null;
    if (outputApp && rollbackDir) {
      const existingBundleDir = path.dirname(outputApp);
      const existingDsyms = await Promise.all(
        ALL_RUST_DSYM_BINARIES.map(async (name) => {
          const colocated = path.join(existingBundleDir, 'dsyms', `${name}.dSYM`);
          if (await resolveContainedDsym(colocated, path.join(existingBundleDir, 'dsyms'))) return colocated;
          const fallbackRoot = name === 'exec-audiod' ? plan.engineDsymDirectory : plan.dsymDirectory;
          return path.join(fallbackRoot, `${name}.dSYM`);
        }),
      );
      stagedRollback = await archiveRollbackArtifact({
        existingApp: outputApp,
        existingDsyms,
        existingManifest: manifestOut,
        rollbackDir: path.join(workDir, 'rollback-staging'),
        run,
      });
    }

    await rm(plan.appBundle, { recursive: true, force: true });
    await run(
      path.join(plan.desktopDir, 'node_modules/.bin/vite'),
      ['build', '--outDir', plan.frontendDir, '--emptyOutDir'],
      { cwd: plan.desktopDir, env: plan.tauriBuildEnv },
    );
    const nonceName = `__exec_fresh_frontend_${randomBytes(12).toString('hex')}.txt`;
    await writeFile(path.join(plan.frontendDir, nonceName), `${gitSha}\n`, 'utf8');

    await Promise.all([
      buildAndStage([targetTriple], {
        root: repoRoot,
        outputDirectory: plan.binariesDir,
        environment: plan.sidecarEnv,
      }),
      run(
        process.execPath,
        [
          path.join(repoRoot, 'scripts/build/stage-execd-harness-runtime.mjs'),
          '--target', targetTriple,
          '--output-dir', plan.resourcesDir,
          '--core-dist-dir', plan.coreDistDir,
          '--studio-dist-dir', plan.studioDistDir,
          ...(plan.nodeRuntimePath ? ['--runtime', plan.nodeRuntimePath] : []),
        ],
        { cwd: repoRoot, env: plan.engineEnv },
      ),
      buildNotify({
        output: plan.notifyApp,
        architecture,
        development: signing.mode === 'local',
        identity: signing.identity,
      }),
      buildMedia({
        output: plan.mediaApp,
        architecture,
        development: signing.mode === 'local',
        identity: signing.identity,
      }),
    ]);

    await run(process.execPath, [
      path.join(repoRoot, 'scripts/build/stage-linux-runner-resources.mjs'),
      '--output-dir', path.join(plan.resourcesDir, 'linux-runner'),
      '--core-dist-dir', plan.coreDistDir, '--studio-dist-dir', plan.studioDistDir,
    ], { cwd: repoRoot, env: plan.engineEnv });

    await writeFile(plan.tauriConfigPath, `${JSON.stringify(plan.tauriConfigValue, null, 2)}\n`, 'utf8');
    await run(path.join(plan.desktopDir, 'node_modules/.bin/tauri'), plan.tauriBuildArgs, {
      cwd: plan.desktopDir,
      env: { ...plan.tauriBuildEnv, EXEC_BUILD_COMMIT: gitSha },
    });

    await archiveBundleDsyms({
      desktopDsymDir: plan.dsymDirectory,
      engineDsymDir: plan.engineDsymDirectory,
      outputDsymDir: plan.archivedDsymDirectory,
      run,
    });

    await signPackagedAppBundle(plan.appBundle, {
      mode: signing.mode,
      identity: signing.identity,
      entitlementsPath: plan.entitlementsPath,
      stripSymbols: true,
      run,
    });

    const manifest = await createPackageManifest({
      repoRoot,
      app: plan.appBundle,
      targetTriple,
      architecture,
      signingMode: signing.mode,
      signingIdentity: signing.identity,
      frontendDist: plan.frontendDir,
      nonceAssetKey: `/${nonceName}`,
      coreDist: plan.coreDistDir,
      studioDist: plan.studioDistDir,
      dsymDirectory: plan.archivedDsymDirectory,
      run,
    });
    manifest.inputs.linuxRunnerResources = await verifyStagedLinuxRunnerResources(
      path.join(plan.resourcesDir, 'linux-runner'), path.join(plan.appBundle, 'Contents'), hashDirectoryTree,
    );
    const freshAssetSet = new Set(manifest.inputs.frontendDist.assetKeys);
    const staleSentinels = workspaceAssetsBefore.filter((assetKey) => !freshAssetSet.has(assetKey));

    const baselinePath = process.env.EXEC_PACKAGE_BASELINE_MANIFEST;
    const baselineManifest = baselinePath ? JSON.parse(await readFile(baselinePath, 'utf8')) : undefined;
    await verifyPackagedAppAgainstManifest(plan.appBundle, manifest, { staleSentinels, baselineManifest });
    verifySlice1BundleCeilings(manifest);
    verifySlice2BundleCeilings(manifest);
    await verifyPackage({
      app: plan.appBundle,
      architecture,
      requireSignature: true,
      signingMode: signing.mode,
    });
    if (signing.mode === 'release') {
      await verifyNotifyPackage({ app: plan.appBundle, architecture });
      await verifyMediaPackage({ app: plan.appBundle, architecture });
    }
    await verifyDesktopFatalEvidenceSuite(plan.appBundle);
    await verifyDesktopFatalSymbolication(
      plan.appBundle,
      path.join(plan.archivedDsymDirectory, 'app-native.dSYM'),
      architecture,
    );

    const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
    await writeFile(path.join(workDir, 'build-manifest.json'), manifestJson, 'utf8');
    if (outputApp) {
      if (stagedRollback && rollbackDir) {
        const destination = path.join(rollbackDir, 'previous-signed-bundle');
        await mkdir(rollbackDir, { recursive: true });
        await rm(destination, { recursive: true, force: true });
        await rename(stagedRollback, destination);
      }
      const existingBundleDir = path.dirname(outputApp);
      const colocatedDsymDir = path.join(existingBundleDir, 'dsyms');
      await rm(outputApp, { recursive: true, force: true });
      await rm(colocatedDsymDir, { recursive: true, force: true });
      await mkdir(colocatedDsymDir, { recursive: true });
      await run('/usr/bin/ditto', [plan.appBundle, outputApp], { timeout: 120_000 });
      for (const name of ALL_RUST_DSYM_BINARIES) {
        const resolved = await resolveContainedDsym(
          path.join(plan.archivedDsymDirectory, `${name}.dSYM`),
          plan.archivedDsymDirectory,
        );
        if (!resolved) throw new Error(`Missing archived dSYM during promotion: ${name}.dSYM`);
        await run('/usr/bin/ditto', [resolved, path.join(colocatedDsymDir, `${name}.dSYM`)], { timeout: 60_000 });
      }
    }
    if (manifestOut) {
      await mkdir(path.dirname(manifestOut), { recursive: true });
      await writeFile(manifestOut, manifestJson, 'utf8');
    }
    console.log(
      `Verified fresh signed Exec.app (${signing.mode}): ${(manifest.bundleMetrics.totalLogicalBytes / (1024 * 1024)).toFixed(1)} MiB logical, core=${(manifest.bundleMetrics.coreLogicalBytes / (1024 * 1024)).toFixed(1)} MiB, studio=${(manifest.bundleMetrics.studioLogicalBytes / (1024 * 1024)).toFixed(1)} MiB`,
    );
    return manifest;
  } finally {
    if (ownsTempWorkDir && !keepWorkDir) {
      await rm(workDir, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  buildAndVerifyFreshPackage(parseFreshPackageArguments(process.argv.slice(2))).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
