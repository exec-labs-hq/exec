/**
 * Accessible dynamic tab strip for Exec Console chats and opened files.
 *
 * ExecConsoleApp owns tab state and this component owns roving focus, inline
 * display-title editing, and the two anchored workspace menus.
 */
import { Icon } from '@astryxdesign/core/Icon';
import { Tooltip } from '@astryxdesign/core/Tooltip';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FileGlyph, HarnessGlyph, EndGlyph, NewGlyph, PinGlyph, PlanGlyph, ReviewGlyph, ToolGlyph } from '../shared/icons.js';
import { HarnessIcon } from './HarnessIcon.js';
import { fileIconName, iconUrl, loadIconManifest, type IconManifest } from './material-icons.js';
import { WorkspaceTabContextMenu, type WorkspaceTabMenuTarget } from './WorkspaceTabContextMenu.js';
import { WorkspaceTabCreateMenu, type WorkspaceTabCreateMenuTarget } from './WorkspaceTabCreateMenu.js';
import type { WorkspaceTab } from './workspace-tabs.js';

export interface WorkspaceTabsProps {
  tabs: WorkspaceTab[];
  activeId: string;
  onActivate: (id: string) => void;
  onClose: (id: string) => void;
  onNewTerminal: () => void;
  onNewMarkdown: () => void;
  onNewPlan: () => void;
  onNewHarnessChat: (harnessId: string, modelId: string | null) => void;
  onNewTerminalAgent: (agentId: string, agentName: string, icon: string) => void;
  onManageAgents: () => void;
  /** False outside a repository thread, where native refuses to open a PTY. */
  canUseTerminals?: boolean;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string) => void;
  onSplit: (id: string, side: 'left' | 'right') => void;
  /**
   * The document an agent is currently writing. It is named in the strip so a
   * turn running behind another tab is never invisible, and so the reason a
   * close does nothing is on screen where the close is.
   */
  agentOwnedTabId?: string | null;
  /** A split pane has its own strip but cannot create an unrelated tab there. */
  allowNewChat?: boolean;
}

function tabFileName(tab: WorkspaceTab): string | null {
  if (tab.kind === 'edit') return tab.path;
  if (tab.kind === 'diff') return tab.relPath;
  if (tab.kind === 'markdown') return tab.path ?? `${tab.title}.md`;
  if (tab.kind === 'output') return tab.title;
  return null;
}

function WorkspaceTabIcon({ tab, manifest }: { tab: WorkspaceTab; manifest: IconManifest | null }): React.JSX.Element {
  if (tab.kind === 'chat') {
    return tab.harnessId
      ? <HarnessIcon harnessId={tab.harnessId} label="" />
      : <Icon icon={HarnessGlyph} size="xsm" color="inherit" />;
  }
  if (tab.kind === 'terminal') {
    return tab.launch.kind === 'agent' || tab.launch.kind === 'agent-session'
      ? <HarnessIcon harnessId={tab.launch.icon} label="" />
      : <Icon icon={ToolGlyph} size="xsm" color="inherit" />;
  }
  if (tab.kind === 'plan') return <Icon icon={PlanGlyph} size="xsm" color="inherit" />;
  if (tab.kind === 'review-finding') return <Icon icon={ReviewGlyph} size="xsm" color="inherit" />;
  const fileName = tabFileName(tab);
  if (manifest && fileName) {
    return <img alt="" aria-hidden="true" className="size-4 shrink-0 object-contain" src={iconUrl(fileIconName(manifest, fileName))} />;
  }
  return <Icon icon={FileGlyph} size="xsm" color="inherit" />;
}

