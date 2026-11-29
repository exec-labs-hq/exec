import { realpathSync } from 'node:fs';
import { nativePackageLogicalBytes } from './package-linux-resources.mjs';
import os from 'node:os';
import path from 'node:path';
import { SIDECAR_NAMES } from './build-execd-sidecars.mjs';
import { REQUIRED_CORE_BUNDLED_ENTRYPOINTS } from './stage-execd-harness-runtime.mjs';

const STRIPPED_LOCAL_APPLE_VARS = [
  'APPLE_ID',
  'APPLE_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_ISSUER',
  'APPLE_API_KEY_PATH',
];

const TARGET_ARCHITECTURES = Object.freeze({
  'aarch64-apple-darwin': 'arm64',
  'x86_64-apple-darwin': 'x86_64',
});

const REQUIRED_RUST_BINARY_PATHS = Object.freeze([
  'Contents/MacOS/app-native',
  ...SIDECAR_NAMES.map((name) => `Contents/MacOS/${name}`),
  'Contents/Resources/exec-harness/engine/target/release/exec-audiod',
]);

export const PACKAGING_LOCKFILES = Object.freeze([
  'apps/desktop/package-lock.json', 'apps/desktop/src-tauri/Cargo.lock',
  'packages/core/package-lock.json', 'packages/studio/package-lock.json',
  'packages/editor/package-lock.json', 'packages/editor/vendor.lock.json',
  'packages/engine/Cargo.lock',
]);
export const MEDIA_WATERMARK_SOURCE = 'apps/desktop/native/exec-media/Resources/exec-export-watermark.png';
const CORE_BUNDLED_ASSETS = ['package.json', 'dist/voice-input/hey_exec.onnx'];
export const SLICE1_BUNDLE_CEILINGS = Object.freeze({
  coreFileCount: REQUIRED_CORE_BUNDLED_ENTRYPOINTS.length + CORE_BUNDLED_ASSETS.length,
  maxCoreLogicalBytes: 10 * 1024 * 1024,
  studioFileCount: 13, maxStudioLogicalBytes: 22 * 1024 * 1024,
});
export const SLICE2_BUNDLE_CEILINGS = Object.freeze({
  maxNodeLogicalBytes: 112 * 1024 * 1024, maxEngineLogicalBytes: 20 * 1024 * 1024,
  maxSidecarsLogicalBytes: 38 * 1024 * 1024, maxAppNativeLogicalBytes: 42 * 1024 * 1024,
  maxMacosBinariesLogicalBytes: 76 * 1024 * 1024, maxMediaLogicalBytes: 512 * 1024,
  maxTotalLogicalBytes: 245 * 1024 * 1024,
});
export function verifySlice1BundleCeilings(manifest) {
  const { bundleMetrics, inputs } = manifest;
  if (bundleMetrics.coreFileCount !== SLICE1_BUNDLE_CEILINGS.coreFileCount) {
    throw new Error(
      `Packaged Core file count ${bundleMetrics.coreFileCount} violated Slice 1 ceiling (${SLICE1_BUNDLE_CEILINGS.coreFileCount}).`,
    );
  }
  if (bundleMetrics.coreLogicalBytes > SLICE1_BUNDLE_CEILINGS.maxCoreLogicalBytes) {
    throw new Error(
      `Packaged Core logical size ${bundleMetrics.coreLogicalBytes} exceeded Slice 1 ceiling (${SLICE1_BUNDLE_CEILINGS.maxCoreLogicalBytes}).`,
    );
  }
  if (inputs.studioRuntime.fileCount !== SLICE1_BUNDLE_CEILINGS.studioFileCount) {
    throw new Error(
      `Packaged Studio file count ${inputs.studioRuntime.fileCount} violated Slice 1 ceiling (${SLICE1_BUNDLE_CEILINGS.studioFileCount}).`,
    );
  }
  if (bundleMetrics.studioLogicalBytes > SLICE1_BUNDLE_CEILINGS.maxStudioLogicalBytes) {
    throw new Error(
      `Packaged Studio logical size ${bundleMetrics.studioLogicalBytes} exceeded Slice 1 ceiling (${SLICE1_BUNDLE_CEILINGS.maxStudioLogicalBytes}).`,
    );
  }
}

