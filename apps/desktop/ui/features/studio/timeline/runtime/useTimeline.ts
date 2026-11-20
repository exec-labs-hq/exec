import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDoc } from '@exec-studio/sync';
import {
  buildTimelinePlan,
  evaluateTimelineFindings,
  timelineDurationFrames,
  type PlanMediaEntry,
  type Timeline,
  type TimelinePlan,
  type TimelineVerifyFinding,
} from 'exec-video/model';
import { compile, type CompileResult } from 'exec-video/compile';
import { on } from '../../../../platform/tauri/events.js';
import { studioMediaDeriveStatus, studioMediaLease } from '../../../../platform/tauri/studio/media.js';
import { studioTimelineEdit, type StudioTimelineEditResult, type TimelineEditOp } from '../../../../platform/tauri/studio/timeline.js';
import { snapshotMediaRecord } from '../../model/media-policy.js';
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

function readProjectMediaEntries(project: ProjectDoc, proxyReadyHashes: ReadonlySet<string>): {
  entries: Record<string, PlanMediaEntry>;
  hashes: Set<string>;
  bytes: Map<string, number>;
} {
  const entries: Record<string, PlanMediaEntry> = {};
  const hashes = new Set<string>();
  const bytes = new Map<string, number>();
  for (const [hash, entry] of project.media.entries()) {
    const rec = snapshotMediaRecord(hash, entry);
    if (!rec) continue;
    hashes.add(hash);
    bytes.set(hash, rec.bytes);
    entries[hash] = {
      ext: rec.ext,
      ...(rec.durationMs !== undefined ? { durationMs: rec.durationMs } : {}),
      ...(rec.width > 0 ? { w: rec.width } : {}),
      ...(rec.height > 0 ? { h: rec.height } : {}),
      ...(rec.hasAudio !== undefined ? { hasAudio: rec.hasAudio } : {}),
      proxyReady: proxyReadyHashes.has(hash),
    };
  }
  return { entries, hashes, bytes };
}

export function useTimeline(projectId: string, clientId: string, project: ProjectDoc): UseTimelineResult {
  const prevRef = useRef<Timeline | null>(null);
  const [timeline, setTimeline] = useState<Timeline>(() => (prevRef.current = selectTimelineSnapshot(project, null)));
  const [proxyReady, setProxyReady] = useState<ReadonlySet<string>>(() => new Set());
  const [leases, setLeases] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [mediaRev, setMediaRev] = useState(0);
  const [peaksRev, setPeaksRev] = useState(0);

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
    const neededAv = new Set<string>();
    const neededProxy: string[] = [];
    const voiceTracks = new Set(timeline.tracks.filter((t) => t.kind === 'voice').map((t) => t.id));
    const hasDuck = timeline.tracks.some((t) => Boolean(t.duck));
    for (const clip of timeline.clips) {
      if (clip.type !== 'media' || !clip.src) continue;
      if (AV_EXTENSIONS.has(clip.src.ext.toLowerCase()) && !leases.has(clip.src.hash)) neededAv.add(clip.src.hash);
      if (hasDuck && voiceTracks.has(clip.track) && !sharedPeaksCache.get(`${projectId}:${clip.src.hash}`)) {
        void sharedPeaksCache.load(projectId, clip.src.hash).then((p) => { if (alive && p) setPeaksRev((v) => v + 1); });
      }
      const w = clip.src.w ?? 0;
      const h = clip.src.h ?? 0;
      if (clip.mediaKind === 'video' && (Math.max(w, h) > 1920 || Math.min(w, h) > 1080)) neededProxy.push(clip.src.hash);
    }
    for (const hash of neededAv) {
      void studioMediaLease({ project_id: projectId, hash }).then((res) => {
        if (!alive) return;
        setLeases((prev) => (prev.get(hash) === res.token ? prev : new Map(prev).set(hash, res.token)));
      }).catch(() => {});
    }
    let stopDerived: (() => void) | undefined;
    if (neededProxy.length > 0) {
      void studioMediaDeriveStatus({ project_id: projectId, hashes: neededProxy.slice(0, 64) }).then((status) => {
        if (!alive) return;
        setProxyReady(new Set(Object.entries(status).filter(([, item]) => item.proxy === 'ready').map(([h]) => h)));
      }).catch(() => {});
      void on('studio://derived', (ev) => {
        if (!alive || ev.projectId !== projectId || ev.recipe !== 'proxy-v1' || ev.state !== 'ready') return;
        setProxyReady((prev) => (prev.has(ev.hash) ? prev : new Set(prev).add(ev.hash)));
      }).then((stop) => (alive ? (stopDerived = stop) : stop()), () => {});
    }
    return () => { alive = false; stopDerived?.(); };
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
    if (plan.clips.length === 0) return { result: null, error: null };
    const origin = typeof window !== 'undefined' && window.location.origin !== 'null' ? window.location.origin : '';
    const peaksByHash = new Map<string, Uint8Array>();
    for (const hash of Object.keys(plan.media)) {
      const cached = sharedPeaksCache.get(`${projectId}:${hash}`);
      if (cached) peaksByHash.set(hash, cached);
    }
    try {
      const result = compile(plan, {
        mode: 'preview',
        target: 'player',
        peaksByHash,
        resolveMedia: (source, requestedUse) =>
          resolveTimelineMedia({ projectId, source, requestedUse, mode: 'preview', mediaEntry: plan.media[source.hash], leaseTokens: leases }),
        resolveVendor: (name) =>
          name === 'hf-runtime' ? `${origin}/studio/video/hyperframe.runtime.iife.js` : name === 'gsap' ? `${origin}/studio/video/gsap.min.js` : '',
      });
      return { result, error: null };
    } catch (err) {
      return { result: null, error: err instanceof Error ? err.message : 'Preview could not be prepared.' };
    }
  }, [plan, projectId, leases, peaksRev]);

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
