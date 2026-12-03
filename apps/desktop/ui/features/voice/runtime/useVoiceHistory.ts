import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { createLogger } from '../../../platform/logging/index.js';
import { EVENTS } from '../../../platform/tauri/event-contract.js';
import { on } from '../../../platform/tauri/events.js';
import {
  listVoiceHistory,
  type VoiceHistoryCursor,
  type VoiceHistoryPageResult,
} from '../../../platform/tauri/voice-history.js';
import { filtersToQuery, type VoiceHistoryFilters } from '../model/voice-history.js';

const log = createLogger('voice-history');
const EMPTY_CURSORS: VoiceHistoryCursor[] = [];

interface HistoryRequest {
  filters: VoiceHistoryFilters;
  cursor?: VoiceHistoryCursor;
}

interface HistoryState {
  loaded?: { request: HistoryRequest; page: VoiceHistoryPageResult };
  failed?: HistoryRequest;
  apps: string[];
}

function useHistoryRefresh() {
  const [revision, setRevision] = useState(0);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    generation.current += 1;
    setRevision(generation.current);
  }, []);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const scheduleRefresh = (): void => {
      if (disposed || pending !== undefined) return;
      pending = setTimeout(() => {
        pending = undefined;
        refresh();
      }, 120);
    };

    // Read after subscription when possible. A slow subscription must not block the page.
    const initialRead = setTimeout(refresh, 120);
    void on(EVENTS.voiceHistoryChanged, scheduleRefresh).then((stop) => {
      if (disposed) stop();
      else {
        unlisten = stop;
        clearTimeout(initialRead);
        refresh();
      }
    }).catch(() => {
      if (!disposed) log.warn('Voice history change listener could not be registered');
    });
    window.addEventListener('focus', scheduleRefresh);
    return () => {
      disposed = true;
      unlisten?.();
      clearTimeout(initialRead);
      clearTimeout(pending);
      window.removeEventListener('focus', scheduleRefresh);
    };
  }, [refresh]);

  return { revision, generation, refresh };
}

/** Each request is tied to its filters and page so a late response cannot replace another view. */
export function useVoiceHistory(userId: string, filters: VoiceHistoryFilters) {
  const [position, setPosition] = useState<{ filters: VoiceHistoryFilters; cursors: VoiceHistoryCursor[] }>();
  const [state, setState] = useState<HistoryState>({ apps: [] });
  const { revision, generation, refresh } = useHistoryRefresh();
  const cursors = position?.filters === filters ? position.cursors : EMPTY_CURSORS;
  const cursor = cursors.at(-1);
  const request = useMemo(() => ({ filters, cursor }), [filters, cursor]);
  const currentPage = state.loaded?.request === request ? state.loaded.page : undefined;
  const next = currentPage?.nextCursor;
  const failed = state.failed === request;
  const waiting = !currentPage && !failed;
  // Keep the loaded rows and control positions until the replacement query settles.
  const page = currentPage ?? (waiting ? state.loaded?.page : undefined);

  useEffect(() => {
    if (revision === 0) return;
    let disposed = false;
    const current = (): boolean => !disposed && generation.current === revision;
    const query = { ...filtersToQuery(request.filters), cursor: request.cursor };
    void listVoiceHistory(userId, query).then((result) => {
      if (current()) setState((previous) => ({
        loaded: { request, page: result },
        apps: result.apps ?? previous.apps,
      }));
    }).catch(() => {
      if (current()) setState((previous) => ({ ...previous, failed: request }));
    });
    return () => { disposed = true; };
  }, [generation, request, revision, userId]);

  const retry = useCallback((): void => {
    setState((previous) => ({ ...previous, failed: undefined }));
    refresh();
  }, [refresh]);

  function removeFromPage(id: string): void {
    refresh();
    setState((previous) => {
      if (!previous.loaded) return previous;
      const { request: loadedRequest, page: loadedPage } = previous.loaded;
      return {
        ...previous,
        loaded: { request: loadedRequest, page: { ...loadedPage, entries: loadedPage.entries.filter((entry) => entry.id !== id) } },
      };
    });
  }

  return {
    page,
    apps: state.apps,
    enabled: state.loaded?.page.enabled,
    failed,
    loading: waiting && !page,
    updating: waiting && !!page,
    goOlder: next ? () => setPosition({ filters, cursors: [...cursors, next] }) : undefined,
    goNewer: cursors.length > 0 ? () => setPosition({ filters, cursors: cursors.slice(0, -1) }) : undefined,
    retry,
    removeFromPage,
  };
}
