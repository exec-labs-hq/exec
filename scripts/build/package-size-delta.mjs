import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

export const MAX_EXEC_MEDIA_LOGICAL_BYTES = 512 * 1024;

const APP_NATIVE_REL_PATH = 'Contents/MacOS/app-native';
const EXEC_MEDIA_REL_PATH = 'Contents/Resources/exec-media.app/Contents/MacOS/exec-media';
const FORBIDDEN_ASSET_SUBSTRINGS = Object.freeze([
  'motion3d-runtime', 'three.min', 'three.module', 'product-orbit.glb',
]);
const FORBIDDEN_MAIN_BINARY_MARKERS = Object.freeze([
  'three.min', 'three.module',
  '/studio/video/motion3d-runtime', '/studio/video/three',
  '/studio/video/product-orbit.glb', '/studio/video/presets.json',
  '/assets/motion3d-runtime', '/assets/product-orbit',
  'exec-harness/studio/motion3d-runtime', 'exec-harness/studio/three',
  'exec-harness/studio/product-orbit.glb', 'exec-harness/studio/presets.json',
]);

function isNonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function findBinary(manifest, preferredPath, fallbackFirst = false) {
  const list = Array.isArray(manifest?.binaries) ? manifest.binaries : [];
  return list.find((entry) => entry?.relativePath === preferredPath) ?? (fallbackFirst ? list[0] ?? null : null);
}

function checkNonPositiveDelta(violations, label, baseVal, candVal, missingMsg) {
  if (!isNonNegativeNumber(baseVal) || !isNonNegativeNumber(candVal)) {
    violations.push(missingMsg);
    return NaN;
  }
  const delta = candVal - baseVal;
  if (delta > 0) violations.push(`${label} grew by +${delta} B (baseline=${baseVal}, candidate=${candVal}).`);
  return delta;
}

function isForbiddenFrontendKey(key) {
  if (typeof key !== 'string') return false;
  if (FORBIDDEN_ASSET_SUBSTRINGS.some((token) => key.includes(token))) return true;
  return /(?:^|\/)(?:studio\/video|exec-harness\/studio|assets)\/.*presets\.json(?:$|\?)/.test(key)
    || key === 'presets.json' || key === '/presets.json';
}

function listRelativeFiles(rootDir) {
  const results = [];
  if (!rootDir || !existsSync(rootDir)) return results;
  const rootMeta = lstatSync(rootDir);
  if (!rootMeta.isDirectory() || rootMeta.isSymbolicLink()) return results;
  const stack = [['', rootDir]];
  while (stack.length > 0) {
    const [prefix, current] = stack.pop();
    for (const name of readdirSync(current).sort()) {
      const fullPath = path.join(current, name);
      const relPath = prefix ? `${prefix}/${name}` : name;
      const meta = lstatSync(fullPath);
      if (meta.isSymbolicLink()) continue;
      if (meta.isDirectory()) stack.push([relPath, fullPath]);
      else if (meta.isFile()) results.push({ relPath, byteLength: meta.size });
    }
  }
  return results;
}

