import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { createUntitledChat } from '../../../entities/workspace-tab/model/chat-tabs.js';
import { canEmbedEditorChat } from '../../../entities/workspace-tab/model/editor-chat.js';
import { isEditorSurface, newCanvasTab, openCanvasTab as addCanvasTab } from '../../../entities/workspace-tab/model/canvas-tabs.js';
import type { CanvasWorkspaceTab } from '../../../entities/workspace-tab/model/types.js';
import type { WorkspaceTabsState } from '../../../entities/workspace-tab/model/state.js';
import type { WorkspaceSplit, WorkspaceRailVisibility } from '../../workspace/public.js';
import { studioProjectCreate, studioProjectList } from '../../../platform/tauri/studio/projects.js';
import type { CanvasTabCommands } from '../model/contracts.js';
import { useStudioWorkspace } from './workspace-context.js';
import { useCanvasPopoutHost } from './useCanvasPopoutHost.js';
import { useAgentOpenedCanvas } from './useAgentOpenedCanvas.js';
import { reportCloseFailure } from './close-diagnostics.js';

interface Options {
  activeThreadId: string | null;
  allowReveal?: boolean;
  setRouteDirect: (route: string) => void;
  setWorkspaceRailVisibility: Dispatch<SetStateAction<WorkspaceRailVisibility>>;
  setWorkspaceSplit: Dispatch<SetStateAction<WorkspaceSplit | null>>;
  setWorkspaceTabs: Dispatch<SetStateAction<WorkspaceTabsState>>;
  workspaceTabsRef: { current: WorkspaceTabsState };
  pinCanvas: (tabId: string) => void;
  releaseCanvasPin: () => void;
  onError: (message: string) => void;
}

