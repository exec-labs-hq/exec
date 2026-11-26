import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Timeline } from 'exec-video/model';
import { BoundedMotionHtmlCache, fetchMotionBlobHtml } from '../../../../platform/tauri/studio/media.js';

// Leave admission slots available for simultaneous thumbnails and other project reads.
const MOTION_READ_CONCURRENCY = 4;
type MotionRequest = { readonly projectId: string; readonly hashes: readonly string[]; readonly attempt: number };

export function useMotionPreviewSources(projectId: string, clips: Timeline['clips']) {
  const cacheRef = useRef<BoundedMotionHtmlCache | null>(null);
  const cache = cacheRef.current ?? (cacheRef.current = new BoundedMotionHtmlCache());
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ request: MotionRequest; failed: boolean } | null>(null);
  const request: MotionRequest = useMemo(() => ({
    projectId, attempt,
    hashes: [...new Set(clips.flatMap((clip) =>
      clip.type === 'motion' && clip.source.ext === 'html' && clip.source.hash ? [clip.source.hash] : [],
    ))],
  }), [projectId, clips, attempt]);
  const retry = useCallback(() => setAttempt((value) => value + 1), []);

  useEffect(() => () => cache.clear(), [cache, projectId]);

  useEffect(() => {
    const needed = request.hashes.filter((hash) => !cache.has(`${request.projectId}:${hash}`));
    if (needed.length === 0) return;
    const controller = new AbortController();
    const { signal } = controller;
    const epoch = cache.epoch;
    let index = 0;
    let failed = false;
    async function readNext() {
      while (!signal.aborted && index < needed.length) {
        const hash = needed[index++]!;
        try {
          const html = await fetchMotionBlobHtml({ projectId: request.projectId, hash, signal });
          if (!signal.aborted) cache.set(`${request.projectId}:${hash}`, html, epoch);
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
    for (const hash of request.hashes) {
      const html = cache.get(`${request.projectId}:${hash}`);
      if (html !== undefined) entries[hash] = html;
    }
    return entries;
  }, [cache, request, settled]);
  const currentSettled = settled?.request === request;
  return {
    fragments,
    pending: !currentSettled && Object.keys(fragments).length < request.hashes.length,
    failed: currentSettled && settled.failed,
    retry,
  };
}
