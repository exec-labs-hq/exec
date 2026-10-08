import { useUser } from '@clerk/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useOrchestration } from '../../orchestration/public.js';
import { useNotifications } from '../../notifications/public.js';
import { useMemoryOverview } from '../../memory/public.js';
import { DEFAULT_PANELS, type SidebarPanels, type SidebarProps } from './model.js';

export interface SidebarController {
  attentionCount: number;
  memoryAttentionCount: number;
  openRepositoryTarget: (target: string) => void;
  orchestrationAgents: Map<string, string[]>;
  orchestrationRuns: ReturnType<typeof useOrchestration>['runsByThread'];
  paletteOpen: boolean;
  panels: SidebarPanels;
  repositoryMenuAnchor: React.RefObject<HTMLButtonElement | null>;
  repositoryMenuOpen: boolean;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPanels: React.Dispatch<React.SetStateAction<SidebarPanels>>;
  setRepositoryMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  startRepositoryWork: (repositoryId: string) => void;
  startWidthDrag: (event: React.PointerEvent<HTMLDivElement>) => void;
}

/** Owns Sidebar-only persistence, disclosure, and resize state. */
export function useSidebarController({
  activeThreadId,
  onNavigate,
  onResizeWidth,
  onStartRepositoryWork,
  selectedRepositoryId,
}: Pick<
  SidebarProps,
  'activeThreadId' | 'onNavigate' | 'onResizeWidth' | 'onStartRepositoryWork' | 'selectedRepositoryId'
>): SidebarController {
  const { runsByThread: orchestrationRuns, agentsByThread: orchestrationAgents } = useOrchestration();
  const { summary: notifications } = useNotifications();
  const { overview: memoryOverview } = useMemoryOverview();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [repositoryMenuOpen, setRepositoryMenuOpen] = useState(false);
  const repositoryMenuAnchor = useRef<HTMLButtonElement>(null);
  const { user } = useUser();
  const panelStorageKey = `exec.rail.panels.${user?.id ?? 'anonymous'}`;
  const [panels, setPanels] = useState(DEFAULT_PANELS);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(panelStorageKey);
      if (!raw) {
        setPanels(DEFAULT_PANELS);
        return;
      }
      const parsed = JSON.parse(raw) as Partial<SidebarPanels>;
      setPanels({
        repositoriesCollapsed: Boolean(parsed.repositoriesCollapsed),
        tasksCollapsed: Boolean(parsed.tasksCollapsed),
      });
    } catch {
      setPanels(DEFAULT_PANELS);
    }
  }, [panelStorageKey]);

  useEffect(() => {
    try {
      window.localStorage.setItem(panelStorageKey, JSON.stringify(panels));
    } catch {
      // Persistence is a convenience only.
    }
  }, [panelStorageKey, panels]);

  useEffect(() => {
    if (!activeThreadId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [activeThreadId]);

  useEffect(() => {
    if (!selectedRepositoryId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [selectedRepositoryId]);

  const openRepositoryTarget = useCallback((target: string): void => {
    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
    onNavigate(target);
  }, [onNavigate]);

  const startRepositoryWork = useCallback((repositoryId: string): void => {
    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
    onStartRepositoryWork(repositoryId);
  }, [onStartRepositoryWork]);

  const startWidthDrag = useCallback((event: React.PointerEvent<HTMLDivElement>): void => {
    event.preventDefault();
    const left = event.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
    const root = document.getElementById('root');
    if (root) root.dataset.resizing = 'true';
    const onMove = (moveEvent: PointerEvent): void => {
      const rightWidth = root ? parseFloat(getComputedStyle(root).getPropertyValue('--col-right')) || 0 : 0;
      const maxAvailable = Math.max(220, window.innerWidth - rightWidth - 540);
      const clampedMax = Math.min(420, maxAvailable);
      onResizeWidth(Math.min(clampedMax, Math.max(220, moveEvent.clientX - left)));
    };
    const stop = (): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
      if (root) delete root.dataset.resizing;
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', stop);
    document.body.style.cursor = 'col-resize';
  }, [onResizeWidth]);

  return {
    attentionCount: notifications.openBySource.loops ?? 0,
    memoryAttentionCount: memoryOverview?.pending_candidate_count ?? 0,
    openRepositoryTarget,
    orchestrationAgents,
    orchestrationRuns,
    paletteOpen,
    panels,
    repositoryMenuAnchor,
    repositoryMenuOpen,
    setPaletteOpen,
    setPanels,
    setRepositoryMenuOpen,
    startRepositoryWork,
    startWidthDrag,
  };
}
