import { createHash } from 'node:crypto';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { readText } from '@exec-studio/project/files';
import { computeVisibleBeatRanges, isSupportedFps, quantizeRangeToFrames, type Fps, type ParamDef } from 'exec-video/model';
import {
  analyzeHyperframesProject, isMotionImportError, MotionImportError, normalizeHyperframesLocalPath,
  type GraphDiagnosticCode, type HyperframesProjectAnalysis,
} from 'exec-video/motion';
import { parseMotionGuide, type MotionGuide } from 'exec-video/templates';
import { HostError } from '../errors';
import { validateMotionAssetFile } from './motion-import-media';
import { inspectMotionPackage } from './motion-package-import';
import { collapsedWarning, splitCollapsed, validateImportPlan, type ImportFragment } from './motion-import-plan';
import { readMotionImportSource, verifyDirectoryIdentity, type ImportSourceIdentity } from './project-admission';

const MAX_SOURCE_BYTES = 256 * 1024;
const MAX_FALLBACK_SCAN_ENTRIES = 512;
const MAX_FALLBACK_CANDIDATES = 64;
const UNSUPPORTED_CODES: Readonly<Record<string, true>> = {
  nested_composition: true, inline_composition: true, embedded_media: true, playback_rate: true,
  cross_composition_effect: true, unsupported_script: true, unsupported_font: true, size_limit: true, depth_limit: true, node_limit: true,
};

export type MotionImportErrorReason = 'missing' | 'missing_asset' | 'invalid' | 'unsupported' | 'cycle' | 'stale_source' | 'timeout';

export interface MotionImportPlan {
  title: string;
  snapshotHash: string;
  canvas: { width: number; height: number; fps: number; durationSeconds: number };
  placements: ReadonlyArray<{
    id: string; name: string; kind: 'composition' | 'root_overlay'; sourcePath: string;
    startSeconds: number; durationSeconds: number; sourceInSeconds: number; trackIndex: number; sharedSource: boolean; beatsCount: number;
  }>;
  soundtracks: ReadonlyArray<{ id: string; path: string; startSeconds: number; durationSeconds: number; volume: number }>;
  controls: ReadonlyArray<{ key: string; label: string; type: string; scope: 'shared' | 'instance' }>;
  unboundControls: ReadonlyArray<{ key: string; label: string; type: string }>;
  beatsCount: number;
  warnings: ReadonlyArray<{ code: string; message: string; sceneId?: string; relativePath?: string }>;
  renderedFallback?: { relativePath: string };
}

export interface MotionImportErrorResult {
  kind: 'error'; reason: MotionImportErrorReason; message: string;
  sceneId?: string; relativePath?: string; renderedFallback?: { relativePath: string };
}

export type MotionImportInspectResult = { kind: 'guide'; guide: MotionGuide } | { kind: 'plan'; plan: MotionImportPlan } | MotionImportErrorResult;

export type AnalyzedMotionImport =
  | { kind: 'guide'; guide: MotionGuide }
  | { kind: 'package'; sourceRoot: string; rootStat: BigIntStats; plan: MotionImportPlan }
  | MotionImportErrorResult
  | {
    kind: 'ready'; sourceRoot: string; rootStat: BigIntStats; analysis: HyperframesProjectAnalysis; plan: MotionImportPlan;
    fragments: Map<string, ImportFragment>; assetHashes: Map<string, string>; renderedFallback?: { relativePath: string };
  };

export async function inspectMotionGuide(directory: string, checkLive: () => void = () => undefined, identity?: ImportSourceIdentity): Promise<MotionGuide> {
  const rootStat = await verifyDirectoryIdentity(directory, undefined, identity);
  checkLive();
  const [manifest, markdown, timeline] = await Promise.all([
    readMotionImportSource(directory, 'manifest.json', rootStat),
    readMotionImportSource(directory, 'motion.md', rootStat),
    readMotionImportSource(directory, 'timeline.json', rootStat),
  ]);
  checkLive();
  return parseMotionGuide({ manifest, markdown, timeline });
}

function mapDiagnosticReason(code: GraphDiagnosticCode): MotionImportErrorReason {
  if (code === 'cycle') return 'cycle';
  if (code === 'missing_file') return 'missing_asset';
  return Object.hasOwn(UNSUPPORTED_CODES, code) ? 'unsupported' : 'invalid';
}