export function verifySlice2BundleCeilings(manifest) {
  const { architecture, binaries = [], bundleMetrics = {} } = manifest ?? {};
  if (!['arm64', 'x86_64'].includes(architecture)) {
    throw new Error(`Unsupported manifest architecture for Slice 2 verification: ${String(architecture)}`);
  }
  const byPath = new Map();
  for (const entry of binaries) {
    if (byPath.has(entry.relativePath)) {
      throw new Error(`Duplicate binary entry in manifest: ${entry.relativePath}`);
    }
    byPath.set(entry.relativePath, entry);
  }
  for (const relPath of REQUIRED_RUST_BINARY_PATHS) {
    const entry = byPath.get(relPath);
    if (!entry) throw new Error(`Missing required packaged Rust binary in manifest: ${relPath}`);
    const binUuid = entry.uuids?.[architecture];
    const dsymUuid = entry.dsymUuids?.[architecture];
    if (!binUuid || !dsymUuid || binUuid !== dsymUuid) {
      throw new Error(`Rust binary ${relPath} lacks paired ${architecture} dSYM UUID.`);
    }
  }
  const appNativeBytes = byPath.get('Contents/MacOS/app-native').byteLength;
  const sidecarsBytes = SIDECAR_NAMES.reduce(
    (sum, name) => sum + byPath.get(`Contents/MacOS/${name}`).byteLength,
    0,
  );
  const mediaBinary = byPath.get('Contents/Resources/exec-media.app/Contents/MacOS/exec-media');
  if (!mediaBinary || mediaBinary.byteLength <= 0 || !manifest.inputs?.mediaApp?.treeSha256 || !manifest.inputs?.mediaApp?.watermarkSha256) {
    throw new Error('Missing packaged exec-media binary, tree hash, or watermark digest in manifest.');
  }
  const checks = [
    ['Node', bundleMetrics.nodeLogicalBytes, SLICE2_BUNDLE_CEILINGS.maxNodeLogicalBytes],
    ['exec-audiod', bundleMetrics.engineLogicalBytes, SLICE2_BUNDLE_CEILINGS.maxEngineLogicalBytes],
    ['sidecars', sidecarsBytes, SLICE2_BUNDLE_CEILINGS.maxSidecarsLogicalBytes],
    ['app-native', appNativeBytes, SLICE2_BUNDLE_CEILINGS.maxAppNativeLogicalBytes],
    ['MacOS binaries', bundleMetrics.macosBinariesLogicalBytes, SLICE2_BUNDLE_CEILINGS.maxMacosBinariesLogicalBytes],
    ['exec-media', bundleMetrics.mediaLogicalBytes, SLICE2_BUNDLE_CEILINGS.maxMediaLogicalBytes],
    ['native bundle', nativePackageLogicalBytes(manifest), SLICE2_BUNDLE_CEILINGS.maxTotalLogicalBytes],
  ];
  for (const [label, actual, limit] of checks) {
    if (typeof actual !== 'number' || !Number.isFinite(actual) || actual < 0 || actual > limit) {
      throw new Error(`Packaged ${label} logical size ${String(actual)} exceeded Slice 2 ceiling (${limit}).`);
    }
  }
}

function tryRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return null;
  }
}

export function validateOutputAppPath(value) {
  if (!value || typeof value !== 'string' || !path.isAbsolute(value)) {
    throw new Error('Invalid or non-absolute option: --output-app');
  }
  const resolved = path.resolve(value);
  if (path.extname(resolved) !== '.app' || path.basename(resolved) === '.app') {
    throw new Error(`--output-app must name a .app bundle: ${value}`);
  }
  const parentDir = path.dirname(resolved);
  const realParentDir = tryRealpath(parentDir);
  const forbiddenParents = new Set([
    '/',
    '/Applications',
    '/System/Applications',
    path.resolve(os.homedir(), 'Applications'),
    '/tmp',
    '/private/tmp',
    path.resolve(os.tmpdir()),
  ]);
  for (const candidate of [...forbiddenParents]) {
    const real = tryRealpath(candidate);
    if (real) forbiddenParents.add(real);
  }
  if (forbiddenParents.has(parentDir) || (realParentDir && forbiddenParents.has(realParentDir))) {
    throw new Error(
      `--output-app must reside inside a dedicated staging directory, not shared directory ${parentDir}`,
    );
  }
}

export function parseFreshPackageArguments(args) {
  const options = {
    workDir: null, keepWorkDir: false, manifestOut: null,
    outputApp: null, rollbackDir: null, targetTriple: null, nodeRuntimePath: null,
  };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--keep-work-dir') {
      options.keepWorkDir = true;
      continue;
    }
    const value = args[index + 1];
    if (arg === '--target') {
      if (!value || !(value in TARGET_ARCHITECTURES)) throw new Error(`Invalid --target: ${String(value)}`);
      options.targetTriple = value;
      index += 1;
      continue;
    }
    const key = {
      '--work-dir': 'workDir', '--manifest-out': 'manifestOut',
      '--output-app': 'outputApp', '--rollback-dir': 'rollbackDir', '--node-runtime': 'nodeRuntimePath',
    }[arg];
    if (!key || !value || value.startsWith('--') || !path.isAbsolute(value)) {
      throw new Error(`Invalid or non-absolute option: ${arg}`);
    }
    if (key === 'outputApp') validateOutputAppPath(value);
    options[key] = value;
    index += 1;
  }
  return options;
}

