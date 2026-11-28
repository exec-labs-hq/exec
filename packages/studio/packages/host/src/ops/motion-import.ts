import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { atomicWrite, writeOnce } from '@exec-studio/project/files';
import { computeImageHash } from '@exec-studio/scene-graph';
import { boundaryToFrame, quantizeRangeToFrames, type Fps, type ParamDef, type ParamValue, type SourceRef, type TimelineOp } from 'exec-video/model';
import { isMotionImportError, MotionImportError, normalizeHyperframesLocalPath, type HyperframesPlacement, type HyperframesSoundtrack, type MotionFinding } from 'exec-video/motion';
import { HostError } from '../errors';
import { loadSession } from '../session-load';
import { validateMotionParams } from './motion-contract';
import {
  analyzeMotionImportDirectory, inspectMotionGuide, inspectMotionImport,
  type AnalyzedMotionImport, type MotionImportErrorReason, type MotionImportErrorResult, type MotionImportPlan,
} from './motion-import-inspect';
import { importMotionFont, importMotionMedia, StaleImportSourceError } from './motion-import-media';
import { packLanes } from './motion-import-plan';
import { stageMotionPackage } from './motion-package-import';
import { publishImportedProject } from './motion-import-publish';
import { createProject } from './project';
import { parseImportSourceIdentity, verifyDirectoryIdentity, type ImportSourceIdentity } from './project-admission';
import { editTimelineOp } from './timeline';

export { inspectMotionGuide, inspectMotionImport, type MotionImportErrorReason, type MotionImportErrorResult, type MotionImportPlan };

const ACTOR = 'agent:motion-import';
const BATCH_CHUNK = 60;
const sourceGroupId = (sourcePath: string) => `grp_${createHash('sha1').update(sourcePath, 'utf8').digest('hex').slice(0, 16)}`;
const localPath = (path: string) => normalizeHyperframesLocalPath(path, 'path', 'HyperFrames import');
type ReadyImport = Extract<AnalyzedMotionImport, { kind: 'ready' }>;
interface WrittenDef { source: { hash: string; ext: 'html'; bytes: number }; paramDefs: ParamDef[]; imageParams: Record<string, string>; fontAssets: Record<string, SourceRef>; }

function allocUniqueId(raw: string, used: Set<string>, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]/g, '_').replace(/^_+|_+$/g, '').slice(0, 56) || fallback;
  let id = cleaned;
  for (let n = 2; used.has(id); n += 1) id = `${cleaned.slice(0, 52)}_${n}`;
  used.add(id);
  return id;
}

