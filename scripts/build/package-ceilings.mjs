import { SIDECAR_NAMES } from './build-execd-sidecars.mjs';
import { nativePackageLogicalBytes } from './package-linux-resources.mjs';
import { MACOS_DAEMON_FILENAME } from './sign-app-bundle.mjs';
import { REQUIRED_CORE_BUNDLED_ENTRYPOINTS } from './stage-execd-harness-runtime.mjs';

const PACKAGED_SIDECAR_PATHS = SIDECAR_NAMES.map((name) =>
  `Contents/MacOS/${name === 'execd' ? MACOS_DAEMON_FILENAME : name}`);

export const REQUIRED_RUST_BINARY_PATHS = Object.freeze([
  'Contents/MacOS/app-native',
  ...PACKAGED_SIDECAR_PATHS,
  'Contents/Resources/exec-harness/engine/target/release/exec-audiod',
]);

export const PACKAGING_LOCKFILES = Object.freeze([
  'apps/desktop/package-lock.json',
  'apps/desktop/src-tauri/Cargo.lock',
  'packages/core/package-lock.json',
  'packages/studio/package-lock.json',
  'packages/editor/package-lock.json',
  'packages/editor/vendor.lock.json',
  'packages/engine/Cargo.lock',
]);

export const MEDIA_WATERMARK_SOURCE = 'apps/desktop/native/exec-media/Resources/exec-export-watermark.png';
const CORE_BUNDLED_ASSETS = ['package.json', 'dist/voice-input/hey_exec.onnx'];

export const SLICE1_BUNDLE_CEILINGS = Object.freeze({
  coreFileCount: REQUIRED_CORE_BUNDLED_ENTRYPOINTS.length + CORE_BUNDLED_ASSETS.length,
  maxCoreLogicalBytes: 10 * 1024 * 1024,
  studioFileCount: 13,
  maxStudioLogicalBytes: 22 * 1024 * 1024,
});

export const SLICE2_BUNDLE_CEILINGS = Object.freeze({
  maxNodeLogicalBytes: 112 * 1024 * 1024,
  maxEngineLogicalBytes: 20 * 1024 * 1024,
  maxSidecarsLogicalBytes: 38 * 1024 * 1024,
  maxAppNativeLogicalBytes: 42 * 1024 * 1024,
  maxMacosBinariesLogicalBytes: 76 * 1024 * 1024,
  maxMediaLogicalBytes: 512 * 1024,
  maxTotalLogicalBytes: 245 * 1024 * 1024,
});

export const OSS_BUNDLE_CEILINGS = Object.freeze({
  ...SLICE2_BUNDLE_CEILINGS,
  maxOssRuntimeLogicalBytes: 96 * 1024 * 1024,
  maxTotalLogicalBytes: 341 * 1024 * 1024,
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
  const sidecarsBytes = PACKAGED_SIDECAR_PATHS.reduce(
    (sum, relativePath) => sum + byPath.get(relativePath).byteLength,
    0,
  );
  const mediaBinary = byPath.get('Contents/Resources/exec-media.app/Contents/MacOS/exec-media');
  if (!mediaBinary || mediaBinary.byteLength <= 0 || !manifest.inputs?.mediaApp?.treeSha256 || !manifest.inputs?.mediaApp?.watermarkSha256) {
    throw new Error('Missing packaged exec-media binary, tree hash, or watermark digest in manifest.');
  }
  const hasOssRuntime = manifest.inputs?.ossRuntime != null || bundleMetrics.ossRuntimeLogicalBytes != null;
  const activeCeilings = hasOssRuntime ? OSS_BUNDLE_CEILINGS : SLICE2_BUNDLE_CEILINGS;
  const checks = [
    ['Node', bundleMetrics.nodeLogicalBytes, activeCeilings.maxNodeLogicalBytes],
    ['exec-audiod', bundleMetrics.engineLogicalBytes, activeCeilings.maxEngineLogicalBytes],
    ['sidecars', sidecarsBytes, activeCeilings.maxSidecarsLogicalBytes],
    ['app-native', appNativeBytes, activeCeilings.maxAppNativeLogicalBytes],
    ['MacOS binaries', bundleMetrics.macosBinariesLogicalBytes, activeCeilings.maxMacosBinariesLogicalBytes],
    ['exec-media', bundleMetrics.mediaLogicalBytes, activeCeilings.maxMediaLogicalBytes],
    ...(hasOssRuntime ? [['oss-runtime', bundleMetrics.ossRuntimeLogicalBytes, OSS_BUNDLE_CEILINGS.maxOssRuntimeLogicalBytes]] : []),
    ['native bundle', nativePackageLogicalBytes(manifest), activeCeilings.maxTotalLogicalBytes],
  ];
  for (const [label, actual, limit] of checks) {
    if (typeof actual !== 'number' || !Number.isFinite(actual) || actual < 0 || actual > limit) {
      throw new Error(`Packaged ${label} logical size ${String(actual)} exceeded Slice 2 ceiling (${limit}).`);
    }
  }
}
