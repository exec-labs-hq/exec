/**
 * Accessible dynamic tab strip for Exec Console chats and opened files.
 * Why: the workspace must expose real working contexts rather than fixed
 * Activity/Tasks/Code views, while keeping close and new-chat actions reachable.
 * How it fits: ExecConsoleApp owns tab state and passes selection/close/create intents;
 * this component handles roving keyboard focus and horizontal overflow only.
 */
import { useEffect, useRef } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { EndGlyph, NewGlyph } from '../shared/icons.js';
import type { WorkspaceTab } from './workspace-tabs.js';

export interface WorkspaceTabsProps {
  tabs: WorkspaceTab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNewChat: () => void;
}

/** Text-only tabs matching the minimal reference, with close revealed on intent. */
export function WorkspaceTabs({
  tabs,
  activeId,
  onActivate,
  onClose,
  onNewChat,
}: WorkspaceTabsProps): React.JSX.Element {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusAfterMutation = useRef(false);

  // Closing a focused tab or creating from the plus must not drop keyboard
  // focus into the document body after React replaces the strip item.
  useEffect(() => {
    if (!focusAfterMutation.current) return;
    focusAfterMutation.current = false;
    tabRefs.current.get(activeId)?.focus();
  }, [activeId, tabs]);

  const moveFocus = (index: number): void => {
    const tab = tabs[index];
    if (!tab) return;
    onActivate(tab.id);
    tabRefs.current.get(tab.id)?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    moveFocus(next);
  };

  return (
    <div className="flex h-9 min-w-0 shrink-0 items-stretch border-b border-border bg-sidebar/55 px-2">
      <div
        role="tablist"
        aria-label="Open chats and files"
        className="flex min-w-0 max-w-[calc(100%-32px)] items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const hasErrors = (tab.kind === 'edit' || tab.kind === 'diff') && tab.hasErrors;
          const contextLabel = tab.kind === 'diff' ? 'Working Tree' : null;
          const typeLabel =
            tab.kind === 'chat' ? 'chat' : tab.kind === 'diff' ? 'diff' : tab.kind === 'terminal' ? 'terminal' : 'file';
          return (
            <div
              key={tab.id}
              className={
                'group/tab relative flex min-w-[112px] max-w-[204px] shrink-0 items-stretch ' +
                (hasErrors ? 'text-destructive' : active ? 'text-foreground' : 'text-muted-foreground')
              }
            >
              <button
                ref={(node) => {
                  if (node) tabRefs.current.set(tab.id, node);
                  else tabRefs.current.delete(tab.id);
                }}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={`${tab.title}${contextLabel ? ` [${contextLabel}]` : ''}, ${typeLabel}${hasErrors ? ', contains errors' : ''}`}
                tabIndex={active ? 0 : -1}
                onClick={() => onActivate(tab.id)}
                onKeyDown={(event) => onKeyDown(event, index)}
                className={
                  'flex min-w-0 flex-1 items-center py-0 pl-2 pr-8 text-left outline-none ' +
                  'hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent'
                }
              >
                <span className="flex min-w-0 flex-1 items-center gap-1 text-[11.5px]">
                  {(tab.kind === 'edit' || tab.kind === 'diff') && tab.dirty && <span className="mr-1 text-primary" aria-label="Unsaved">●</span>}
                  <span className="min-w-0 truncate">{tab.title}</span>
                  {contextLabel && <span className="shrink-0 text-muted-foreground">[{contextLabel}]</span>}
                </span>
              </button>
              <button
                type="button"
                aria-label={`Close ${tab.title}`}
                onClick={(event) => {
                  event.stopPropagation();
                  focusAfterMutation.current = true;
                  onClose(tab.id);
                }}
                className={
                  'absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-sm text-muted-foreground ' +
                  'opacity-0 outline-none transition-[opacity,color,background] duration-(--duration-fast) ' +
                  'group-hover/tab:opacity-100 group-focus-within/tab:opacity-100 hover:bg-accent ' +
                  'hover:text-foreground focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-agent'
                }
              >
                <Icon icon={EndGlyph} size="xsm" color="inherit" />
              </button>
              {active && (
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px bg-foreground"
                />
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label="New chat"
        onClick={() => {
          focusAfterMutation.current = true;
          onNewChat();
        }}
        className="ml-1 flex h-6 w-6 shrink-0 self-center items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:bg-accent hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent"
      >
        <Icon icon={NewGlyph} size="sm" color="inherit" />
      </button>
    </div>
  );
}