/** Canvas commands publish only while their captured workspace owner is current. */
export function useCanvasTabCommands(options: Options): CanvasTabCommands {
  const owner = useStudioWorkspace();
  const latest = useRef(options);
  latest.current = options;
  const epoch = useRef(0);
  const retired = useRef(false);
  const scope = useRef(owner.lifetimeKey);
  scope.current = owner.lifetimeKey;
  const pending = useRef(new Map<symbol, {
    key: string | symbol; guard?: () => boolean; task: Promise<string | null>;
  }>());
  const draftClose = useRef<{
    epoch: number; lifetime: string; threadId: string | null; tabId: string;
    task: ReturnType<CanvasTabCommands['closeCanvasDraft']>;
  } | null>(null);
  useEffect(() => owner.registerRetirement(() => {
    epoch.current += 1;
    latest.current.releaseCanvasPin();
  }), [owner]);
  useEffect(() => {
    retired.current = false;
    return () => { retired.current = true; epoch.current += 1; };
  }, [options.activeThreadId, options.allowReveal, owner.lifetimeKey]);
  const { popOutCanvasTab, returnCanvasTab } = useCanvasPopoutHost({
    setWorkspaceTabs: options.setWorkspaceTabs,
    workspaceTabsRef: options.workspaceTabsRef,
    setRouteDirect: options.setRouteDirect,
    onError: options.onError,
  });
  const run = useCallback((key: string | symbol, work: () => Promise<string | null>, guard?: () => boolean): Promise<string | null> => {
    if (retired.current || (guard && !guard())) return Promise.resolve(null);
    const commands = pending.current;
    const existing = [...commands.values()].find(entry => entry.key === key && entry.guard === guard);
    if (existing) return existing.task;
    if (commands.size >= 12) {
      latest.current.onError('Canvas is busy. Try again when the current changes finish.');
      return Promise.resolve(null);
    }
    const task = work();
    const slot = Symbol('canvas-command');
    commands.set(slot, { key, guard, task });
    const release = () => { if (commands.get(slot)?.task === task) commands.delete(slot); };
    void task.then(release, release);
    return task;
  }, []);

  const place = useCallback((tab: CanvasWorkspaceTab): string => {
    const current = latest.current;
    const existing = current.workspaceTabsRef.current.tabs.find(
      (candidate) => candidate.kind === 'canvas'
        && candidate.threadId === tab.threadId && candidate.projectId === tab.projectId,
    );
    const placedTab = existing?.kind === 'canvas'
      ? existing.slug === tab.slug && existing.draft === tab.draft
        ? existing
        : { ...existing, slug: tab.slug, draft: tab.draft }
      : tab;
    const tabId = placedTab.id;
    const editor = isEditorSurface(placedTab);
    const isPrimary = (item: WorkspaceTabsState['tabs'][number]) => editor
      ? canEmbedEditorChat(item, placedTab.threadId)
      : item.kind !== 'canvas' && item.kind !== 'browser' && item.kind !== 'artifact';
    const needsPrimary = (state: WorkspaceTabsState) =>
      (!editor && !state.activeId) || !state.tabs.some(isPrimary);
    const seed = needsPrimary(current.workspaceTabsRef.current)
      ? createUntitledChat(current.activeThreadId) : null;
    const update = (state: WorkspaceTabsState): WorkspaceTabsState => {
      const seeded = seed && needsPrimary(state)
        ? { tabs: [...state.tabs, seed], activeId: seed.id } : state;
      const primaryTab = seeded.tabs.find((item) => item.id === seeded.activeId && isPrimary(item))
        ?? seeded.tabs.find(isPrimary);
      const activeId = primaryTab?.id ?? seeded.activeId;
      const currentTabs = existing && existing !== placedTab ? seeded.tabs.map(item => item.id === existing.id ? placedTab : item) : seeded.tabs;
      const opened = addCanvasTab({ ...seeded, tabs: currentTabs }, placedTab);
      // Keep the other pane's current tab while the Canvas group is selected.
      return opened.activeId === activeId ? opened : { ...opened, activeId };
    };
    // Publish the same projection to the existing command snapshot before React batches another Open.
    current.workspaceTabsRef.current = update(current.workspaceTabsRef.current);
    current.setWorkspaceTabs(update);
    current.setWorkspaceSplit({ tabId, side: 'right', group: 'canvas' });
    current.setWorkspaceRailVisibility({ sidebarOpen: false, filesPanelOpen: false });
    current.setRouteDirect('live');
    current.pinCanvas(tabId);
    return tabId;
  }, []);

  useEffect(() => {
    const current = latest.current;
    const state = current.workspaceTabsRef.current;
    const selected = state.tabs.find((tab) => tab.id === state.activeId);
    if (current.allowReveal !== false && selected?.kind === 'canvas' && selected.threadId === current.activeThreadId)
      place(selected);
  }, [options.activeThreadId, owner, place]);

  /** A new unsaved project, shown as the design canvas or, with `surface`, as the video editor. */
  const createProjectTab = useCallback((
    surface?: CanvasWorkspaceTab['surface'],
  ): Promise<string | null> => {
    const title = surface === 'editor' ? 'Untitled video' : 'Untitled canvas';
    const noun = surface === 'editor' ? 'video' : 'canvas';
    const threadId = latest.current.activeThreadId;
    if (!threadId) { latest.current.onError(`Open a project before creating a ${noun}.`); return Promise.resolve(null); }
    const refusal = owner.refusal(null);
    if (refusal) { latest.current.onError(refusal); return Promise.resolve(null); }
    const captured = epoch.current;
    const lifetime = scope.current;
    const isCurrent = () => captured === epoch.current && scope.current === lifetime
      && latest.current.activeThreadId === threadId && latest.current.allowReveal !== false;
    return run(Symbol(`create-${noun}`), async () => {
      try {
        const created = await studioProjectCreate({
          thread_id: threadId, title, draft: true,
          ...(surface === 'editor' && { editor: true }),
        });
        if (!isCurrent()) return null;
        if (!created.draft) throw new Error('Project creation returned a saved document');
        const refused = owner.refusal(created.projectId);
        if (refused) { latest.current.onError(refused); return null; }
        return place(newCanvasTab({ ...created, threadId, title, ...(surface ? { surface } : {}) }));
      } catch {
        if (isCurrent()) latest.current.onError(`${noun[0]!.toUpperCase()}${noun.slice(1)} could not be created. Try again.`);
        return null;
      }
    }, isCurrent);
  }, [owner, place, run]);
  const createCanvasTab = useCallback(() => createProjectTab(), [createProjectTab]);
  const createEditorTab = useCallback(() => createProjectTab('editor'), [createProjectTab]);

  const openCanvasTab = useCallback((
    slug: string,
    expectedProjectId?: string,
    isCurrent?: () => boolean,
    draft = false,
    surface?: 'editor',
    targetThreadId?: string,
  ): Promise<string | null> => {
    if (isCurrent && !isCurrent()) return Promise.resolve(null);
    const threadId = targetThreadId ?? latest.current.activeThreadId;
    const noun = surface === 'editor' ? 'video' : 'canvas';
    if (!threadId) { latest.current.onError(`Open a project before opening a ${noun}.`); return Promise.resolve(null); }
    const captured = epoch.current;
    const lifetime = scope.current;
    const canPlace = () =>
      captured === epoch.current &&
      scope.current === lifetime &&
      (targetThreadId !== undefined || latest.current.activeThreadId === threadId) &&
      (!isCurrent || isCurrent());
    return run(JSON.stringify([lifetime, captured, threadId, slug, expectedProjectId, draft, surface]), async () => {
      try {
        const { projects } = await studioProjectList({ thread_id: threadId, ...(draft && { draft }) });
        if (!canPlace()) return null;
        const itemSurface = (item: { surface?: string }) => item.surface;
        const findProject = (list: typeof projects, bySlug: boolean) => {
          const eligible = list.filter((item) => !item.missing
            && (!bySlug || item.slug === slug)
            && (expectedProjectId === undefined || item.projectId === expectedProjectId));
          if (!surface) return eligible[0];
          return eligible.find((item) => itemSurface(item) === surface)
            ?? eligible.find((item) => itemSurface(item) === undefined);
        };
        let project = findProject(projects, true);
        if (!project && surface === 'editor' && expectedProjectId) project = findProject(projects, false);
        let inDraft = draft;
        if (!project && draft && expectedProjectId) {
          const saved = await studioProjectList({ thread_id: threadId });
          if (!canPlace()) return null;
          project = findProject(saved.projects, false);
          inDraft = false;
        }
        if (!project?.projectId || project.missing) {
          latest.current.onError(`This ${noun} could not be found.`);
          return null;
        }
        const refused = owner.refusal(project.projectId);
        if (refused) { latest.current.onError(refused); return null; }
        const resolvedSurface = surface === 'editor' || itemSurface(project) === 'editor' ? 'editor' as const : undefined;
        const tabId = place(newCanvasTab({ projectId: project.projectId, slug: project.slug, threadId, title: project.title, draft: inDraft, ...(resolvedSurface && { surface: resolvedSurface }) }));
        owner.requestReopen(tabId);
        return tabId;
      } catch {
        if (canPlace()) latest.current.onError(`${surface === 'editor' ? 'Video' : 'Canvas'} could not be opened. Try again.`);
        return null;
      }
    }, isCurrent);
  }, [owner, place, run]);

  useAgentOpenedCanvas({
    activeThreadId: options.activeThreadId,
    allowReveal: options.allowReveal,
    workspaceTabsRef: options.workspaceTabsRef,
    openCanvasTab,
  });

  return {
    createCanvasTab,
    createEditorTab,
    openCanvasTab,
    popOutCanvasTab,
    returnCanvasTab,
    renameCanvasTab: owner.renameTab,
    closeCanvasTab: owner.closeTab,
    captureCanvasTabClose: (tabId) => {
      const tab = latest.current.workspaceTabsRef.current.tabs.find(item => item.id === tabId);
      if (tab?.kind !== 'canvas') return () => false;
      const reopened = owner.reopenCount(tab.projectId);
      return () => owner.reopenCount(tab.projectId) === reopened;
    },
    saveCanvasDraft: (tabId) => owner.publishNamed(tabId),
    closeCanvasDraft: (tabId) => {
      const captured = epoch.current;
      const lifetime = scope.current;
      const threadId = latest.current.activeThreadId;
      if (retired.current) return Promise.resolve('cancelled');
      const running = draftClose.current;
      if (running?.epoch === captured && running.lifetime === lifetime && running.threadId === threadId)
        return running.tabId === tabId ? running.task : Promise.resolve('cancelled');
      const task = (async (): ReturnType<CanvasTabCommands['closeCanvasDraft']> => {
        const choice = await owner.askDraftClose(tabId);
        if (choice === 'cancel' || retired.current || captured !== epoch.current || scope.current !== lifetime
          || latest.current.activeThreadId !== threadId) return 'cancelled';
        if (choice === 'save') {
          const saved = await owner.publishNamed(tabId, { reopen: false });
          if (saved === 'saved') return 'closed';
          if (retired.current || captured !== epoch.current || scope.current !== lifetime
            || latest.current.activeThreadId !== threadId) return 'cancelled';
          if (saved === 'needs-name') {
            // The tab stays open, brought into view so its title can ask for the name.
            const tab = latest.current.workspaceTabsRef.current.tabs.find(item => item.id === tabId);
            if (tab?.kind === 'canvas') place(tab);
            return 'cancelled';
          }
          if (saved === 'failed') reportCloseFailure('draft-save');
          return 'failed';
        }
        const closed = choice === 'keep' ? await owner.keepDraft(tabId)
          : await owner.discardDraft(tabId);
        if (closed) return 'closed';
        if (retired.current || captured !== epoch.current || scope.current !== lifetime
          || latest.current.activeThreadId !== threadId) return 'cancelled';
        if (!closed) reportCloseFailure(`draft-${choice}`);
        return 'failed';
      })();
      draftClose.current = { epoch: captured, lifetime, threadId, tabId, task };
      const release = () => { if (draftClose.current?.task === task) draftClose.current = null; };
      void task.then(release, release);
      return task;
    },
    settleCanvasThreads: owner.settleForThreads,
  };
}
