import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { rememberLastChatAgent, useReadyHarnesses } from '../../../../agents/public.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from '../../../../terminal/public.js';
import type { WorkspaceTabCreateMenuProps } from '../model.js';

export const MENU_WIDTH = 248;
export const SUBMENU_WIDTH = 256;
export const VIEWPORT_MARGIN = 8;

/** Owns the cascading agent-menu lifecycle, placement, focus, and creation actions. */
export function useWorkspaceTabCreateMenu({
  onDismiss,
  onNewHarnessChat,
  onNewTerminalAgent,
  canUseTerminals = true,
}: WorkspaceTabCreateMenuProps) {
  const { items: chatAgents, status: chatStatus } = useReadyHarnesses();
  const { items: allTerminalAgents, status: terminalStatus } = useTerminalAgentCatalog();
  const terminalAgents = canUseTerminals ? launchableTerminalAgents(allTerminalAgents) : [];
  const [submenuOpen, setSubmenuOpen] = useState(false);
  const [submenuPlacement, setSubmenuPlacement] = useState<{ x: number; y: number } | null>(null);
  const agentsRowRef = useRef<HTMLButtonElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = (): void => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  };
  const openSubmenu = (): void => {
    clearCloseTimer();
    setSubmenuOpen(true);
  };
  const scheduleCloseSubmenu = (): void => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => setSubmenuOpen(false), 150);
  };
  const closeSubmenuImmediately = (): void => {
    clearCloseTimer();
    setSubmenuOpen(false);
  };

  useEffect(() => () => {
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    if (!submenuOpen) {
      setSubmenuPlacement(null);
      return;
    }
    const row = agentsRowRef.current;
    if (!row) return;
    const updatePlacement = (): void => {
      const rowRect = row.getBoundingClientRect();
      const subRect = submenuRef.current?.getBoundingClientRect();
      const subHeight = subRect && subRect.height > 0 ? subRect.height : 260;
      let left = rowRect.right + 2;
      if (left + SUBMENU_WIDTH + VIEWPORT_MARGIN > window.innerWidth) {
        left = Math.max(VIEWPORT_MARGIN, rowRect.left - SUBMENU_WIDTH - 2);
      }
      const top = Math.max(VIEWPORT_MARGIN, Math.min(rowRect.top - 4, window.innerHeight - subHeight - VIEWPORT_MARGIN));
      setSubmenuPlacement((current) => current?.x === left && current?.y === top ? current : { x: left, y: top });
    };
    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [submenuOpen, chatAgents.length, terminalAgents.length]);

  const invoke = (action: () => void): void => {
    action();
    onDismiss();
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
  const toggleSubmenu = (): void => {
    setSubmenuOpen((current) => {
      const next = !current;
      if (next) focusFirstSubmenuItem();
      return next;
    });
  };
  const onAgentsKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key === 'ArrowRight' || event.key === 'Enter') {
      event.preventDefault();
      setSubmenuOpen(true);
      focusFirstSubmenuItem();
    }
  };
  const onSubmenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') {
      event.preventDefault();
      setSubmenuOpen(false);
      onDismiss();
      return;
    }
    if (event.key === 'ArrowLeft' || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setSubmenuOpen(false);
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
  return {
    agentsRowRef,
    canUseTerminals,
    chatAgents,
    closeSubmenuImmediately,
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
    submenuPlacement,
    submenuRef,
    terminalAgents,
    toggleSubmenu,
  };
}
