import { useCallback, useEffect, useRef, useState } from 'react';
import { useAppUser } from '../../../platform/auth/useAppUser.js';
import { openCount, useNotifications } from '../../notifications/public.js';
import { useMemoryOverview } from '../../memory/public.js';
import { useOnboardingActive } from '../../onboarding/public.js';
import { onSshHostsChanged } from '../../../platform/tauri/hosts.js';
import { loadWorkspace } from '../../../platform/tauri/projects/workspace.js';
import { DEFAULT_PANELS, type SidebarPanels, type SidebarProps } from './model.js';

export interface SidebarController {
  attentionCount: number;
  memoryAttentionCount: number;
  openRepositoryTarget: (target: string) => void;
  paletteOpen: boolean;
  panels: SidebarPanels;
  repositoryMenuAnchor: React.RefObject<HTMLButtonElement | null>;
  repositoryMenuOpen: boolean;
  setPaletteOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setPanels: React.Dispatch<React.SetStateAction<SidebarPanels>>;
  setRepositoryMenuOpen: React.Dispatch<React.SetStateAction<boolean>>;
  startRepositoryWork: (repositoryId: string) => void;
}

/** Owns Sidebar-only persistence and disclosure state. */
export function useSidebarController({
  activeTaskConversationId,
  activeThreadId,
  onNavigate,
  onStartRepositoryWork,
  onWorkspaceRefresh,
  revealTasksRequest,
  selectedRepositoryId,
}: Pick<
  SidebarProps,
  | 'activeTaskConversationId'
  | 'activeThreadId'
  | 'onNavigate'
  | 'onStartRepositoryWork'
  | 'revealTasksRequest'
  | 'onWorkspaceRefresh'
  | 'selectedRepositoryId'
>): SidebarController {
  const { summary: notifications } = useNotifications();
  const { overview: memoryOverview } = useMemoryOverview();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [repositoryMenuOpen, setRepositoryMenuOpen] = useState(false);
  const repositoryMenuAnchor = useRef<HTMLButtonElement>(null);
  const { user } = useAppUser();
  const panelStorageKey = `exec.rail.panels.${user?.id ?? 'anonymous'}`;
  const [panels, setPanels] = useState(DEFAULT_PANELS);
  const onWorkspaceRefreshRef = useRef(onWorkspaceRefresh);
  onWorkspaceRefreshRef.current = onWorkspaceRefresh;
  const onboarding = typeof useOnboardingActive === 'function' ? useOnboardingActive() : false;
  const onboardingRef = useRef(onboarding);
  onboardingRef.current = onboarding;

  useEffect(() => {
    if (onboarding) setPaletteOpen(false);
  }, [onboarding]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') return;
      if (onboardingRef.current || document.querySelector('dialog[open], [aria-modal="true"]') !== null) return;
      event.preventDefault();
      setPaletteOpen((open) => !open);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    if (!onWorkspaceRefreshRef.current) return;
    let active = true;
    let unlisten: (() => void) | null = null;
    void onSshHostsChanged(() => {
      if (!active || !onWorkspaceRefreshRef.current) return;
      void loadWorkspace()
        .then((snapshot) => {
          if (active) onWorkspaceRefreshRef.current?.(snapshot);
        })
        .catch(() => {});
    })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, [Boolean(onWorkspaceRefresh)]);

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
    if (!activeThreadId || activeTaskConversationId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [activeThreadId, activeTaskConversationId]);

  useEffect(() => {
    if (!selectedRepositoryId || activeTaskConversationId) return;
    setPanels((current) => {
      if (!current.repositoriesCollapsed && current.tasksCollapsed) return current;
      return { repositoriesCollapsed: false, tasksCollapsed: true };
    });
  }, [selectedRepositoryId, activeTaskConversationId]);

  useEffect(() => {
    if (!activeTaskConversationId && !revealTasksRequest) return;
    setPanels((current) => {
      if (current.repositoriesCollapsed && !current.tasksCollapsed) return current;
      return { repositoriesCollapsed: true, tasksCollapsed: false };
    });
  }, [activeTaskConversationId, revealTasksRequest]);

  const openRepositoryTarget = useCallback((target: string): void => {
    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
    onNavigate(target);
  }, [onNavigate]);

  const startRepositoryWork = useCallback((repositoryId: string): void => {
    setPanels({ repositoriesCollapsed: false, tasksCollapsed: true });
    onStartRepositoryWork(repositoryId);
  }, [onStartRepositoryWork]);

  return {
    attentionCount: openCount(notifications, 'loops'),
    memoryAttentionCount: memoryOverview?.pending_candidate_count ?? 0,
    openRepositoryTarget,
    paletteOpen,
    panels,
    repositoryMenuAnchor,
    repositoryMenuOpen,
    setPaletteOpen,
    setPanels,
    setRepositoryMenuOpen,
    startRepositoryWork,
  };
}