async function statRegularFile(root: string, name: string): Promise<Stats | undefined> {
  const s = await lstat(join(root, name)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? undefined : Promise.reject(e)));
  if (s && (!s.isFile() || s.isSymbolicLink())) throw new MotionImportError('invalid', `The ${name} file must be a regular file.`);
  return s;
}

async function findRenderedFallback(sourceRoot: string, rootStat: BigIntStats, checkLive: () => void): Promise<{ relativePath: string } | undefined> {
  try {
    await verifyDirectoryIdentity(sourceRoot, rootStat);
    const dir = join(sourceRoot, 'renders');
    const dirStat = await lstat(dir, { bigint: true }).catch(() => undefined);
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()) return undefined;
    // Bounded iteration: never materialize the whole directory listing.
    const names: string[] = [];
    const listing = await opendir(dir);
    try {
      let scanned = 0;
      for await (const entry of listing) {
        if (++scanned > MAX_FALLBACK_SCAN_ENTRIES) break;
        if (entry.isFile() && !entry.name.startsWith('.') && /\.mp4$/i.test(entry.name)) names.push(entry.name);
        if (names.length >= MAX_FALLBACK_CANDIDATES) break;
      }
    } finally { await listing.close().catch(() => undefined); }
    // The listing must come from the same directory object we classified.
    const after = await lstat(dir, { bigint: true }).catch(() => undefined);
    if (!after || after.dev !== dirStat.dev || after.ino !== dirStat.ino) return undefined;
    for (const entry of names.sort()) {
      checkLive();
      // Open first, then judge the descriptor: no path-based check sits between identity and read.
      const handle = await open(join(dir, entry), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined);
      if (!handle) continue;
      try {
        const st = await handle.stat();
        if (!st.isFile() || st.size <= 1024) continue;
        const hdr = Buffer.allocUnsafe(12);
        const { bytesRead } = await handle.read(hdr, 0, 12, 0);
        if (bytesRead >= 8 && hdr.toString('ascii', 4, 8) === 'ftyp') return { relativePath: `renders/${entry}` };
      } finally { await handle.close().catch(() => undefined); }
    }
  } catch { /* fallback detection is best-effort */ }
  return undefined;
}

function buildPlan(analysis: HyperframesProjectAnalysis, fps: Fps, snapshotHash: string, renderedFallback?: { relativePath: string }): MotionImportPlan {
  const controlMap = new Map<string, { def: ParamDef; count: number; hasOverride: boolean }>();
  const usedDefs = new Set<string>();
  const placements = analysis.placements.map((p) => {
    usedDefs.add(p.sourcePath);
    for (const pd of analysis.definitions[p.sourcePath]?.paramDefs ?? []) {
      const prev = controlMap.get(pd.key);
      const overridden = Object.hasOwn(p.variableOverrides, pd.key);
      if (prev) { prev.count += 1; if (overridden) prev.hasOverride = true; }
      else controlMap.set(pd.key, { def: pd, count: 1, hasOverride: overridden });
    }
    const q = quantizeRangeToFrames(p.startSeconds, p.durationSeconds, fps);
    const inMs = p.sourceInSeconds > 0 ? Math.round(p.sourceInSeconds * 1_000_000) / 1000 : undefined;
    const beatsCount = p.beats.length > 0 ? computeVisibleBeatRanges({ start: q.startF, dur: q.durF, inMs, beats: p.beats }, fps).length : 0;
    return {
      id: p.id, name: p.name, kind: p.kind, sourcePath: p.sourcePath, startSeconds: p.startSeconds,
      durationSeconds: p.durationSeconds, sourceInSeconds: p.sourceInSeconds, trackIndex: p.trackIndex, sharedSource: p.sharedSource, beatsCount,
    };
  });
  const unboundMap = new Map<string, { key: string; label: string; type: string }>();
  let beatsCount = 0;
  for (const sourcePath of usedDefs) {
    const def = analysis.definitions[sourcePath];
    if (!def) continue;
    beatsCount += def.beats.length;
    for (const u of def.unboundVariables) {
      if (!controlMap.has(u.key) && !unboundMap.has(u.key)) unboundMap.set(u.key, { key: u.key, label: u.label, type: u.type });
    }
  }
  return {
    title: analysis.title, snapshotHash, canvas: { ...analysis.canvas }, placements,
    soundtracks: analysis.soundtracks.map((s) => ({ id: s.id, path: s.path, startSeconds: s.startSeconds, durationSeconds: s.durationSeconds, volume: s.volume })),
    controls: [...controlMap.values()].map(({ def, count, hasOverride }) => ({ key: def.key, label: def.label, type: def.type, scope: count > 1 && !hasOverride ? 'shared' : 'instance' })),
    unboundControls: [...unboundMap.values()],
    beatsCount,
    warnings: analysis.diagnostics.filter((d) => d.severity === 'warning').map((d) => ({
      code: d.code, message: d.message, ...(d.sceneId ? { sceneId: d.sceneId } : {}), ...(d.relativePath ? { relativePath: d.relativePath } : {}),
    })),
    ...(renderedFallback ? { renderedFallback } : {}),
  };
}

