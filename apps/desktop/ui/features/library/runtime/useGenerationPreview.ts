import { useEffect, useRef, useState } from 'react';
import { generationPreview } from '../api/generation-preview.js';
import { generationMedia } from '../model/generation-media.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';

export function useGenerationPreview(item: LibraryItem, location: LibraryLocation | undefined) {
  const ref = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const media = generationMedia(item.relativePath);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    if (typeof IntersectionObserver === 'undefined') { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '200px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const repositoryId = location?.repositoryId;
  const threadId = item.ownerThreadId ?? location?.threadId ?? null;
  useEffect(() => {
    setUrl(null);
    setError(false);
    if (!visible || !item.path || !item.objectId || !repositoryId || media.kind === 'file') return;
    const abort = new AbortController();
    let localUrl: string | undefined;
    void generationPreview(item.path, { repository_id: repositoryId, thread_id: threadId, generation_id: item.objectId }, media.mime, abort.signal)
      .then(blob => {
        if (abort.signal.aborted) return;
        localUrl = URL.createObjectURL(blob);
        setUrl(localUrl);
      }).catch(() => { if (!abort.signal.aborted) setError(true); });
    return () => { abort.abort(); if (localUrl) URL.revokeObjectURL(localUrl); };
  }, [visible, item.path, item.objectId, item.updatedAt, repositoryId, threadId, media.kind, media.mime]);
  return { ref, url, error, kind: media.kind };
}