export function freshPackagePlan(
  repoRoot, workDir, targetTriple, architecture, signing, environment = process.env, options = {},
) {
  if (!path.isAbsolute(workDir)) throw new Error('Fresh package work directory must be absolute.');
  const expectedArch = TARGET_ARCHITECTURES[targetTriple];
  if (!expectedArch) throw new Error(`Unsupported macOS target triple: ${targetTriple}`);
  if (!['arm64', 'x86_64'].includes(architecture)) throw new Error(`Unsupported macOS architecture: ${architecture}`);
  if (architecture !== expectedArch) {
    throw new Error(`Target triple ${targetTriple} requires architecture ${expectedArch}, got ${architecture}.`);
  }
  const nodeRuntimePath = typeof options === 'string' ? options : (options?.nodeRuntimePath ?? null);
  if (nodeRuntimePath !== null && !path.isAbsolute(nodeRuntimePath)) {
    throw new Error('Node runtime path must be absolute.');
  }
  if (environment.TAURI_ENV_DEBUG) {
    throw new Error('Fresh release package verification refuses TAURI_ENV_DEBUG.');
  }
  if (Object.keys(environment).some((k) => k.startsWith('CARGO_PROFILE_RELEASE_') && environment[k])) {
    throw new Error('Fresh release package verification refuses CARGO_PROFILE_RELEASE_* overrides.');
  }

  const desktopDir = path.join(repoRoot, 'apps/desktop');
  const cargoTargetDir = environment.EXEC_PACKAGE_SMOKE_TARGET_DIR
    ? path.resolve(repoRoot, environment.EXEC_PACKAGE_SMOKE_TARGET_DIR)
    : path.join(repoRoot, 'apps/desktop/src-tauri/target/package-smoke');
  const engineTargetDir = environment.EXEC_PACKAGE_SMOKE_ENGINE_TARGET_DIR
    ? path.resolve(repoRoot, environment.EXEC_PACKAGE_SMOKE_ENGINE_TARGET_DIR)
    : path.join(repoRoot, 'packages/engine/target/package-smoke');

  const frontendDir = path.join(workDir, 'frontend');
  const binariesDir = path.join(workDir, 'binaries');
  const resourcesDir = path.join(workDir, 'resources');
  const coreDistDir = path.join(workDir, 'core-dist');
  const studioDistDir = path.join(workDir, 'studio-dist');
  const notifyApp = path.join(resourcesDir, 'exec-notify.app');
  const mediaApp = path.join(resourcesDir, 'exec-media.app');
  const tauriConfigPath = path.join(workDir, 'tauri.fresh-package.json');
  const dsymDirectory = path.join(cargoTargetDir, targetTriple, 'release');
  const engineDsymDirectory = path.join(engineTargetDir, targetTriple, 'release');
  const archivedDsymDirectory = path.join(workDir, 'dsyms');
  const appBundle = path.join(dsymDirectory, 'bundle/macos/Exec.app');

  const cleanEnv = { ...environment, NODE_ENV: 'production' };
  for (const key of STRIPPED_LOCAL_APPLE_VARS) delete cleanEnv[key];

  return {
    desktopDir,
    cargoTargetDir,
    engineTargetDir,
    nodeRuntimePath,
    frontendDir,
    binariesDir,
    resourcesDir,
    coreDistDir,
    studioDistDir,
    notifyApp,
    mediaApp,
    tauriConfigPath,
    dsymDirectory,
    engineDsymDirectory,
    archivedDsymDirectory,
    appBundle,
    entitlementsPath: path.join(repoRoot, 'apps/desktop/src-tauri/entitlements/node.plist'),
    sidecarEnv: {
      ...cleanEnv,
      EXEC_ISOLATED_QA: '',
      EXEC_SIDECAR_CARGO_TARGET_DIR: cargoTargetDir,
      CARGO_TARGET_DIR: cargoTargetDir,
    },
    engineEnv: {
      ...cleanEnv,
      EXEC_ENGINE_CARGO_TARGET_DIR: engineTargetDir,
      CARGO_TARGET_DIR: engineTargetDir,
    },
    tauriBuildEnv: { ...cleanEnv, EXEC_ISOLATED_QA: '', CARGO_TARGET_DIR: cargoTargetDir },
    tauriConfigValue: {
      identifier: 'com.exec.app',
      productName: 'Exec',
      build: {
        runner: path.join(repoRoot, 'scripts/build/desktop-cargo-runner.sh'),
        frontendDist: frontendDir,
        beforeBuildCommand: '',
      },
      bundle: {
        active: true,
        targets: ['app'],
        createUpdaterArtifacts: false,
        externalBin: SIDECAR_NAMES.map((name) => path.join(binariesDir, name)),
        resources: {
          'resources/exec-harness': null,
          'resources/exec-notify.app': null,
          'resources/exec-media.app': null,
          'resources/linux-runner': null,
          [path.join(resourcesDir, 'exec-harness')]: 'exec-harness',
          [notifyApp]: 'exec-notify.app',
          [mediaApp]: 'exec-media.app',
          [path.join(resourcesDir, 'linux-runner')]: 'linux-runner',
        },
      },
    },
    tauriBuildArgs: [
      'build',
      '--config', tauriConfigPath,
      '--target', targetTriple,
      '--bundles', 'app',
      '--no-sign',
      '--',
      '--locked',
    ],
  };
}
