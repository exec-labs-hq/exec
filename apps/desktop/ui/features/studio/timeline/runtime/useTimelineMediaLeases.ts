import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Timeline } from 'exec-video/model';
import { on } from '../../../../platform/tauri/events.js';
import { studioMediaDeriveStatus, studioMediaLease } from '../../../../platform/tauri/studio/media.js';
import { sharedPeaksCache } from './sprite-cache.js';

const AV_EXTENSIONS: Record<string, true> = { mp4: true, mov: true, m4v: true, m4a: true, mp3: true, wav: true, aac: true, aiff: true };
export const MAX_ACTIVE_MEDIA_LEASES = 8;
export const LEASE_REFRESH_BEFORE_TTL_MS = 48_000;

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_MAP: ReadonlyMap<string, string> = new Map();

interface ScopedLeases {
  readonly projectId: string;
  readonly tokens: ReadonlyMap<string, string>;
  readonly issuedAt: ReadonlyMap<string, number>;
}

export function selectActiveAvHashes(timeline: Timeline, activeFrame: number): string[] {
  const distByHash = new Map<string, { dist: number; start: number }>();
  for (const clip of timeline.clips) {
    if (clip.type !== 'media' || !clip.src || !AV_EXTENSIONS[clip.src.ext.toLowerCase()]) continue;
    const end = clip.start + clip.dur;
    const dist = activeFrame >= clip.start && activeFrame <= end ? 0 : activeFrame < clip.start ? clip.start - activeFrame : activeFrame - end;
    const prev = distByHash.get(clip.src.hash);
    if (!prev || dist < prev.dist || (dist === prev.dist && clip.start < prev.start)) {
      distByHash.set(clip.src.hash, { dist, start: clip.start });
    }
  }
  return [...distByHash.entries()]
    .sort((a, b) => a[1].dist - b[1].dist || a[1].start - b[1].start)
    .slice(0, MAX_ACTIVE_MEDIA_LEASES)
    .map(([hash]) => hash);
}

