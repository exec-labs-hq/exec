import { useMemo, useRef } from 'react';
import type { TurnEditor, TurnResourcesPort } from '../../../../features/conversations/public.js';
import { planRouteKey } from '../../../../features/plans/navigation-public.js';
import { planBoardList } from '../../../../features/plans/public.js';
import { useSavedCanvasRefresh, type CanvasTabCommands } from '../../../../features/studio/public.js';
import { studioProjectList } from '../../../../platform/tauri/studio/projects.js';

export function useTurnResourcesPort(
  threadId: string | null,
  repositoryId: string | null,
  navigate: (route: string) => void,
  openCanvasTab: CanvasTabCommands['openCanvasTab'],
): TurnResourcesPort | null {
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const connection = useMemo(() => {
    if (!threadId) return null;
    // Opening a transcript can mount several old motion cards at once.
    const pendingLists = new Map<boolean, ReturnType<typeof studioProjectList>>();
    const listeners = new Set<() => void>();
    const listEditorProjects = (draft: boolean) => {
      const pending = pendingLists.get(draft);
      if (pending) return pending;
      const request = studioProjectList({ thread_id: threadId, ...(draft && { draft }) });
      pendingLists.set(draft, request);
      const clear = () => { if (pendingLists.get(draft) === request) pendingLists.delete(draft); };
      void request.then(clear, clear);
      return request;
    };
    const port: TurnResourcesPort = {
      resolvePlan: async (id) => {
        if (!repositoryId) return null;
        const { items } = await planBoardList(repositoryId);
        const plan = items.find((item) => item.id === id && item.threadId === threadId
          && item.invalidReason === null && item.lane !== 'drafting');
        return plan ? { id: plan.id, folder: plan.folder, title: plan.title } : null;
      },
      openPlan: (plan) => { if (repositoryId) navigateRef.current(planRouteKey({ repositoryId, folder: plan.folder })); },
      openEditor: async ({ slug, projectId, draft }, isCurrent) => {
        await openCanvasTab(slug, projectId, isCurrent, draft, 'editor');
      },
      resolveEditors: async (projectIds) => {
        const remaining = new Set(projectIds);
        const found: TurnEditor[] = [];
        const collect = async (draft: boolean) => {
          const { projects } = await listEditorProjects(draft);
          for (const project of projects) {
            if (project.missing || project.surface !== 'editor' || !remaining.delete(project.projectId)) continue;
            found.push({ projectId: project.projectId, title: project.title, slug: project.slug, draft });
          }
        };
        await collect(false);
        if (remaining.size) await collect(true).catch(() => undefined);
        return found;
      },
      subscribeEditors: (listener) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    return { port, refresh: () => { pendingLists.clear(); listeners.forEach(listener => listener()); } };
  }, [threadId, repositoryId, openCanvasTab]);
  useSavedCanvasRefresh(threadId ?? undefined, connection !== null, () => connection?.refresh());
  return connection?.port ?? null;
}