export function compareBaselineSizeLedger(baselineManifest, candidateManifest, options = {}) {
  const violations = [];
  if (!baselineManifest?.architecture || baselineManifest.architecture !== candidateManifest?.architecture) {
    violations.push(`Architecture mismatch: baseline=${String(baselineManifest?.architecture)} candidate=${String(candidateManifest?.architecture)}.`);
  }
  if (!baselineManifest?.targetTriple || baselineManifest.targetTriple !== candidateManifest?.targetTriple) {
    violations.push(`Target triple mismatch: baseline=${String(baselineManifest?.targetTriple)} candidate=${String(candidateManifest?.targetTriple)}.`);
  }
  const baseMain = findBinary(baselineManifest, APP_NATIVE_REL_PATH, true);
  const candMain = findBinary(candidateManifest, APP_NATIVE_REL_PATH, true);
  const mainExecutableBytes = checkNonPositiveDelta(
    violations, `mainExecutable (${candMain?.relativePath ?? APP_NATIVE_REL_PATH})`,
    baseMain?.byteLength, candMain?.byteLength, 'Missing finite mainExecutable byteLength in baseline or candidate manifest.',
  );

  const baseMediaBin = findBinary(baselineManifest, EXEC_MEDIA_REL_PATH, false);
  const candMediaBin = findBinary(candidateManifest, EXEC_MEDIA_REL_PATH, false);
  const baseMediaLogical = baselineManifest?.bundleMetrics?.mediaLogicalBytes;
  const candMediaLogical = candidateManifest?.bundleMetrics?.mediaLogicalBytes;
  const hasBinPair = isNonNegativeNumber(baseMediaBin?.byteLength) && isNonNegativeNumber(candMediaBin?.byteLength);
  const hasLogicalPair = isNonNegativeNumber(baseMediaLogical) && isNonNegativeNumber(candMediaLogical);
  let execMediaBytes = NaN;
  if (!hasBinPair && !hasLogicalPair) {
    violations.push('Missing finite execMedia binary byteLength and bundleMetrics.mediaLogicalBytes.');
  } else {
    if ((baseMediaBin != null || candMediaBin != null) && !hasBinPair) violations.push(`Incomplete execMedia binary (${EXEC_MEDIA_REL_PATH}) byteLength across manifests.`);
    if ((baseMediaLogical != null || candMediaLogical != null) && !hasLogicalPair) violations.push('Incomplete bundleMetrics.mediaLogicalBytes across manifests.');
    const binDelta = hasBinPair ? candMediaBin.byteLength - baseMediaBin.byteLength : null;
    const logicalDelta = hasLogicalPair ? candMediaLogical - baseMediaLogical : null;
    execMediaBytes = binDelta !== null && logicalDelta !== null
      ? (binDelta > 0 || logicalDelta > 0 ? Math.max(binDelta, logicalDelta) : (logicalDelta || binDelta))
      : (logicalDelta ?? binDelta);
    if (binDelta !== null && binDelta > 0) violations.push(`execMedia binary (${EXEC_MEDIA_REL_PATH}) grew by +${binDelta} B (baseline=${baseMediaBin.byteLength}, candidate=${candMediaBin.byteLength}).`);
    if (logicalDelta !== null && logicalDelta > 0) violations.push(`execMedia bundleMetrics.mediaLogicalBytes grew by +${logicalDelta} B (baseline=${baseMediaLogical}, candidate=${candMediaLogical}).`);
    if (hasBinPair && candMediaBin.byteLength > MAX_EXEC_MEDIA_LOGICAL_BYTES) violations.push(`execMedia binary (${EXEC_MEDIA_REL_PATH}) ${candMediaBin.byteLength} B exceeded ${MAX_EXEC_MEDIA_LOGICAL_BYTES} B ceiling.`);
    if (hasLogicalPair && candMediaLogical > MAX_EXEC_MEDIA_LOGICAL_BYTES) violations.push(`execMedia bundleMetrics.mediaLogicalBytes ${candMediaLogical} B exceeded ${MAX_EXEC_MEDIA_LOGICAL_BYTES} B ceiling.`);
  }

  const frontendDistBytes = checkNonPositiveDelta(
    violations, 'frontendDist logicalBytes',
    baselineManifest?.inputs?.frontendDist?.logicalBytes, candidateManifest?.inputs?.frontendDist?.logicalBytes,
    'Missing finite inputs.frontendDist.logicalBytes in baseline or candidate manifest.',
  );
  const totalLogicalBytes = checkNonPositiveDelta(
    violations, 'baseAppPayload (bundleMetrics.totalLogicalBytes)',
    baselineManifest?.bundleMetrics?.totalLogicalBytes, candidateManifest?.bundleMetrics?.totalLogicalBytes,
    'Missing finite bundleMetrics.totalLogicalBytes in baseline or candidate manifest.',
  );

  let archiveBytes = null;
  if (options.baselineArchiveBytes != null || options.candidateArchiveBytes != null) {
    const delta = checkNonPositiveDelta(
      violations, 'archiveBytes', options.baselineArchiveBytes, options.candidateArchiveBytes,
      'Both baselineArchiveBytes and candidateArchiveBytes must be finite non-negative numbers.',
    );
    archiveBytes = Number.isFinite(delta) ? delta : null;
  }

  for (const key of candidateManifest?.inputs?.frontendDist?.assetKeys ?? []) {
    if (isForbiddenFrontendKey(key)) violations.push(`frontendDist.assetKeys contains forbidden 3D runtime artifact: ${key}`);
  }
  for (const { relPath } of listRelativeFiles(options.frontendDist)) {
    if (isForbiddenFrontendKey(`/${relPath}`)) violations.push(`frontendDist contains forbidden 3D runtime file: /${relPath}`);
  }
  for (const { relPath } of listRelativeFiles(options.app)) {
    if (FORBIDDEN_ASSET_SUBSTRINGS.some((token) => relPath.includes(token)) || ((relPath.includes('studio/video/') || relPath.includes('exec-harness/studio/')) && /(?:^|\/)presets\.json$/.test(relPath))) {
      violations.push(`Packaged app contains forbidden 3D runtime file: ${relPath}`);
    }
  }

  let mainBuffer = null;
  if (options.mainBytes != null) {
    mainBuffer = Buffer.isBuffer(options.mainBytes) ? options.mainBytes : (typeof options.mainBytes === 'string' ? Buffer.from(options.mainBytes, 'utf8') : Buffer.from(options.mainBytes));
  } else if (options.app && candMain?.relativePath) {
    const mainPath = path.join(options.app, candMain.relativePath);
    if (existsSync(mainPath) && lstatSync(mainPath).isFile()) mainBuffer = readFileSync(mainPath);
  }
  if (mainBuffer) {
    for (const marker of FORBIDDEN_MAIN_BINARY_MARKERS) {
      if (mainBuffer.includes(Buffer.from(marker, 'utf8'))) violations.push(`Main executable embeds forbidden 3D runtime marker: ${marker}`);
    }
  }

  let optionalComponent;
  if (options.optionalComponent != null || options.componentDir != null) {
    const dirBytes = options.componentDir ? listRelativeFiles(options.componentDir).reduce((sum, entry) => sum + entry.byteLength, 0) : undefined;
    const installedCacheBytes = options.optionalComponent?.installedCacheBytes ?? dirBytes;
    const downloadBytes = options.optionalComponent?.downloadBytes ?? installedCacheBytes;
    if (!isNonNegativeNumber(downloadBytes) || !isNonNegativeNumber(installedCacheBytes)) {
      violations.push('optionalComponent downloadBytes and installedCacheBytes must be finite non-negative numbers.');
    } else {
      optionalComponent = { downloadBytes, installedCacheBytes };
    }
  }

  return {
    ok: violations.length === 0,
    deltas: { mainExecutableBytes, execMediaBytes, frontendDistBytes, totalLogicalBytes, archiveBytes },
    violations,
    ...(optionalComponent ? { optionalComponent } : {}),
  };
}

export function assertZeroGrowthSizeLedger(baselineManifest, candidateManifest, options = {}) {
  const report = compareBaselineSizeLedger(baselineManifest, candidateManifest, options);
  if (!report.ok) {
    throw new Error(`Zero-growth bundle size ledger failed (${report.violations.length}):\n- ${report.violations.join('\n- ')}`);
  }
  return report;
}
