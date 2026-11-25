import { useCallback, useEffect, useState } from 'react';
import {
  artifactProjectDiscardDraft,
  artifactProjectList,
  type ArtifactListEntry,
} from '../../../platform/tauri/artifacts.js';
import { subscribeArtifactChanges } from './artifact-changes.js';

export type ArtifactPickerScope = 'saved' | 'drafts';

interface Options {
  threadId: string;
  onSelect: (slug: string, artifactId?: string, draft?: boolean) => Promise<string | null>;
  onDismiss: () => void;
}

export function useArtifactOpenPicker({ threadId, onSelect, onDismiss }: Options) {
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [scope, setScope] = useState<ArtifactPickerScope>('saved');
  const [query, setQuery] = useState('');
  const [lists, setLists] = useState<Record<ArtifactPickerScope, readonly ArtifactListEntry[]>>({
    saved: [],
    drafts: [],
  });
  const [openingSlug, setOpeningSlug] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [deleteFailed, setDeleteFailed] = useState(false);
  useEffect(() => subscribeArtifactChanges(threadId, () => setAttempt(value => value + 1)), [threadId]);

  useEffect(() => {
    let cancelled = false;
    setState('loading');
    void Promise.all([
      artifactProjectList({ thread_id: threadId }),
      artifactProjectList({ thread_id: threadId, draft: true }),
    ])
      .then(([saved, drafts]) => {
        if (cancelled) return;
        setLists({
          saved: saved.artifacts,
          // A new editor needs an identity before its first write; that allocation is not a retained draft.
          drafts: drafts.artifacts.filter((item) => item.missing || item.currentVersion > 0),
        });
        setState('ready');
      })
      .catch(() => {
        if (!cancelled) setState('failed');
      });
    return () => {
      cancelled = true;
    };
  }, [threadId, attempt]);

  const open = useCallback(
    async (item: ArtifactListEntry) => {
      if (openingSlug || item.missing || !item.artifactId) return;
      setOpeningSlug(item.slug);
      try {
        const opened = await onSelect(item.slug, item.artifactId, scope === 'drafts');
        if (opened) onDismiss();
      } finally {
        setOpeningSlug(null);
      }
    },
    [onDismiss, onSelect, openingSlug, scope],
  );

  const removeDraft = useCallback(
    async (item: ArtifactListEntry) => {
      setDeleteFailed(false);
      try {
        await artifactProjectDiscardDraft({ thread_id: threadId, slug: item.slug });
        setLists((current) => ({
          ...current,
          drafts: current.drafts.filter((entry) => entry.slug !== item.slug),
        }));
      } catch {
        // The draft is still on disk, so it stays listed and the person is told.
        setDeleteFailed(true);
      }
    },
    [threadId],
  );

  const normalized = query.trim().toLowerCase();
  const activeList = lists[scope];
  const rows = activeList.filter(
    (entry) =>
      entry.title.toLowerCase().includes(normalized)
      || entry.slug.toLowerCase().includes(normalized),
  );

  return {
    state,
    scope,
    chooseScope: setScope,
    query,
    search: (value: string) => setQuery(value.slice(0, 256)),
    rows,
    totalInScope: activeList.length,
    savedCount: lists.saved.length,
    draftsCount: lists.drafts.length,
    openingSlug,
    open,
    removeDraft,
    deleteFailed,
    retry: () => setAttempt((n) => n + 1),
  };
}
