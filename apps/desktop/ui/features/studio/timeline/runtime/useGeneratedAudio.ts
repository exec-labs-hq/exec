import { useEffect, useRef, useState } from 'react';
import { on } from '../../../../platform/tauri/events.js';
import {
  studioGeneratedAudioList,
  type GeneratedAudioEntry,
} from '../../../../platform/tauri/studio/generated-audio.js';

/** Query only while Generated is open. A refresh replaces pages and retires earlier requests. */
export function useGeneratedAudio(projectId: string, clientId: string) {
  const [items, setItems] = useState<readonly GeneratedAudioEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const request = useRef<((cursor?: string) => void) | null>(null);

  useEffect(() => {
    let version = 0;
    let active = true;
    let stop: (() => void) | undefined;
    const load = (next?: string) => {
      const current = ++version;
      setLoading(true);
      setFailed(false);
      void studioGeneratedAudioList({ project_id: projectId, client_id: clientId }, next).then((page) => {
        if (!active || current !== version) return;
        setItems((previous) => next ? [...previous, ...page.items] : page.items);
        setCursor(page.nextCursor);
        setLoading(false);
      }, () => {
        if (!active || current !== version) return;
        setFailed(true);
        setLoading(false);
      });
    };
    request.current = load;
    load();
    void on('studio://generation', (message) => {
      if (active && message.state === 'done') load();
    }).then((unlisten) => { if (active) stop = unlisten; else unlisten(); }, () => {});
    return () => {
      active = false;
      request.current = null;
      stop?.();
    };
  }, [clientId, projectId]);

  return {
    items, cursor, loading, failed,
    refresh: () => request.current?.(),
    loadMore: () => { if (cursor && !loading) request.current?.(cursor); },
  };
}
