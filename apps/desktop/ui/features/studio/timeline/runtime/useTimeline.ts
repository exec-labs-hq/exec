import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import {
  buildTimelinePlan,
  evaluateTimelineFindings,
  timelineDurationFrames,
  type Timeline,
  type TimelinePlan,
  type TimelineVerifyFinding,
} from 'exec-video/model';
import { compile, type CompileResult } from 'exec-video/compile';
import { on } from '../../../../platform/tauri/events.js';
import {
  BoundedMotionHtmlCache,
  fetchMotionBlobHtml,
  studioMediaDeriveStatus,
  studioMediaLease,
} from '../../../../platform/tauri/studio/media.js';
import { studioTimelineEdit, type StudioTimelineEditResult, type TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { readProjectMediaEntries } from '../model/timeline-media-entries.js';
import { selectTimelineSnapshot } from '../model/timeline-selectors.js';
import { sharedPeaksCache } from './sprite-cache.js';
import { resolveTimelineMedia } from './usePlayerHandle.js';

const RECOMPILE_DEBOUNCE_MS = 150;
const AV_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'm4a', 'mp3', 'wav', 'aac', 'aiff']);

export interface UseTimelineResult {
  readonly timeline: Timeline;
  readonly plan: TimelinePlan;
  readonly durationF: number;
  readonly compiled: CompileResult | null;
  readonly compileError: string | null;
  readonly verifyFindings: readonly TimelineVerifyFinding[];
  readonly editTimeline: (ops: readonly TimelineEditOp[]) => Promise<StudioTimelineEditResult>;
}