async function writeImportedProject(
  stage: string,
  title: string,
  input: ReadyImport,
  deadline = Infinity,
  isStopping: () => boolean = () => false,
) {
  const [projectDir, wiringDir, blobDir] = [join(stage, 'project'), join(stage, 'wiring'), join(stage, 'blobs')];
  await Promise.all([projectDir, wiringDir, blobDir].map((dir) => mkdir(dir)));
  const checkLive = () => {
    if (isStopping()) throw new HostError('unavailable', 'Canvas is closing.');
    if (Date.now() > deadline) throw new HostError('timeout', 'The motion import timed out.');
  };
  const { projectId } = await createProject(projectDir, title);
  const session = await loadSession(projectDir, wiringDir, blobDir, () => undefined);
  let finished = false;
  try {
    session.requestDeadline = deadline;
    checkLive();
    await session.preview.close(true);
    const { analysis, sourceRoot, rootStat, plan } = input;
    await verifyDirectoryIdentity(sourceRoot, rootStat);
    const fps = analysis.canvas.fps as Fps;
    const totalFrames = Math.max(1, boundaryToFrame(analysis.canvas.durationSeconds, fps));

    const importedImages = new Map<string, string>();
    const importedFonts = new Map<string, { hash: string; ext: 'woff2'; bytes: number }>();
    const writtenDefs = new Map<string, WrittenDef>();
    const allFindings: MotionFinding[] = [];
    const expectedHash = (kind: string, rel: string) => {
      const hash = input.assetHashes.get(`${kind}:${rel}`);
      if (hash === undefined) throw new StaleImportSourceError();
      return hash;
    };

    for (const placement of analysis.placements) {
      if (writtenDefs.has(placement.sourcePath)) continue;
      const def = analysis.definitions[placement.sourcePath];
      if (!def) throw new MotionImportError('invalid', `Missing definition for "${placement.sourcePath}".`);
      checkLive();
      await verifyDirectoryIdentity(sourceRoot, rootStat);
      const fragment = input.fragments.get(placement.sourcePath);
      if (!fragment) throw new MotionImportError('invalid', `Missing validated fragment for "${placement.sourcePath}".`);
      allFindings.push(...fragment.findings);
      const utf8Bytes = Buffer.from(fragment.html, 'utf8');
      const htmlHash = computeImageHash(utf8Bytes);
      await writeOnce(projectDir, `media/${htmlHash.slice(0, 2)}/${htmlHash}.html`, fragment.html);

      const fontAssets: Record<string, SourceRef> = Object.create(null) as Record<string, SourceRef>;
      for (const [fontKey, rawPath] of Object.entries(def.fonts)) {
        checkLive();
        await verifyDirectoryIdentity(sourceRoot, rootStat);
        const rel = localPath(rawPath);
        let font = importedFonts.get(rel);
        if (!font) { font = await importMotionFont(session, sourceRoot, rel, checkLive, expectedHash('font', rel)); importedFonts.set(rel, font); }
        fontAssets[fontKey] = { hash: font.hash, ext: 'woff2', bytes: font.bytes };
      }
      const imageParams: Record<string, string> = Object.create(null) as Record<string, string>;
      for (const [imgKey, rawPath] of Object.entries(def.assets)) {
        checkLive();
        await verifyDirectoryIdentity(sourceRoot, rootStat);
        const rel = localPath(rawPath);
        let imgHash = importedImages.get(rel);
        if (!imgHash) { imgHash = (await importMotionMedia(session, sourceRoot, rel, 'image', checkLive, expectedHash('image', rel))).hash; importedImages.set(rel, imgHash); }
        imageParams[imgKey] = imgHash;
      }
      writtenDefs.set(placement.sourcePath, { source: { hash: htmlHash, ext: 'html', bytes: utf8Bytes.length }, paramDefs: def.paramDefs, imageParams, fontAssets: { ...fontAssets } });
    }

    const usedIds = new Set<string>();
    const ops: TimelineOp[] = [{
      op: 'settings', width: analysis.canvas.width, height: analysis.canvas.height, fps,
      ...(analysis.rootBackground ? { background: analysis.rootBackground } : {}),
    }];
    const motionClipIds: string[] = [];
    const motionLanes = packLanes<HyperframesPlacement>(analysis.placements, (p) => quantizeRangeToFrames(p.startSeconds, p.durationSeconds, fps));
    if (motionLanes.some((lane) => lane.some(({ durF }) => durF < 1))) throw new MotionImportError('invalid', 'A scene is shorter than one frame.');
    let motionTracks = 0, overlayTracks = 0;
    for (const lane of motionLanes) {
      const isOverlay = lane.every(({ item }) => item.kind === 'root_overlay' || item.scope === 'overlay');
      const trackId = allocUniqueId(isOverlay ? 'overlay' : 'motion', usedIds, 'motion');
      const trackName = isOverlay ? (++overlayTracks === 1 ? 'Overlay' : `Overlay ${overlayTracks}`) : (++motionTracks === 1 ? 'Motion' : `Motion ${motionTracks}`);
      ops.push({ op: 'track_add', id: trackId, kind: 'motion', name: trackName });
      for (const { item: p, startF, durF } of lane) {
        const def = analysis.definitions[p.sourcePath]!;
        const written = writtenDefs.get(p.sourcePath)!;
        const rawParams: Record<string, ParamValue> = Object.create(null) as Record<string, ParamValue>;
        for (const pd of def.paramDefs) rawParams[pd.key] = pd.default;
        Object.assign(rawParams, p.variableOverrides, written.imageParams);
        const paramCheck = validateMotionParams(def.paramDefs, rawParams);
        if (!paramCheck.ok) throw new MotionImportError('invalid', paramCheck.findings[0]?.message ?? `Invalid parameters for "${p.name}".`);
        const clipId = allocUniqueId(p.id, usedIds, 'scene');
        motionClipIds.push(clipId);
        const inMs = p.sourceInSeconds > 0 ? Math.round(p.sourceInSeconds * 1_000_000) / 1000 : undefined;
        ops.push({
          op: 'place', track: trackId, start: startF,
          clip: {
            id: clipId, type: 'motion', name: p.name, blockId: null, source: written.source, revision: 1, dur: durF,
            scope: p.scope, params: paramCheck.params, paramDefs: def.paramDefs, assets: { ...written.fontAssets },
            ...(inMs !== undefined ? { inMs } : {}), sourceDurationMs: Math.round(def.durationSeconds * 1_000_000) / 1000,
            sourcePath: p.sourcePath, sourceGroupId: sourceGroupId(p.sourcePath), ...(p.beats.length > 0 ? { beats: p.beats } : {}),
          },
        });
      }
    }

    if (analysis.soundtracks.length > 0) {
      const importedAudio = new Map<string, { hash: string; ext: string; durationMs: number }>();
      const audioLanes = packLanes<HyperframesSoundtrack>(analysis.soundtracks, (s) => quantizeRangeToFrames(s.startSeconds, s.durationSeconds, fps));
      let musicIdx = 0;
      for (const lane of audioLanes) {
        const trackId = allocUniqueId('music', usedIds, 'music');
        ops.push({ op: 'track_add', id: trackId, kind: 'music', name: ++musicIdx === 1 ? 'Soundtrack' : `Soundtrack ${musicIdx}` });
        for (const { item: st, startF, durF } of lane) {
          if (durF < 1 || startF >= totalFrames || startF + durF > totalFrames) throw new MotionImportError('invalid', 'The soundtrack must fit within the imported timeline.');
          checkLive();
          await verifyDirectoryIdentity(sourceRoot, rootStat);
          const rel = localPath(st.path);
          let audio = importedAudio.get(rel);
          if (!audio) {
            const imported = await importMotionMedia(session, sourceRoot, rel, 'audio', checkLive, expectedHash('audio', rel));
            if (imported.durationMs === undefined) throw new MotionImportError('invalid', 'The soundtrack duration could not be verified.');
            audio = { hash: imported.hash, ext: imported.ext, durationMs: imported.durationMs };
            importedAudio.set(rel, audio);
          }
          const exactFrames = (audio.durationMs * fps) / 1000;
          const avail = totalFrames - startF;
          if (st.explicitDuration && durF > Math.floor(exactFrames + 1 + 1e-6)) throw new MotionImportError('invalid', 'The soundtrack is shorter than its declared duration.');
          const placedDur = st.explicitDuration
            ? Math.min(avail, Math.max(1, Math.min(durF, Math.round(exactFrames))))
            : Math.min(avail, Math.max(1, Math.floor(exactFrames + 1e-6)));
          ops.push({ op: 'place', track: trackId, start: startF, clip: { type: 'media', mediaKind: 'audio', src: { hash: audio.hash, ext: audio.ext }, dur: placedDur, gain: st.volume } });
        }
      }
    }

    for (let i = 0; i < ops.length; i += BATCH_CHUNK) {
      checkLive();
      const res = await editTimelineOp(session, { ops: ops.slice(i, i + BATCH_CHUNK), actor: ACTOR });
      if ('error' in res) throw new MotionImportError('invalid', res.error.message);
    }
    for (const [relPath, text] of Object.entries(analysis.sourcesRead)) {
      checkLive();
      await atomicWrite(projectDir, `source/hyperframes/${localPath(relPath)}`, text);
    }
    checkLive();
    finished = true;
    return { projectId, clipId: motionClipIds[0]!, clipIds: motionClipIds, findings: allFindings, snapshotHash: plan.snapshotHash };
  } finally {
    await session.dispose(!finished);
  }
}

