import { useCallback, useEffect, useRef, useState } from 'react';
import { studioProjectDiscardDraft, studioProjectList } from '../../../platform/tauri/studio/projects.js';
import type { StudioProjectListEntry } from '../../../platform/tauri/studio/contracts.js';
import type { CanvasOpenPickerProps, CanvasPickerScope } from '../model/open-picker.js';

/** Lists saved canvases and the worktree's drafts without admitting a replica or changing the original tab. */
export function useCanvasOpenPicker(props: CanvasOpenPickerProps) {
  const latest = useRef(props);
  latest.current = props;
  const generation = useRef(0);
  const mounted = useRef(true);
  const originalTab = useRef(props.tab);
  const opening = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [lists, setLists] = useState<Record<CanvasPickerScope, readonly StudioProjectListEntry[]>>({ drafts: [], saved: [] });
  const [scope, setScope] = useState<CanvasPickerScope>('saved');
  const [openError, setOpenError] = useState(false);
  const [deleteError, setDeleteError] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [openingSlug, setOpeningSlug] = useState<string | null>(null);
  const isCurrent = useCallback(() => {
    const next = latest.current;
    const original = originalTab.current;
    return mounted.current && next.isCurrent() && next.tab.id === original.id
      && next.tab.threadId === original.threadId && next.tab.projectId === original.projectId;
  }, []);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const current = useCallback((captured: number, tab: CanvasOpenPickerProps['tab']) => {
    const next = latest.current;
    return captured === generation.current && isCurrent()
      && next.tab.id === tab.id && next.tab.threadId === tab.threadId
      && next.tab.projectId === tab.projectId;
  }, [isCurrent]);

  useEffect(() => {
    const captured = ++generation.current;
    const tab = latest.current.tab;
    if (!current(captured, tab)) return;
    setState('loading');
    setLists({ drafts: [], saved: [] });
    setOpenError(false);
    setDeleteError(false);
    setConfirming(null);
    const readable = tab.readOnly ? { allow_read_only: true } : {};
    void Promise.all([
      studioProjectList({ thread_id: tab.threadId, ...readable }),
      // A workspace without a drafts folder must not hide the saved canvases.
      studioProjectList({ thread_id: tab.threadId, draft: true, ...readable }).catch(() => ({ projects: [] })),
    ]).then(([saved, drafts]) => {
      if (!current(captured, tab)) return;
      setLists({ saved: saved.projects, drafts: drafts.projects });
      setState('ready');
    }).catch(() => {
      if (current(captured, tab)) setState('failed');
    });
    return () => { generation.current += 1; };
  }, [props.tab.id, props.tab.threadId, props.tab.projectId, attempt, current]);

  const open = async (project: StudioProjectListEntry): Promise<void> => {
    const captured = generation.current;
    const tab = latest.current.tab;
    if (opening.current || project.missing || !project.projectId || !current(captured, tab)) return;
    opening.current = true;
    setOpeningSlug(project.slug);
    setOpenError(false);
    try {
      const result = await latest.current.openCanvas(project.slug, project.projectId, isCurrent, scope === 'drafts');
      if (!current(captured, tab)) return;
      if (result !== null) latest.current.onDismiss();
      else setOpenError(true);
    } catch {
      if (current(captured, tab)) setOpenError(true);
    } finally {
      opening.current = false;
      if (current(captured, tab)) setOpeningSlug(null);
    }
  };
  const remove = async (project: StudioProjectListEntry): Promise<void> => {
    const captured = generation.current;
    const tab = latest.current.tab;
    if (tab.readOnly || opening.current || !project.projectId || !current(captured, tab)) return;
    setDeleteError(false);
    try {
      await studioProjectDiscardDraft({ thread_id: tab.threadId, project_id: project.projectId, slug: project.slug });
      if (!current(captured, tab)) return;
      setLists(value => ({ ...value, drafts: value.drafts.filter(item => item.slug !== project.slug) }));
      setConfirming(null);
    } catch {
      if (current(captured, tab)) setDeleteError(true);
    }
  };
  const choose = (value: CanvasPickerScope) => { setScope(value); setConfirming(null); setDeleteError(false); };
  const retry = () => {
    if (!opening.current && latest.current.isCurrent()) setAttempt(value => value + 1);
  };
  const search = (value: string) => setQuery(value.slice(0, 256));
  const normalized = query.trim().toLocaleLowerCase();
  const listed = lists[scope];
  const rows = listed.filter(project => project.title.toLocaleLowerCase().includes(normalized));
  return {
    state, rows, query, search, retry, open, openError, openingSlug, count: listed.length,
    scope, choose, drafts: lists.drafts.length, saved: lists.saved.length,
    remove, confirming, confirm: setConfirming, deleteError,
  };
}
