import { useCallback, useEffect, useRef, useState } from 'react';
import type { ArtifactWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import { formatHostDisplayPath } from '../../../entities/ssh-host/public.js';
import {
  artifactProjectCopyPath,
  artifactProjectReveal,
  artifactProjectOpen,
  artifactProjectReadFile,
  type ArtifactOpenSnapshot,
} from '../../../platform/tauri/artifacts.js';
import type { ArtifactEventBase } from '../../../platform/tauri/event-contract.js';
import { on } from '../../../platform/tauri/events.js';

const NOTICE_MS = 2200;

type ArtifactEvent = 'artifact://updated';

/** Subscribes to an artifact event, calling `handler` only for this tab's artifact. */
function useArtifactEvent(
  tab: ArtifactWorkspaceTab,
  name: ArtifactEvent,
  handler: () => void,
): void {
  const latest = useRef({ tab, handler });
  latest.current = { tab, handler };
  useEffect(() => {
    let mounted = true;
    let stop: (() => void) | undefined;
    void on(name, (payload: ArtifactEventBase) => {
      const current = latest.current.tab;
      // `artifactId` is the identity; `draft` keeps a draft and a saved artifact with one folder name apart.
      if (
        payload.threadId === current.threadId
        && payload.artifactId === current.artifactId
        && payload.draft === (current.draft === true)
      ) {
        latest.current.handler();
      }
    }).then((unlisten) => {
      if (mounted) stop = unlisten;
      else unlisten();
    });
    return () => {
      mounted = false;
      stop?.();
    };
  }, [name]);
}

export function useArtifactSession(tab: ArtifactWorkspaceTab) {
  const [snapshot, setSnapshot] = useState<ArtifactOpenSnapshot | null>(null);
  const [failed, setFailed] = useState(false);
  const [notice, setNotice] = useState<{ message: string; kind: 'info' | 'error' } | null>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const loadSeq = useRef(0);

  const showNotice = useCallback((message: string, autoClear = false) => {
    window.clearTimeout(noticeTimer.current);
    setNotice({ message, kind: autoClear ? 'info' : 'error' });
    if (autoClear) noticeTimer.current = window.setTimeout(() => setNotice(null), NOTICE_MS);
  }, []);
  const clearNotice = useCallback(() => {
    window.clearTimeout(noticeTimer.current);
    setNotice(null);
  }, []);
  const clearNoticeIf = useCallback((message: string) => {
    setNotice((current) => current?.message === message ? null : current);
  }, []);
  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  const load = useCallback(async () => {
    // Only the newest request may apply: a slow answer for an earlier version or tab state must not win.
    const seq = ++loadSeq.current;
    try {
      const result = await artifactProjectOpen({
        thread_id: tab.threadId,
        slug: tab.slug,
        artifact_id: tab.artifactId,
        draft: tab.draft,
        version_id: tab.versionId,
      });
      if (seq !== loadSeq.current) return;
      setSnapshot(result);
      setFailed(false);
      // Refresh may continue with a native page operation; fence that continuation too.
      return { isCurrent: () => seq === loadSeq.current };
    } catch {
      if (seq === loadSeq.current) setFailed(true);
    }
  }, [tab.artifactId, tab.draft, tab.slug, tab.threadId, tab.versionId]);

  useEffect(() => {
    void load();
    return () => { loadSeq.current += 1; };
  }, [load]);

  useArtifactEvent(tab, 'artifact://updated', () => void load());
  const readFile = useCallback(
    (path: string) =>
      artifactProjectReadFile({
        thread_id: tab.threadId,
        slug: tab.slug,
        path,
        draft: tab.draft,
        version_id: snapshot?.servedVersionId ?? null,
      }).then((file) => file.content),
    [snapshot?.servedVersionId, tab.draft, tab.slug, tab.threadId],
  );

  const copyPath = useCallback(async () => {
    try {
      const path = await artifactProjectCopyPath({ thread_id: tab.threadId, slug: tab.slug, draft: tab.draft });
      await navigator.clipboard.writeText(formatHostDisplayPath(path));
      showNotice('Artifact path copied.', true);
    } catch {
      showNotice('Could not copy the artifact path.');
    }
  }, [showNotice, tab.draft, tab.slug, tab.threadId]);

  const reveal = useCallback(async () => {
    try {
      await artifactProjectReveal({ thread_id: tab.threadId, slug: tab.slug, draft: tab.draft });
    } catch {
      showNotice('Could not show the artifact in Finder.');
    }
  }, [showNotice, tab.draft, tab.slug, tab.threadId]);

  // A failed refresh keeps showing the last good content; only a first load can fail outright.
  const status: 'loading' | 'ready' | 'failed' = snapshot ? 'ready' : failed ? 'failed' : 'loading';
  return {
    status,
    snapshot,
    refreshFailed: failed && snapshot !== null,
    reload: load,
    readFile,
    copyPath,
    reveal,
    notice,
    clearNotice,
    clearNoticeIf,
    notify: showNotice,
  };
}