export function useTimelineMediaLeases(args: {
  readonly projectId: string;
  readonly timeline: Timeline;
  readonly activeFrame: number;
  readonly playing: boolean;
}) {
  const { projectId, timeline, activeFrame, playing } = args;
  const [proxyState, setProxyState] = useState<{ projectId: string; ready: ReadonlySet<string> }>(() => ({ projectId, ready: EMPTY_SET }));
  const [leaseState, setLeaseState] = useState<ScopedLeases>(() => ({ projectId, tokens: EMPTY_MAP, issuedAt: new Map() }));
  const [peaksRev, setPeaksRev] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const inflightRef = useRef(new Set<string>());
  const leaseStateRef = useRef(leaseState);
  leaseStateRef.current = leaseState;

  useEffect(() => {
    inflightRef.current.clear();
    setProxyState((prev) => (prev.projectId === projectId ? prev : { projectId, ready: EMPTY_SET }));
    setLeaseState((prev) => (prev.projectId === projectId ? prev : { projectId, tokens: EMPTY_MAP, issuedAt: new Map() }));
  }, [projectId]);

  const proxyHashesKey = useMemo(() => {
    const set = new Set<string>();
    for (const clip of timeline.clips) {
      if (clip.type !== 'media' || !clip.src || clip.mediaKind !== 'video') continue;
      const w = clip.src.w ?? 0, h = clip.src.h ?? 0;
      if (Math.max(w, h) > 1920 || Math.min(w, h) > 1080) set.add(clip.src.hash);
    }
    return [...set].sort().join(',');
  }, [timeline.clips]);

  useEffect(() => {
    if (!proxyHashesKey) return;
    let alive = true;
    let stopDerived: (() => void) | undefined;
    const hashes = proxyHashesKey.split(',').slice(0, 64);
    void studioMediaDeriveStatus({ project_id: projectId, hashes }).then((status) => {
      if (!alive) return;
      const ready = new Set(Object.entries(status).filter(([, item]) => item.proxy === 'ready').map(([h]) => h));
      setProxyState({ projectId, ready });
    }).catch(() => {});
    void on('studio://derived', (ev) => {
      if (!alive || ev.projectId !== projectId || ev.recipe !== 'proxy-v1' || ev.state !== 'ready') return;
      setProxyState((prev) => {
        const base = prev.projectId === projectId ? prev.ready : EMPTY_SET;
        return base.has(ev.hash) ? prev : { projectId, ready: new Set(base).add(ev.hash) };
      });
    }).then((stop) => (alive ? (stopDerived = stop) : stop()), () => {});
    return () => { alive = false; stopDerived?.(); };
  }, [projectId, proxyHashesKey]);

  useEffect(() => {
    let alive = true;
    const voiceTracks = new Set(timeline.tracks.filter((t) => t.kind === 'voice').map((t) => t.id));
    if (timeline.tracks.some((t) => Boolean(t.duck))) {
      for (const clip of timeline.clips) {
        if (clip.type === 'media' && clip.src && voiceTracks.has(clip.track) && !sharedPeaksCache.get(`${projectId}:${clip.src.hash}`)) {
          void sharedPeaksCache.load(projectId, clip.src.hash).then((p) => { if (alive && p) setPeaksRev((v) => v + 1); });
        }
      }
    }
    return () => { alive = false; };
  }, [projectId, timeline.clips, timeline.tracks]);

  const targetHashesKey = useMemo(() => selectActiveAvHashes(timeline, activeFrame).join(','), [timeline, activeFrame]);

  useEffect(() => {
    let alive = true;
    const targetHashes = targetHashesKey ? targetHashesKey.split(',') : [];
    const cur = leaseStateRef.current.projectId === projectId ? leaseStateRef.current : { projectId, tokens: EMPTY_MAP, issuedAt: new Map<string, number>() };
    const now = Date.now();
    for (const hash of targetHashes) {
      const issued = cur.issuedAt.get(hash) ?? 0;
      const key = `${projectId}:${hash}`;
      if (inflightRef.current.has(key) || (cur.tokens.has(hash) && now - issued < LEASE_REFRESH_BEFORE_TTL_MS)) continue;
      inflightRef.current.add(key);
      void studioMediaLease({ project_id: projectId, hash }).then((res) => {
        if (!alive) return;
        const at = Date.now();
        setLeaseState((prev) => {
          const baseTokens = prev.projectId === projectId ? new Map(prev.tokens) : new Map<string, string>();
          const baseIssued = prev.projectId === projectId ? new Map(prev.issuedAt) : new Map<string, number>();
          baseTokens.delete(hash); baseIssued.delete(hash);
          baseTokens.set(hash, res.token); baseIssued.set(hash, at);
          while (baseTokens.size > MAX_ACTIVE_MEDIA_LEASES) {
            const oldest = baseTokens.keys().next().value;
            if (oldest === undefined) break;
            baseTokens.delete(oldest); baseIssued.delete(oldest);
          }
          return { projectId, tokens: baseTokens, issuedAt: baseIssued };
        });
      }).catch(() => {}).finally(() => { inflightRef.current.delete(key); });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (playing && targetHashes.length > 0) {
      let earliest = Infinity;
      for (const h of targetHashes) earliest = Math.min(earliest, cur.issuedAt.get(h) ?? now);
      const waitMs = Math.max(1_000, LEASE_REFRESH_BEFORE_TTL_MS - Math.max(0, now - earliest));
      timer = setTimeout(() => { if (alive) setRefreshNonce((n) => n + 1); }, waitMs);
    }
    return () => { alive = false; clearTimeout(timer); };
  }, [projectId, targetHashesKey, playing, refreshNonce]);

  const refreshLeases = useCallback(() => {
    inflightRef.current.clear();
    setLeaseState({ projectId, tokens: EMPTY_MAP, issuedAt: new Map() });
    setRefreshNonce((n) => n + 1);
  }, [projectId]);

  return {
    leases: leaseState.projectId === projectId ? leaseState.tokens : EMPTY_MAP,
    proxyReady: proxyState.projectId === projectId ? proxyState.ready : EMPTY_SET,
    peaksRev,
    refreshLeases,
  };
}