export async function prepareMotionImport(
  input: { sourceDirectory: string; stageDirectory: string; expectedSnapshotHash?: string; importSourceIdentity?: ImportSourceIdentity },
  deadline: number,
  isStopping: () => boolean = () => false,
) {
  const checkLive = () => {
    if (isStopping()) throw new HostError('unavailable', 'Canvas is closing.');
    if (Date.now() > deadline) throw new HostError('timeout', 'The motion import timed out.');
  };
  let renderedFallback: { relativePath: string } | undefined;
  try {
    if (!isAbsolute(input.sourceDirectory) || !isAbsolute(input.stageDirectory)) throw new HostError('invalid_arguments', 'Import folders must be absolute paths.');
    await verifyDirectoryIdentity(input.sourceDirectory, undefined, parseImportSourceIdentity(input.importSourceIdentity));
    await verifyDirectoryIdentity(input.stageDirectory);
    checkLive();
    const analyzed = await analyzeMotionImportDirectory(input.sourceDirectory, checkLive, input.importSourceIdentity, false);
    if (analyzed.kind === 'guide' || analyzed.kind === 'error') return analyzed;
    if (analyzed.kind === 'package') {
      const expectedHash = input.expectedSnapshotHash ?? analyzed.plan.snapshotHash;
      return await stageMotionPackage(analyzed.sourceRoot, analyzed.rootStat, input.stageDirectory, expectedHash, checkLive);
    }
    renderedFallback = analyzed.renderedFallback;
    if (input.expectedSnapshotHash !== undefined && input.expectedSnapshotHash !== analyzed.plan.snapshotHash) {
      return { kind: 'error' as const, reason: 'stale_source' as const, message: 'Files in this folder changed during import. Review the folder again.', ...(renderedFallback ? { renderedFallback } : {}) };
    }
    const title = analyzed.plan.title;
    if (!title || title.length > 256) throw new MotionImportError('invalid', 'Use a project title of 1 to 256 characters.');
    const imported = await writeImportedProject(input.stageDirectory, title, analyzed, deadline, isStopping);
    return { kind: 'project' as const, projectId: imported.projectId, title, snapshotHash: imported.snapshotHash };
  } catch (error) {
    if (error instanceof HostError && error.code === 'corrupt_media') {
      return { kind: 'error' as const, reason: 'missing_asset' as const, message: error.message };
    }
    if (error instanceof HostError && error.code !== 'invalid_arguments') throw error;
    if (error instanceof StaleImportSourceError) {
      return { kind: 'error' as const, reason: 'stale_source' as const, message: error.message, ...(renderedFallback ? { renderedFallback } : {}) };
    }
    if (isMotionImportError(error)) {
      const reason: MotionImportErrorReason = error.reason === 'scene_count' ? 'unsupported' : error.reason;
      return { kind: 'error' as const, reason, message: error.message, ...(renderedFallback ? { renderedFallback } : {}) };
    }
    return { kind: 'error' as const, reason: 'invalid' as const, message: error instanceof Error ? error.message : 'Could not import motion project.', ...(renderedFallback ? { renderedFallback } : {}) };
  }
}

export async function importHyperframesProject(options: { sourceDirectory: string; workspace: string; title?: string }) {
  const analyzed = await analyzeMotionImportDirectory(options.sourceDirectory);
  if (analyzed.kind === 'error') throw new Error(analyzed.message);
  if (analyzed.kind === 'guide' || analyzed.kind === 'package') throw new Error('Choose a HyperFrames project folder.');
  const title = (options.title ?? analyzed.plan.title).trim();
  if (!title || title.length > 256) throw new Error('Use a project title of 1 to 256 characters.');
  await verifyDirectoryIdentity(options.workspace);
  const editor = join(options.workspace, 'editor');
  await mkdir(editor, { recursive: true });
  await verifyDirectoryIdentity(editor);
  const stage = await mkdtemp(join(editor, '.motion-import-'));
  try {
    const imported = await writeImportedProject(stage, title, analyzed);
    const projectDir = await publishImportedProject(join(stage, 'project'), editor, title);
    return { ...imported, projectDir };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
