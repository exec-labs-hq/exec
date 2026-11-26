import { useCallback, useEffect, useRef, useState } from 'react';
import { isEditorSurface } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import { studioProjectDiscardDraft, studioProjectList } from '../../../platform/tauri/studio/projects.js';
import type { StudioProjectListEntry } from '../../../platform/tauri/studio/contracts.js';
import type { CanvasOpenPickerProps, CanvasPickerScope } from '../model/open-picker.js';
import { useSavedCanvasRefresh } from './useSavedCanvasRefresh.js';

/** Lists projects without admitting a replica or changing the original tab. */
export function useCanvasOpenPicker(props: CanvasOpenPickerProps) {
  const latest = useRef(props);
  latest.current = props;
  const generation = useRef(0);
  const mounted = useRef(true);
  const originalTab = useRef(props.tab);
  const opening = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  useSavedCanvasRefresh(props.tab.threadId, true, () => { if (!opening.current) refresh(); });
  const [query, setQuery] = useState('');
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [lists, setLists] = useState<Record<CanvasPickerScope, readonly StudioProjectListEntry[]>>({ drafts: [], saved: [] });
  const editor = isEditorSurface(props.tab);
  const userChoseScope = useRef(false);
  const [scope, setScope] = useState<CanvasPickerScope>(props.initialScope ?? 'saved');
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
    const matchesSurface = (project: StudioProjectListEntry) =>
      editor ? project.surface === 'editor' : project.surface !== 'editor';
    void Promise.all([
      studioProjectList({ thread_id: tab.threadId, ...readable }),
      // A failed draft listing must not hide saved projects.
      studioProjectList({ thread_id: tab.threadId, draft: true, ...readable }).catch(() => ({ projects: [] })),
    ]).then(([saved, drafts]) => {
      if (!current(captured, tab)) return;
      const nextSaved = saved.projects.filter(matchesSurface);
      const nextDrafts = drafts.projects.filter(project => matchesSurface(project) && (!editor || project.projectId !== tab.projectId));
      setLists({ saved: nextSaved, drafts: nextDrafts });
      if (!userChoseScope.current && latest.current.initialScope === 'drafts' && nextDrafts.length === 0 && nextSaved.length > 0) {
        setScope('saved');
      }
      setState('ready');
    }).catch(() => {
      if (current(captured, tab)) setState('failed');
    });
    return () => { generation.current += 1; };
  }, [props.tab.id, props.tab.threadId, props.tab.projectId, attempt, current, editor]);

  const open = async (project: StudioProjectListEntry): Promise<void> => {
    const captured = generation.current;
    const tab = latest.current.tab;
    if (opening.current || project.missing || !project.projectId || !current(captured, tab)) return;
    opening.current = true;
    setOpeningSlug(project.slug);
    setOpenError(false);
    try {
      const isDraft = scope === 'drafts';
      const result = editor
        ? await latest.current.openCanvas(project.slug, project.projectId, isCurrent, isDraft, 'editor')
        : await latest.current.openCanvas(project.slug, project.projectId, isCurrent, isDraft);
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
    if (scope !== 'drafts' || tab.readOnly || opening.current || !project.projectId || !current(captured, tab)) return;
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
  const choose = (value: CanvasPickerScope) => { userChoseScope.current = true; setScope(value); setConfirming(null); setDeleteError(false); };
  const retry = () => { if (!opening.current && latest.current.isCurrent()) refresh(); };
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
