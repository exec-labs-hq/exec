import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { createPortal } from 'react-dom';
import { HarnessIcon, useReadyHarnesses } from '../../../agents/public.js';
import {
  launchableTerminalAgents,
  useTerminalAgentCatalog,
  type TerminalPromptAgent,
} from '../../../terminal/public.js';
import {
  computeMenuPlacement,
  MENU_DEFAULT_WIDTH,
  MENU_ESTIMATED_HEIGHT,
  type MenuPlacementResult,
} from '../model/computeMenuPlacement.js';

interface AssistantMessageForkMenuProps {
  anchorRef: React.RefObject<HTMLElement | null>;
  bottomInset?: number;
  onSelectManaged: (harnessId: string, displayName: string) => void;
  /** Absent when the surface has no terminal to continue in, which hides that section. */
  onSelectTerminal?: (agent: TerminalPromptAgent) => void;
  onClose: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
}

function SectionLabel({ children }: { children: string }): JSX.Element {
  return (
    <p className="px-2 pb-0.5 pt-1.5 type-hint normal-case tracking-normal text-muted-foreground">
      {children}
    </p>
  );
}

function QuietRow({ children }: { children: string }): JSX.Element {
  return (
    <p className="px-2 py-1.5 type-hint normal-case tracking-normal text-muted-foreground">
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
}): JSX.Element {
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      title={label}
      onClick={onSelect}
      className="flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface "
    >
      <HarnessIcon harnessId={icon} label="" />
      <span className="min-w-0 flex-1 truncate">{label}</span>
    </button>
  );
}

/**
 * Agent selector popover rendered adjacent to the assistant message continuation button.
 * Automatically flips above the action bar when near the bottom composer clearance.
 */
export function AssistantMessageForkMenu({
  anchorRef,
  bottomInset = 0,
  onSelectManaged,
  onSelectTerminal,
  onClose,
  onMouseEnter,
  onMouseLeave,
}: AssistantMessageForkMenuProps): JSX.Element | null {
  const menuRef = useRef<HTMLDivElement>(null);
  const { items: chatAgents, status: chatStatus } = useReadyHarnesses();
  const { items: allTerminalAgents, status: terminalStatus } = useTerminalAgentCatalog();
  const terminalAgents = launchableTerminalAgents(allTerminalAgents);
  const loading = chatStatus === 'loading' || terminalStatus === 'loading';

  const measure = (): MenuPlacementResult | null => {
    const anchor = anchorRef.current;
    if (!anchor) return null;
    return computeMenuPlacement(
      anchor.getBoundingClientRect(),
      { innerWidth: window.innerWidth, innerHeight: window.innerHeight },
      bottomInset,
      menuRef.current?.offsetHeight ?? MENU_ESTIMATED_HEIGHT,
      MENU_DEFAULT_WIDTH,
    );
  };

  // The anchor already exists when the menu mounts, so the very first paint is
  // already next to the button instead of starting at a screen corner.
  const [position, setPosition] = useState<MenuPlacementResult | null>(measure);

  useLayoutEffect(() => {
    const updatePosition = (): void => {
      const placement = measure();
      if (!placement) return;
      if (!placement.visible) {
        onClose();
        return;
      }
      setPosition(placement);
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [anchorRef, bottomInset, chatAgents.length, terminalAgents.length, onClose]);

  // Focus the first interactive menu item on mount or once position is ready
  useEffect(() => {
    if (!position || !menuRef.current) return;
    const firstItem = menuRef.current.querySelector<HTMLButtonElement>('[role="menuitem"]');
    firstItem?.focus();
  }, [position?.visible, loading]);

  useEffect(() => {
    const handlePointerDown = (event: PointerEvent): void => {
      const target = event.target as Node | null;
      if (
        menuRef.current &&
        !menuRef.current.contains(target) &&
        anchorRef.current &&
        !anchorRef.current.contains(target)
      ) {
        onClose();
        anchorRef.current?.focus();
      }
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        anchorRef.current?.focus();
        return;
      }

      if (!menuRef.current) return;
      const items = Array.from(
        menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
      );
      if (items.length === 0) return;

      const currentIndex = items.findIndex((item) => item === document.activeElement);

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const nextIndex = currentIndex < items.length - 1 ? currentIndex + 1 : 0;
        items[nextIndex]?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prevIndex = currentIndex > 0 ? currentIndex - 1 : items.length - 1;
        items[prevIndex]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [anchorRef, onClose]);

  if (position && !position.visible) {
    return null;
  }

  const anchor = anchorRef.current;
  if (!anchor) return null;
  // A contained popover counts as part of its parent overlay for light dismissal.
  const portalTarget = anchor.closest('[data-local-overlay-root]') ?? anchor.ownerDocument.body;
  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label="Continue with agent"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      className={`fixed z-[95] overflow-hidden rounded-card border border-border-strong bg-floating-panel p-1 shadow-floating ${
        position?.flippedUpward
          ? "after:absolute after:-bottom-2 after:left-0 after:h-2 after:w-full after:content-['']"
          : "before:absolute before:-top-2 before:left-0 before:h-2 before:w-full before:content-['']"
      }`}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        width: MENU_DEFAULT_WIDTH,
      }}
    >
      <div
        className="overflow-y-auto"
        style={{ maxHeight: position?.maxHeight ? `${position.maxHeight}px` : '280px' }}
      >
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
              onSelect={() => {
                onClose();
                onSelectManaged(agent.harnessId, agent.displayName);
              }}
            />
          ))
        )}

        {onSelectTerminal && <SectionLabel>Terminal agents</SectionLabel>}
        {onSelectTerminal && (loading && terminalAgents.length === 0 ? (
          <QuietRow>Loading agents...</QuietRow>
        ) : terminalAgents.length === 0 ? (
          <QuietRow>No ready terminal agents</QuietRow>
        ) : (
          terminalAgents.map((agent) => (
            <AgentRow
              key={agent.id}
              icon={agent.icon}
              label={agent.displayName}
              onSelect={() => {
                onClose();
                onSelectTerminal({
                  id: agent.id,
                  name: agent.displayName,
                  icon: agent.icon,
                  acceptsLaunchPrompt: agent.acceptsLaunchPrompt,
                });
              }}
            />
          ))
        ))}
      </div>
    </div>,
    portalTarget,
  );
}
