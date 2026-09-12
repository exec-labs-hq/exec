/**
 * The workspace `+` creation menu.
 *
 * Design PRD: `planning/design-prd/2026-09-07-chat-and-terminal-agents.md`.
 *
 * Senior Staff Engineering Standards:
 * 1. Compact primary menu: quick creation actions (New plan, New markdown, New terminal)
 *    and a single "Agents" row that cascades into an agent selector.
 * 2. Dedicated cascading agent selector: opens on hover or click, presenting both
 *    Managed agents and Terminal agents with readiness indicators, plus Manage agents.
 * 3. Viewport edge detection: dynamically flips to the left if near the right boundary
 *    and clamps vertically to viewport limits.
 * 4. Safe-triangle hover buffer (150ms): enables natural diagonal cursor movement
 *    without accidental closure, while immediately dismissing when hovering other items.
 * 5. Complete keyboard & focus accessibility: ArrowRight/Enter to enter submenu,
 *    ArrowLeft/Escape to return, ArrowUp/ArrowDown to navigate, Escape to dismiss.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AgentGlyph,
  ChevronRightGlyph,
  DocumentGlyph,
  PlanGlyph,
  SettingsGlyph,
  ToolGlyph,
} from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import { useReadyHarnesses } from './harness-inventory.js';
import { rememberLastChatAgent } from './last-chat-agent.js';
import { launchableTerminalAgents, useTerminalAgentCatalog } from './terminal-agent-catalog.js';
import {
  WorkspaceMenuDivider,
  WorkspaceMenuRow,
  WorkspacePopoverMenu,
} from './WorkspacePopoverMenu.js';

const MENU_WIDTH = 248;
const SUBMENU_WIDTH = 256;
const VIEWPORT_MARGIN = 8;

export interface WorkspaceTabCreateMenuTarget {
  x: number;
  y: number;
}

function SectionLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
  );
}

function AgentRow({
  icon,
  label,
  onSelect,
}: {
  icon: string;
  label: string;
  onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      title={label}
      onClick={onSelect}
      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-muted focus-visible:bg-muted"
    >
      <HarnessIcon harnessId={icon} label="" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

function QuietRow({ children }: { children: string }): React.JSX.Element {
  return (
    <p className="px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
  );
}

export function WorkspaceTabCreateMenu({
  target,
  trigger,
  onDismiss,
  onNewTerminal,
  onNewMarkdown,
  onNewPlan,
  onNewHarnessChat,
  onNewTerminalAgent,
  onManageAgents,
  canUseTerminals = true,
}: {
  target: WorkspaceTabCreateMenuTarget | null;
  trigger: () => HTMLElement | null;
  onDismiss: () => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewPlan: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /**
   * False when the active thread is not a repository.
   *
   * Native requires a validated repository worktree for any PTY, so offering a
   * terminal here would guarantee a failure. The menu says why instead.
   */
  canUseTerminals?: boolean;
}): React.JSX.Element | null {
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
    closeTimerRef.current = window.setTimeout(() => {
      setSubmenuOpen(false);
    }, 150);
  };

  const closeSubmenuImmediately = (): void => {
    clearCloseTimer();
    setSubmenuOpen(false);
  };

  useEffect(() => {
    return () => {
      if (closeTimerRef.current !== null) {
        window.clearTimeout(closeTimerRef.current);
      }
    };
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

      const top = Math.max(
        VIEWPORT_MARGIN,
        Math.min(rowRect.top - 4, window.innerHeight - subHeight - VIEWPORT_MARGIN),
      );

      setSubmenuPlacement((curr) =>
        curr?.x === left && curr?.y === top ? curr : { x: left, y: top },
      );
    };

    updatePlacement();
    window.addEventListener('resize', updatePlacement);
    return () => window.removeEventListener('resize', updatePlacement);
  }, [submenuOpen, chatAgents.length, terminalAgents.length]);

  if (!target) return null;

  const invoke = (action: () => void): void => {
    action();
    onDismiss();
  };

  const startChat = (harnessId: string, models: { id: string; isDefault?: boolean }[]): void => {
    const modelId = models.find((model) => model.isDefault)?.id ?? null;
    rememberLastChatAgent(harnessId, modelId);
    invoke(() => onNewHarnessChat(harnessId, modelId));
  };

  const focusFirstSubmenuItem = (): void => {
    window.requestAnimationFrame(() => {
      const first = submenuRef.current?.querySelector<HTMLButtonElement>(
        '[role="menuitem"]:not([disabled])',
      );
      first?.focus();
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
    const menu = submenuRef.current;
    if (!menu) return;
    const items = Array.from(
      menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])'),
    );
    if (items.length === 0) return;
    event.preventDefault();
    const focusedIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else if (event.key === 'ArrowDown') items[(focusedIndex + 1 + items.length) % items.length]?.focus();
    else items[(focusedIndex - 1 + items.length) % items.length]?.focus();
  };

  const loading = chatStatus === 'loading' || terminalStatus === 'loading';
  const nothingReady = !loading && chatAgents.length === 0 && terminalAgents.length === 0;

  const rowInitialRect = agentsRowRef.current?.getBoundingClientRect();
  const initialLeft = rowInitialRect
    ? Math.min(rowInitialRect.right + 2, window.innerWidth - SUBMENU_WIDTH - VIEWPORT_MARGIN)
    : Math.min(target.x + MENU_WIDTH + 2, window.innerWidth - SUBMENU_WIDTH - VIEWPORT_MARGIN);
  const initialTop = rowInitialRect
    ? Math.max(VIEWPORT_MARGIN, rowInitialRect.top - 4)
    : Math.max(VIEWPORT_MARGIN, target.y);

  return (
    <>
      <WorkspacePopoverMenu
        target={target}
        width={MENU_WIDTH}
        ariaLabel="New workspace tab"
        trigger={trigger}
        onDismiss={onDismiss}
        additionalSafeNodes={() => [submenuRef.current]}
      >
        <WorkspaceMenuRow
          label="New plan"
          icon={PlanGlyph}
          onClick={() => invoke(onNewPlan)}
          onMouseEnter={closeSubmenuImmediately}
        />
        <WorkspaceMenuRow
          label="New markdown"
          icon={DocumentGlyph}
          onClick={() => invoke(onNewMarkdown)}
          onMouseEnter={closeSubmenuImmediately}
        />
        {canUseTerminals ? (
          <WorkspaceMenuRow
            label="New terminal"
            icon={ToolGlyph}
            onClick={() => invoke(onNewTerminal)}
            onMouseEnter={closeSubmenuImmediately}
          />
        ) : null}

        <WorkspaceMenuDivider />

        <WorkspaceMenuRow
          buttonRef={agentsRowRef}
          label="Agents"
          icon={AgentGlyph}
          active={submenuOpen}
          ariaHasPopup="menu"
          ariaExpanded={submenuOpen}
          trailing={<Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />}
          onClick={() => {
            setSubmenuOpen((curr) => {
              const next = !curr;
              if (next) focusFirstSubmenuItem();
              return next;
            });
          }}
          onMouseEnter={openSubmenu}
          onMouseLeave={scheduleCloseSubmenu}
          onKeyDown={onAgentsKeyDown}
        />
      </WorkspacePopoverMenu>

      {submenuOpen &&
        createPortal(
          <div
            ref={submenuRef}
            role="menu"
            aria-label="Agents"
            onKeyDown={onSubmenuKeyDown}
            onMouseEnter={openSubmenu}
            onMouseLeave={scheduleCloseSubmenu}
            className="fixed z-[95] overflow-hidden rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating"
            style={{
              left: submenuPlacement?.x ?? initialLeft,
              top: submenuPlacement?.y ?? initialTop,
              width: SUBMENU_WIDTH,
            }}
          >
            <div className="max-h-[300px] overflow-y-auto">
              <SectionLabel>Managed agents</SectionLabel>
              {loading && chatAgents.length === 0 ? (
                <QuietRow>Loading agents...</QuietRow>
              ) : chatAgents.length === 0 ? (
                <QuietRow>No ready managed agents</QuietRow>
              ) : (
                chatAgents.map((agent) => (
                  <AgentRow
                    key={agent.harnessId}
                    icon={agent.harnessId}
                    label={agent.displayName}
                    onSelect={() => startChat(agent.harnessId, agent.models)}
                  />
                ))
              )}

              <SectionLabel>Terminal agents</SectionLabel>
              {!canUseTerminals ? (
                <QuietRow>Open a Project to use terminals.</QuietRow>
              ) : loading && terminalAgents.length === 0 ? (
                <QuietRow>Loading agents...</QuietRow>
              ) : terminalAgents.length === 0 ? (
                <QuietRow>No ready terminal agents</QuietRow>
              ) : (
                terminalAgents.map((agent) => (
                  <AgentRow
                    key={agent.id}
                    icon={agent.icon}
                    label={agent.displayName}
                    onSelect={() =>
                      invoke(() => onNewTerminalAgent(agent.id, agent.displayName, agent.icon))
                    }
                  />
                ))
              )}
            </div>

            <WorkspaceMenuDivider />
            <WorkspaceMenuRow
              label={nothingReady ? 'Set up a coding agent' : 'Manage agents'}
              icon={SettingsGlyph}
              onClick={() => invoke(onManageAgents)}
            />
          </div>,
          document.body,
        )}
    </>
  );
}
