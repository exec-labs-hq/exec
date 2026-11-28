import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Timeline } from 'exec-video/model';
import { BoundedMotionHtmlCache, fetchMotionBlobHtml } from '../../../../platform/tauri/studio/media.js';

// Leave admission slots available for simultaneous thumbnails and other project reads.
const MOTION_READ_CONCURRENCY = 4;
type MotionBlobExt = 'html' | 'motion3d';
type MotionSource = { readonly hash: string; readonly ext: MotionBlobExt };
type MotionRequest = { readonly projectId: string; readonly sources: readonly MotionSource[]; readonly attempt: number };

function isMotionBlobExt(ext: string): ext is MotionBlobExt {
  return ext === 'html' || ext === 'motion3d';
}

export function useMotionPreviewSources(projectId: string, clips: Timeline['clips']) {
  const cacheRef = useRef<BoundedMotionHtmlCache | null>(null);
  const cache = cacheRef.current ?? (cacheRef.current = new BoundedMotionHtmlCache());
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ request: MotionRequest; failed: boolean } | null>(null);
  const request: MotionRequest = useMemo(() => {
    const byHash = new Map<string, MotionSource>();
    for (const clip of clips) {
      if (clip.type === 'motion' && clip.source.hash && isMotionBlobExt(clip.source.ext) && !byHash.has(clip.source.hash)) {
        byHash.set(clip.source.hash, { hash: clip.source.hash, ext: clip.source.ext });
      }
    }
    return { projectId, attempt, sources: [...byHash.values()] };
  }, [projectId, clips, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => () => cache.clear(), [cache, projectId]);

  useEffect(() => {
    const needed = request.sources.filter(({ hash, ext }) => !cache.has(`${request.projectId}:${ext}:${hash}`));
    if (needed.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    const epoch = cache.epoch;
    let index = 0;
    let failed = false;
    async function readNext() {
      while (!signal.aborted && index < needed.length) {
        const { hash, ext } = needed[index++]!;
        try {
          const content = await fetchMotionBlobHtml({ projectId: request.projectId, hash, ext, signal });
          if (!signal.aborted) cache.set(`${request.projectId}:${ext}:${hash}`, content, epoch);
        } catch {
          if (!signal.aborted) failed = true;
        }
      }
    }
    const readers = Array.from({ length: Math.min(needed.length, MOTION_READ_CONCURRENCY) }, readNext);
    void Promise.all(readers).then(() => {
      if (!signal.aborted) setSettled({ request, failed });
    });
    return () => controller.abort();
  }, [cache, request]);

  const fragments = useMemo(() => {
    const entries: Record<string, string> = {};
    for (const { hash, ext } of request.sources) {
      const content = cache.get(`${request.projectId}:${ext}:${hash}`);
      if (content !== undefined) entries[hash] = content;
    }
    return entries;
  }, [cache, request, settled]);
  const currentSettled = settled?.request === request;
  return {
    fragments,
    pending: !currentSettled && Object.keys(fragments).length < request.sources.length,
    failed: currentSettled && settled.failed,
    retry,
  };
}