export async function analyzeMotionImportDirectory(
  sourceDirectory: string, checkLive: () => void = () => undefined, identity?: ImportSourceIdentity, verifyPackageMedia = true,
): Promise<AnalyzedMotionImport> {
  if (!isAbsolute(sourceDirectory)) throw new HostError('invalid_arguments', 'Import folders must be absolute paths.');
  const rootStat = await verifyDirectoryIdentity(sourceDirectory, undefined, identity);
  checkLive();
  if (!(await statRegularFile(sourceDirectory, 'index.html'))) {
    const packagePlan = await inspectMotionPackage(sourceDirectory, rootStat, checkLive, verifyPackageMedia);
    if (packagePlan) return { kind: 'package', sourceRoot: sourceDirectory, rootStat, plan: packagePlan };
    const [notes, manifest, timeline] = await Promise.all([
      statRegularFile(sourceDirectory, 'motion.md'), statRegularFile(sourceDirectory, 'manifest.json'), statRegularFile(sourceDirectory, 'timeline.json'),
    ]);
    if (notes && manifest && timeline) return { kind: 'guide', guide: await inspectMotionGuide(sourceDirectory, checkLive, identity) };
    return { kind: 'error', reason: 'missing', message: 'Choose an Exec motion project, a folder with index.html, or a motion.md guide package.' };
  }
  const renderedFallback = await findRenderedFallback(sourceDirectory, rootStat, checkLive);
  const fail = (err: Omit<MotionImportErrorResult, 'kind' | 'renderedFallback'>): MotionImportErrorResult => ({
    kind: 'error', ...err, ...(renderedFallback ? { renderedFallback } : {}),
  });
  let analysis = await analyzeHyperframesProject({
    readFile: async (relPath) => {
      checkLive();
      await verifyDirectoryIdentity(sourceDirectory, rootStat);
      try {
        const source = await readText(sourceDirectory, relPath, MAX_SOURCE_BYTES, true);
        await verifyDirectoryIdentity(sourceDirectory, rootStat);
        return source;
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
        if (err instanceof Error && err.message.includes('limit')) throw new MotionImportError('unsupported', `Source file "${relPath}" exceeds the 256 KiB limit.`);
        throw new MotionImportError('invalid', `Source file "${relPath}" could not be read.`);
      }
    },
  });
  const errors = analysis.diagnostics.filter((d) => d.severity === 'error');
  if (errors.length > 0) {
    const primary = errors.find((d) => d.code === 'cycle') ?? errors.find((d) => d.code === 'missing_file') ?? errors[0]!;
    return fail({ reason: mapDiagnosticReason(primary.code), message: primary.message, ...(primary.sceneId ? { sceneId: primary.sceneId } : {}), ...(primary.relativePath ? { relativePath: primary.relativePath } : {}) });
  }
  const { width, height, fps } = analysis.canvas;
  if (!isSupportedFps(fps)) return fail({ reason: 'unsupported', message: 'Exec supports 24, 25, 30, and 60 fps.' });
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 240 || width > 3840 || height < 240 || height > 3840 || width % 2 !== 0 || height % 2 !== 0) {
    return fail({ reason: 'unsupported', message: 'Canvas dimensions must be even integers between 240 and 3840.' });
  }
  if (analysis.placements.length === 0) return fail({ reason: 'invalid', message: 'No motion scenes were found in index.html.' });
  const split = splitCollapsed(analysis.placements, fps);
  if (split.kept.length === 0) return fail({ reason: 'invalid', message: 'Every scene is shorter than one frame at this frame rate.' });
  if (splitCollapsed(analysis.soundtracks, fps).collapsed.length > 0) return fail({ reason: 'invalid', message: 'A soundtrack is shorter than one frame at this frame rate.' });
  if (split.collapsed.length > 0) analysis = { ...analysis, placements: split.kept };
  const validated = validateImportPlan(analysis, fps);
  if (!validated.ok) return fail({ reason: validated.reason, message: validated.message, ...(validated.sceneId ? { sceneId: validated.sceneId } : {}) });

  const assets = new Map<string, { kind: 'image' | 'audio' | 'font'; relPath: string; sceneId?: string }>();
  const addAsset = (raw: string, kind: 'image' | 'audio' | 'font', sceneId?: string) => {
    const relPath = normalizeHyperframesLocalPath(raw, `${kind} path`, 'HyperFrames import');
    const key = `${kind}:${relPath}`;
    if (!assets.has(key)) assets.set(key, { kind, relPath, sceneId });
  };
  for (const p of analysis.placements) {
    const def = analysis.definitions[p.sourcePath];
    if (!def) continue;
    for (const img of Object.values(def.assets)) addAsset(img, 'image', p.id);
    for (const font of Object.values(def.fonts)) addAsset(font, 'font', p.id);
  }
  for (const st of analysis.soundtracks) addAsset(st.path, 'audio', st.id);

  const snapshotEntries = Object.entries(analysis.sourcesRead).map(
    ([relPath, content]) => `src:${relPath}:${createHash('sha256').update(content, 'utf8').digest('hex')}`,
  );
  const assetHashes = new Map<string, string>();
  for (const asset of [...assets.values()].sort((a, b) => a.relPath.localeCompare(b.relPath))) {
    checkLive();
    await verifyDirectoryIdentity(sourceDirectory, rootStat);
    try {
      const checked = await validateMotionAssetFile(sourceDirectory, asset.relPath, asset.kind, checkLive);
      await verifyDirectoryIdentity(sourceDirectory, rootStat);
      assetHashes.set(`${asset.kind}:${asset.relPath}`, checked.hash);
      snapshotEntries.push(`asset:${asset.kind}:${asset.relPath}:${checked.hash}`);
    } catch (err) {
      if (isMotionImportError(err)) {
        const reason: MotionImportErrorReason = err.reason === 'missing' ? 'missing_asset' : err.reason === 'unsupported' ? 'unsupported' : 'invalid';
        return fail({ reason, message: err.message, ...(asset.sceneId ? { sceneId: asset.sceneId } : {}), relativePath: asset.relPath });
      }
      throw err;
    }
  }
  const snapshotHash = createHash('sha256').update(snapshotEntries.sort().join('\n'), 'utf8').digest('hex');
  const plan = buildPlan(analysis, fps, snapshotHash, renderedFallback);
  const warnings = [...plan.warnings, ...split.collapsed.map((p) => collapsedWarning(p.id))];
  return { kind: 'ready', sourceRoot: sourceDirectory, rootStat, analysis, plan: { ...plan, warnings }, fragments: validated.fragments, assetHashes, renderedFallback };
}

export async function inspectMotionImport(
  input: { sourceDirectory: string; importSourceIdentity?: ImportSourceIdentity },
  deadline = Infinity,
  isStopping: () => boolean = () => false,
): Promise<MotionImportInspectResult> {
  const checkLive = () => {
    if (isStopping()) throw new HostError('unavailable', 'Canvas is closing.');
    if (Date.now() > deadline) throw new HostError('timeout', 'The motion import timed out.');
  };
  try {
    const analyzed = await analyzeMotionImportDirectory(input.sourceDirectory, checkLive, input.importSourceIdentity);
    return analyzed.kind === 'ready' || analyzed.kind === 'package' ? { kind: 'plan', plan: analyzed.plan } : analyzed;
  } catch (error) {
    if (error instanceof HostError && error.code === 'corrupt_media') return { kind: 'error', reason: 'missing_asset', message: error.message };
    if (error instanceof HostError && error.code !== 'invalid_arguments') throw error;
    if (isMotionImportError(error)) return { kind: 'error', reason: error.reason === 'scene_count' ? 'unsupported' : error.reason, message: error.message };
    return { kind: 'error', reason: 'invalid', message: error instanceof Error ? error.message : 'Could not inspect motion folder.' };
  }
}