export function WorkspaceTabs({
  tabs,
  activeId,
  onActivate,
  onClose,
  onNewTerminal,
  onNewMarkdown,
  onNewPlan,
  onNewHarnessChat,
  onNewTerminalAgent,
  onManageAgents,
  canUseTerminals = true,
  onRename,
  onTogglePin,
  onSplit,
  agentOwnedTabId = null,
  allowNewChat = true,
}: WorkspaceTabsProps): React.JSX.Element {
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const tabContainerRefs = useRef(new Map<string, HTMLDivElement>());
  const createButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterMutation = useRef(false);
  const [contextMenu, setContextMenu] = useState<WorkspaceTabMenuTarget | null>(null);
  const [createMenu, setCreateMenu] = useState<WorkspaceTabCreateMenuTarget | null>(null);
  const [editingTabId, setEditingTabId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [iconManifest, setIconManifest] = useState<IconManifest | null>(null);

  useEffect(() => {
    let cancelled = false;
    void loadIconManifest().then((manifest) => {
      if (!cancelled) setIconManifest(manifest);
    });
    return () => { cancelled = true; };
  }, []);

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

  const onTabKeyDown = (event: React.KeyboardEvent, index: number): void => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    moveFocus(next);
  };

  const beginRename = (id: string): void => {
    const tab = tabs.find((item) => item.id === id);
    if (!tab) return;
    setEditingTitle(tab.title);
    setEditingTabId(id);
  };

  const cancelRename = (): void => {
    const tabId = editingTabId;
    setEditingTabId(null);
    if (tabId) window.requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };

  const finishRename = (): void => {
    if (!editingTabId) return;
    const tabId = editingTabId;
    const title = editingTitle.trim();
    if (title) onRename(tabId, title);
    setEditingTabId(null);
    window.requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
  };

  const createWorkspaceTab = (action: () => void): void => {
    focusAfterMutation.current = true;
    action();
  };
  const editingTab = editingTabId ? tabs.find((tab) => tab.id === editingTabId) ?? null : null;
  // An empty strip is not a container of anything: it drops its hairline and
  // its surface so the canvas below reads as one uninterrupted space, and the
  // create control becomes the single deliberate object in the row.
  const empty = tabs.length === 0;

  return (
    <div
      className={
        'flex h-9 min-w-0 shrink-0 items-stretch gap-1 pl-2 pr-1.5 '
        + (empty ? 'bg-transparent' : 'border-b border-border bg-sidebar/55')
      }
    >
      <div
        role="tablist"
        aria-label="Open chats and files"
        className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab, index) => {
          const active = tab.id === activeId;
          const editing = tab.id === editingTabId;
          const agentOwned = tab.id === agentOwnedTabId;
          const hasErrors = (tab.kind === 'edit' || tab.kind === 'diff') && tab.hasErrors;
          const contextLabel = tab.kind === 'diff'
            ? tab.reviewFinding ? 'Reviewed snapshot' : 'Working Tree'
            : tab.kind === 'review-finding' ? 'AI review' : null;
          const isReviewFinding = (tab.kind === 'diff' && tab.reviewFinding !== null)
            || tab.kind === 'review-finding';
          const visibleContextLabel = isReviewFinding ? null : contextLabel;
          // A Markdown draft counts as unsaved even when it is empty: it is not
          // on disk at all, and the dot is the only thing that says so.
          const dirty = tab.kind === 'markdown'
            ? tab.path === null || tab.content !== tab.savedContent
            : tab.kind === 'edit' || tab.kind === 'diff' ? tab.dirty : false;
          const typeLabel = tab.kind === 'chat'
            ? 'chat'
            : tab.kind === 'plan'
              ? 'plan'
            : tab.kind === 'diff'
              ? 'diff'
              : tab.kind === 'review-finding'
                ? 'review finding'
                : tab.kind === 'terminal'
                  ? 'terminal'
                  : tab.kind === 'markdown'
                    ? 'markdown document'
                    : 'file';
          return (
            <div
              key={tab.id}
              ref={(node) => {
                if (node) tabContainerRefs.current.set(tab.id, node);
                else tabContainerRefs.current.delete(tab.id);
              }}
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
                aria-label={`${tab.title}${contextLabel ? ` [${contextLabel}]` : ''}, ${typeLabel}${agentOwned ? ', an agent is editing this document' : ''}${hasErrors ? ', contains errors' : ''}`}
                tabIndex={editing ? -1 : active ? 0 : -1}
                onClick={() => onActivate(tab.id)}
                onKeyDown={(event) => onTabKeyDown(event, index)}
                onContextMenu={(event) => {
                  event.preventDefault();
                  onActivate(tab.id);
                  setContextMenu({ id: tab.id, x: event.clientX, y: event.clientY });
                }}
                className={
                  'flex min-w-0 flex-1 items-center py-0 pl-2 pr-8 text-left outline-none ' +
                  'hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent ' +
                  (editing ? 'pointer-events-none opacity-0' : '')
                }
              >
                <span className="flex min-w-0 flex-1 items-center gap-1 type-hint normal-case tracking-normal">
                  <WorkspaceTabIcon tab={tab} manifest={iconManifest} />
                  {agentOwned ? (
                    <span
                      aria-hidden="true"
                      title="An agent is editing this document"
                      className="mr-1 h-1.5 w-1.5 shrink-0 animate-pulse rounded-pill bg-agent"
                    />
                  ) : dirty && (
                    <span className="mr-1 text-primary" aria-label="Unsaved">●</span>
                  )}
                  <span className="min-w-0 truncate">{tab.title}</span>
                  {tab.pinned && (
                    <span aria-label="Pinned tab" className="shrink-0 text-muted-foreground">
                      <Icon icon={PinGlyph} size="xsm" color="inherit" />
                    </span>
                  )}
                  {visibleContextLabel && <span className="shrink-0 text-muted-foreground">[{visibleContextLabel}]</span>}
                </span>
              </button>
              {!editing && (
                <Tooltip content="Close tab" hasHoverIndication={false}>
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
                </Tooltip>
              )}
              {active && <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-px bg-foreground" />}
            </div>
          );
        })}
      </div>
      {editingTab && (
        <InlineTabTitleEditor
          anchor={() => tabContainerRefs.current.get(editingTab.id) ?? null}
          title={editingTitle}
          originalTitle={editingTab.title}
          onTitleChange={setEditingTitle}
          onCommit={finishRename}
          onCancel={cancelRename}
        />
      )}
      {allowNewChat && (
        <Tooltip content="New workspace tab" hasHoverIndication={false}>
          <button
            ref={createButtonRef}
            type="button"
            aria-label="New workspace tab"
            aria-haspopup="menu"
            aria-expanded={createMenu !== null}
            onClick={() => {
              const rect = createButtonRef.current?.getBoundingClientRect();
              if (!rect) return;
              setCreateMenu((current) => current ? null : { x: rect.right, y: rect.bottom + 4 });
            }}
            className={
              'flex shrink-0 self-center items-center justify-center rounded-sm outline-none '
              + 'transition-colors duration-(--duration-fast) focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent '
              + (empty
                ? 'h-7 w-7 border border-border bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'
                : 'h-6 w-6 text-muted-foreground hover:bg-accent hover:text-foreground')
            }
          >
            <Icon icon={NewGlyph} size="sm" color="inherit" />
          </button>
        </Tooltip>
      )}
      <WorkspaceTabContextMenu
        target={contextMenu}
        tab={contextMenu ? tabs.find((tab) => tab.id === contextMenu.id) ?? null : null}
        trigger={() => contextMenu ? tabRefs.current.get(contextMenu.id) ?? null : null}
        onDismiss={() => setContextMenu(null)}
        onClose={(id) => {
          focusAfterMutation.current = true;
          onClose(id);
        }}
        onRequestRename={beginRename}
        onTogglePin={onTogglePin}
        onSplit={onSplit}
      />
      <WorkspaceTabCreateMenu
        target={createMenu}
        trigger={() => createButtonRef.current}
        onDismiss={() => setCreateMenu(null)}
        onNewTerminal={() => createWorkspaceTab(onNewTerminal)}
        onNewMarkdown={() => createWorkspaceTab(onNewMarkdown)}
        onNewPlan={() => createWorkspaceTab(onNewPlan)}
        onNewHarnessChat={(harnessId, modelId) => createWorkspaceTab(() => onNewHarnessChat(harnessId, modelId))}
        onNewTerminalAgent={(agentId, agentName, icon) =>
          createWorkspaceTab(() => onNewTerminalAgent(agentId, agentName, icon))
        }
        onManageAgents={onManageAgents}
        canUseTerminals={canUseTerminals}
      />
    </div>
  );
}