export function useTimeline(projectId: string, clientId: string, project: ProjectDoc): UseTimelineResult {
  const prevRef = useRef<Timeline | null>(null);
  const motionCacheRef = useRef<BoundedMotionHtmlCache | null>(null);
  if (!motionCacheRef.current) motionCacheRef.current = new BoundedMotionHtmlCache();

  const [timeline, setTimeline] = useState<Timeline>(() => (prevRef.current = selectTimelineSnapshot(project, null)));
  const [proxyReady, setProxyReady] = useState<ReadonlySet<string>>(() => new Set());
  const [leases, setLeases] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [motionRev, setMotionRev] = useState(0);
  const [mediaRev, setMediaRev] = useState(0);
  const [peaksRev, setPeaksRev] = useState(0);

  useEffect(() => {
    const cache = motionCacheRef.current;
    return () => { cache?.clear(); };
  }, [projectId]);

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

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    const cache = motionCacheRef.current!;
    const cacheEpoch = cache.epoch;
    const neededMotion = new Set<string>();
    const neededAv = new Set<string>();
    const neededProxy: string[] = [];
    const voiceTracks = new Set(timeline.tracks.filter((t) => t.kind === 'voice').map((t) => t.id));
    const hasDuck = timeline.tracks.some((t) => Boolean(t.duck));
    for (const clip of timeline.clips) {
      if (clip.type === 'motion') {
        if (clip.source.ext === 'html' && clip.source.hash && !cache.has(`${projectId}:${clip.source.hash}`)) {
          neededMotion.add(clip.source.hash);
        }
        continue;
      }
      if (clip.type !== 'media' || !clip.src) continue;
      if (AV_EXTENSIONS.has(clip.src.ext.toLowerCase()) && !leases.has(clip.src.hash)) neededAv.add(clip.src.hash);
      if (hasDuck && voiceTracks.has(clip.track) && !sharedPeaksCache.get(`${projectId}:${clip.src.hash}`)) {
        void sharedPeaksCache.load(projectId, clip.src.hash).then((p) => { if (alive && p) setPeaksRev((v) => v + 1); });
      }
      const w = clip.src.w ?? 0;
      const h = clip.src.h ?? 0;
      if (clip.mediaKind === 'video' && (Math.max(w, h) > 1920 || Math.min(w, h) > 1080)) neededProxy.push(clip.src.hash);
    }

    for (const hash of neededMotion) {
      void fetchMotionBlobHtml({ projectId, hash, signal: controller.signal }).then((html) => {
        if (alive && cache.set(`${projectId}:${hash}`, html, cacheEpoch)) setMotionRev((v) => v + 1);
      }).catch(() => {});
    }
    for (const hash of neededAv) {
      void studioMediaLease({ project_id: projectId, hash }).then((res) => {
        if (alive) setLeases((prev) => (prev.get(hash) === res.token ? prev : new Map(prev).set(hash, res.token)));
      }).catch(() => {});
    }
    let stopDerived: (() => void) | undefined;
    if (neededProxy.length > 0) {
      void studioMediaDeriveStatus({ project_id: projectId, hashes: neededProxy.slice(0, 64) }).then((status) => {
        if (alive) setProxyReady(new Set(Object.entries(status).filter(([, item]) => item.proxy === 'ready').map(([h]) => h)));
      }).catch(() => {});
      void on('studio://derived', (ev) => {
        if (!alive || ev.projectId !== projectId || ev.recipe !== 'proxy-v1' || ev.state !== 'ready') return;
        setProxyReady((prev) => (prev.has(ev.hash) ? prev : new Set(prev).add(ev.hash)));
      }).then((stop) => (alive ? (stopDerived = stop) : stop()), () => {});
    }
    return () => { alive = false; controller.abort(); stopDerived?.(); };
  }, [projectId, timeline.clips, timeline.tracks, leases]);

  const mediaSnapshot = useMemo(() => {
    void mediaRev;
    return readProjectMediaEntries(project, proxyReady);
  }, [project, proxyReady, mediaRev]);

  const plan = useMemo(() => buildTimelinePlan(timeline, { media: mediaSnapshot.entries }), [timeline, mediaSnapshot]);
  const verifyFindings = useMemo(
    () => evaluateTimelineFindings(timeline, { registeredHashes: mediaSnapshot.hashes, blobBytes: mediaSnapshot.bytes }),
    [timeline, mediaSnapshot],
  );
  const durationF = useMemo(() => timelineDurationFrames(timeline.clips), [timeline.clips]);

  const runCompile = useCallback((): { result: CompileResult | null; error: string | null } => {
    void peaksRev;
    void motionRev;
    if (plan.clips.length === 0) return { result: null, error: null };
    const origin = typeof window !== 'undefined' && window.location.origin !== 'null' ? window.location.origin : '';
    const peaksByHash = new Map<string, Uint8Array>();
    for (const hash of Object.keys(plan.media)) {
      const cached = sharedPeaksCache.get(`${projectId}:${hash}`);
      if (cached) peaksByHash.set(hash, cached);
    }
    const cache = motionCacheRef.current!;
    const motionFragments: Record<string, string> = {};
    for (const clip of plan.clips) {
      if (clip.type !== 'motion') continue;
      const cached = cache.get(`${projectId}:${clip.source.hash}`);
      if (cached !== undefined) motionFragments[clip.source.hash] = cached;
    }
    try {
      const result = compile(plan, {
        mode: 'preview',
        target: 'player',
        peaksByHash,
        motionFragments,
        resolveMedia: (source, requestedUse) =>
          resolveTimelineMedia({ projectId, source, requestedUse, mode: 'preview', mediaEntry: plan.media[source.hash], leaseTokens: leases }),
        resolveVendor: (name) =>
          name === 'hf-runtime' ? `${origin}/studio/video/hyperframe.runtime.iife.js`
            : name === 'gsap' ? `${origin}/studio/video/gsap.min.js`
              : name === 'kit' ? `${origin}/studio/video/exec-kit.iife.js` : '',
      });
      return { result, error: null };
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : 'Preview could not be prepared.' };
    }
  }, [plan, projectId, leases, peaksRev, motionRev]);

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

  return { timeline, plan, durationF, compiled: compileState.result, compileError: compileState.error, verifyFindings, editTimeline };
}
