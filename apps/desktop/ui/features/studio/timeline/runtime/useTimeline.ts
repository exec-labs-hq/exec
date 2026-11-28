import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import {
  buildTimelinePlan,
  evaluateTimelineFindings,
  timelineDurationFrames,
  type MotionClip,
  type Timeline,
  type TimelinePlan,
  type TimelineVerifyFinding,
} from 'exec-video/model';
import { compile, type CompileResult } from 'exec-video/compile';
import { studioMediaDerivedSource } from '../../../../platform/tauri/studio/media.js';
import { studioTimelineEdit, type StudioTimelineEditResult, type TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { canOpenComposition, sourceDurationFrames } from '../model/imported-composition.js';
import { extractProjectBrand } from '../model/motion-prompt.js';
import { readProjectMediaEntries } from '../model/timeline-media-entries.js';
import { selectTimelineSnapshot } from '../model/timeline-selectors.js';
import { sharedPeaksCache } from './sprite-cache.js';
import { useMotionPreviewSources } from './useMotionPreviewSources.js';
import { resolvePreviewVendor, resolveTimelineMedia } from './usePlayerHandle.js';
import { useTimelineMediaLeases } from './useTimelineMediaLeases.js';

const RECOMPILE_DEBOUNCE_MS = 150;

export interface UseTimelineResult {
  readonly timeline: Timeline;
  readonly plan: TimelinePlan;
  readonly durationF: number;
  readonly compiled: CompileResult | null;
  readonly scenePreview: { result: CompileResult | null; error: string | null } | null;
  readonly motionFragments: Readonly<Record<string, string>>;
  readonly compileError: string | null;
  readonly preparingPreview: boolean;
  readonly retryMotionPreview: (() => void) | undefined;
  readonly refreshLeases: () => void;
  readonly verifyFindings: readonly TimelineVerifyFinding[];
  readonly editTimeline: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult>;
}

export function useTimeline(
  projectId: string, clientId: string, project: ProjectDoc, sceneClipId?: string, activeFrame = 0, playing = false,
): UseTimelineResult {
  const projectRef = useRef(project);
  const prevRef = useRef<Timeline | null>(null);
  const [timelineState, setTimeline] = useState<Timeline>(() => (prevRef.current = selectTimelineSnapshot(project, null)));
  const [mediaRev, setMediaRev] = useState(0);
  let timeline = timelineState;
  if (projectRef.current !== project) {
    projectRef.current = project;
    timeline = selectTimelineSnapshot(project, null);
    prevRef.current = timeline;
    setTimeline(timeline);
  }
  const { fragments: motionFragments, pending: motionPending, failed: motionFailed, retry: retryMotion } =
    useMotionPreviewSources(projectId, timeline.clips);

  useEffect(() => {
    const onUpdate = () => {
      const next = selectTimelineSnapshot(project, prevRef.current);
      if (next !== prevRef.current) {
        prevRef.current = next;
        setTimeline(next);
      }
      setMediaRev((v) => v + 1);
    };
    onUpdate();
    project.doc.on('update', onUpdate);
    return () => { project.doc.off('update', onUpdate); };
  }, [project]);

  const { leases, proxyReady, peaksRev, refreshLeases } = useTimelineMediaLeases({
    projectId, timeline, activeFrame, playing,
  });

  const mediaSnapshot = useMemo(() => {
    void mediaRev;
    return readProjectMediaEntries(project, proxyReady);
  }, [project, proxyReady, mediaRev]);

  const brand = useMemo(() => {
    void mediaRev;
    const extracted = extractProjectBrand(project);
    return { colors: extracted.colors ?? {}, fonts: [] };
  }, [project, mediaRev]);

  const plan = useMemo(() => buildTimelinePlan(timeline, { media: mediaSnapshot.entries, brand }), [timeline, mediaSnapshot, brand]);
  const verifyFindings = useMemo(
    () => evaluateTimelineFindings(timeline, { registeredHashes: mediaSnapshot.hashes, blobBytes: mediaSnapshot.bytes }),
    [timeline, mediaSnapshot],
  );
  const durationF = useMemo(() => timelineDurationFrames(timeline.clips), [timeline.clips]);

  const runCompile = useCallback((inputPlan = plan): { result: CompileResult | null; error: string | null; motionPending: boolean } => {
    void peaksRev;
    if (inputPlan.clips.length === 0) return { result: null, error: null, motionPending };
    const origin = typeof window !== 'undefined' && window.location.origin !== 'null' ? window.location.origin : '';
    const peaksByHash = new Map<string, Uint8Array>();
    for (const hash of Object.keys(plan.media)) {
      const cached = sharedPeaksCache.get(`${projectId}:${hash}`);
      if (cached) peaksByHash.set(hash, cached);
    }
    try {
      const result = compile(inputPlan, {
        mode: 'preview',
        target: 'player',
        peaksByHash,
        motionFragments,
        resolveMedia: (source, requestedUse) =>
          resolveTimelineMedia({ projectId, source, requestedUse, mode: 'preview', mediaEntry: plan.media[source.hash], leaseTokens: leases }),
        resolveVendor: (name) => resolvePreviewVendor(origin, name, projectId),
        resolvePeaks: (src) => studioMediaDerivedSource(projectId, src.hash, 'peaks-v1.bin') ?? '',
      });
      return { result, error: null, motionPending };
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : 'Preview could not be prepared.', motionPending };
    }
  }, [plan, projectId, leases, peaksRev, motionPending, motionFragments]);

  const sceneClip = timeline.clips.find((clip): clip is MotionClip => clip.id === sceneClipId && canOpenComposition(clip));
  const scenePreview = useMemo(() => {
    if (!sceneClip || !motionFragments[sceneClip.source.hash]) return null;
    const track = timeline.tracks.find(({ id }) => id === sceneClip.track);
    if (!track) return null;
    const focusedClip = sceneClip.scene ? { ...sceneClip, start: 0 }
      : { ...sceneClip, start: 0, inMs: 0, dur: sourceDurationFrames(sceneClip, timeline.settings.fps) };
    const scenePlan = buildTimelinePlan({
      settings: timeline.settings,
      tracks: [{ ...track, muted: false }],
      clips: [focusedClip],
    }, { media: plan.media, brand: plan.brand });
    return runCompile(scenePlan);
  }, [sceneClip, motionFragments, timeline.tracks, timeline.settings, plan.media, plan.brand, runCompile]);

  const [compileState, setCompileState] = useState(() => runCompile());
  const firstRender = useRef(true);

  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      setCompileState(runCompile());
      return;
    }
    const timer = setTimeout(() => setCompileState(runCompile()), RECOMPILE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [runCompile]);

  const editTimeline = useCallback(
    (ops: readonly TimelineEditOp[]) => studioTimelineEdit({ project_id: projectId, client_id: clientId, ops }),
    [projectId, clientId],
  );

  return {
    timeline, plan, durationF, motionFragments, scenePreview, compiled: compileState.result, compileError: compileState.error,
    preparingPreview: motionPending || compileState.motionPending,
    retryMotionPreview: motionFailed && !compileState.motionPending ? retryMotion : undefined,
    refreshLeases, verifyFindings, editTimeline,
  };
}