/** A body-level title field keeps the tablist composed solely of tabs. */
function InlineTabTitleEditor({
  anchor,
  title,
  originalTitle,
  onTitleChange,
  onCommit,
  onCancel,
}: {
  anchor: () => HTMLDivElement | null;
  title: string;
  originalTitle: string;
  onTitleChange: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}): React.JSX.Element | null {
  const inputRef = useRef<HTMLInputElement>(null);
  const [rect, setRect] = useState<DOMRect | null>(null);

  useLayoutEffect(() => {
    const updateRect = (): void => setRect(anchor()?.getBoundingClientRect() ?? null);
    updateRect();
    window.addEventListener('resize', updateRect);
    window.addEventListener('scroll', updateRect, true);
    return () => {
      window.removeEventListener('resize', updateRect);
      window.removeEventListener('scroll', updateRect, true);
    };
  }, [anchor]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  if (!rect) return null;
  return createPortal(
    <form
      className="fixed z-[91] flex items-center"
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height }}
      onSubmit={(event) => {
        event.preventDefault();
        onCommit();
      }}
    >
      <input
        ref={inputRef}
        aria-label={`Change title for ${originalTitle}`}
        value={title}
        maxLength={80}
        onChange={(event) => onTitleChange(event.target.value)}
        onBlur={onCommit}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          onCancel();
        }}
        className="h-6 min-w-0 flex-1 rounded-sm border border-border-strong bg-background px-1.5 type-hint normal-case tracking-normal text-foreground outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-agent"
      />
    </form>,
    document.body,
  );
}
