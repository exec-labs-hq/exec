import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { rememberLastChatAgent, useReadyHarnesses } from '../../../../agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../../../terminal/public.js';
import {
  computeSubmenuPlacement,
  MENU_WIDTH,
  SUBMENU_WIDTH,
  VIEWPORT_MARGIN,
  type WorkspaceTabCreateMenuProps,
  type WorkspaceTabCreateMenuTarget,
} from '../model.js';

export { computeSubmenuPlacement, MENU_WIDTH, SUBMENU_WIDTH, VIEWPORT_MARGIN };

/** Owns the cascading agent-menu lifecycle, placement, focus, and creation actions. */
export function useWorkspaceTabCreateMenu({
  target,
  onDismiss,
  onNewHarnessChat,
  onNewTerminalAgent,
  canUseTerminals = true,
}: WorkspaceTabCreateMenuProps) {
  const { items: chatAgents, status: chatStatus } = useReadyHarnesses();
  const { items: allTerminalAgents, status: terminalStatus } = useTerminalAgentCatalog();
  const terminalAgents = canUseTerminals ? launchableTerminalAgents(allTerminalAgents) : [];
  const [submenuTarget, setSubmenuTarget] = useState<WorkspaceTabCreateMenuTarget | null>(null);
  const [submenuPlacement, setSubmenuPlacement] = useState<{
    target: WorkspaceTabCreateMenuTarget;
    x: number;
    y: number;
  } | null>(null);
  const agentsRowRef = useRef<HTMLButtonElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const submenuOpen = target !== null && submenuTarget === target;

  const clearCloseTimer = (): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  const openSubmenu = (): void => {
    if (!target) return;
    clearCloseTimer();
    setSubmenuTarget(target);
  };
  const scheduleCloseSubmenu = (): void => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setSubmenuTarget(null);
      setSubmenuPlacement(null);
    }, 150);
  };
  const closeSubmenuImmediately = (): void => {
    clearCloseTimer();
    setSubmenuTarget(null);
    setSubmenuPlacement(null);
  };
  const dismissMenu = (): void => {
    closeSubmenuImmediately();
    onDismiss();
  };

  useEffect(() => () => {
    clearCloseTimer();
  }, [target]);

  useLayoutEffect(() => {
    if (!target || !submenuOpen) {
      setSubmenuPlacement(null);
      return;
    }
    const updatePlacement = (): void => {
      const row = agentsRowRef.current;
      if (!row || !row.isConnected) return;
      const rowRect = row.getBoundingClientRect();
      const subRect = submenuRef.current?.getBoundingClientRect();
      const subHeight = subRect && subRect.height > 0 ? subRect.height : 260;
      const next = computeSubmenuPlacement(rowRect, target, subHeight);
      setSubmenuPlacement((current) =>
        current?.target === target && current.x === next.x && current.y === next.y
          ? current
          : { target, x: next.x, y: next.y },
      );
    };
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [target, submenuOpen, chatAgents.length, terminalAgents.length]);

  const invoke = (action: () => void): void => {
    action();
    dismissMenu();
  };
  const startChat = (harnessId: string, models: { id: string; isDefault?: boolean }[]): void => {
    const modelId = models.find((model) => model.isDefault)?.id ?? null;
    rememberLastChatAgent(harnessId, modelId);
    invoke(() => onNewHarnessChat(harnessId, modelId));
  };
  const startTerminalAgent = (agentId: string, agentName: string, icon: string): void => {
    invoke(() => onNewTerminalAgent(agentId, agentName, icon));
  };
  const focusFirstSubmenuItem = (): void => {
    window.requestAnimationFrame(() => {
      submenuRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]:not([disabled])')?.focus();
    });
  };
  const activateSubmenu = (): void => {
    if (!target) return;
    clearCloseTimer();
    setSubmenuTarget(target);
    focusFirstSubmenuItem();
  };
  const toggleSubmenu = (): void => {
    if (!target) return;
    setSubmenuTarget((current) => {
      const nextOpen = current !== target;
      if (nextOpen) focusFirstSubmenuItem();
      return nextOpen ? target : null;
    });
  };
  const onAgentsKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (!target) return;
    if (event.key === 'ArrowRight' || event.key === 'Enter') {
      event.preventDefault();
      clearCloseTimer();
      setSubmenuTarget(target);
      focusFirstSubmenuItem();
    }
  };
  const onSubmenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') {
      event.preventDefault();
      dismissMenu();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSubmenuImmediately();
      agentsRowRef.current?.focus();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const items = Array.from(submenuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? []);
    if (items.length === 0) return;
    event.preventDefault();
    const focusedIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else if (event.key === 'ArrowDown') items[(focusedIndex + 1 + items.length) % items.length]?.focus();
    else items[(focusedIndex - 1 + items.length) % items.length]?.focus();
  };

  const loading = chatStatus === 'loading' || terminalStatus === 'loading';
  const resolvedPlacement = submenuOpen && submenuPlacement?.target === target
    ? { x: submenuPlacement.x, y: submenuPlacement.y }
    : null;
  return {
    activateSubmenu,
    agentsRowRef,
    canUseTerminals,
    chatAgents,
    closeSubmenuImmediately,
    dismissMenu,
    focusFirstSubmenuItem,
    invoke,
    loading,
    nothingReady: !loading && chatAgents.length === 0 && terminalAgents.length === 0,
    onAgentsKeyDown,
    onSubmenuKeyDown,
    openSubmenu,
    scheduleCloseSubmenu,
    startChat,
    startTerminalAgent,
    submenuOpen,
    submenuPlacement: resolvedPlacement,
    submenuRef,
    terminalAgents,
    toggleSubmenu,
  };
}
