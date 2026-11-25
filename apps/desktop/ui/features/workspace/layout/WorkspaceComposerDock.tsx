import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { EditorChatHeader, EditorChatLauncher } from './EditorChatHeader.js';
import './editor-chat.css';
import { registerComposerDropZone } from '../../../platform/tauri/drop-zones.js';
import { isToastInteraction } from '../../../components/toast.js';

type EditorChatMode = 'default' | 'focused' | 'closed';

export interface EditorChatDock {
  projectId: string;
  title: string;
  synced?: boolean;
  synchronize?: () => void;
  renderTranscript?: () => ReactNode;
  bot?: { name: string; appearance?: string; onReturn: () => void };
}

export interface WorkspaceComposerDockProps {
  active: boolean;
  dockRef: RefObject<HTMLDivElement | null>;
  dockInsets: { left: number; right: number } | null;
  taskOrNoThread: boolean;
  hasDocument: boolean;
  editorChat?: EditorChatDock;
  taskTranscript?: ReactNode;
  editorChatFocusRequest?: number;
  renderTaskSurface: () => ReactNode;
  renderDocumentSurface: () => ReactNode;
  renderConversationSurface: () => ReactNode;
  /** Task-owned geometry: the dock hides (still mounted) or clears a right-hand panel. */
  presentation?: { hidden?: boolean; rightInset?: number };
}

/** Owns the one docked composer anchor; lazy slots keep inactive modes unmounted. */
export function WorkspaceComposerDock({
  active, dockRef, dockInsets, taskOrNoThread, hasDocument,
  renderTaskSurface, renderDocumentSurface, renderConversationSurface,
  presentation, editorChat, taskTranscript, editorChatFocusRequest,
}: WorkspaceComposerDockProps): React.JSX.Element | null {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const zoneRef = useRef<HTMLDivElement | null>(null);
  const launcher = useRef<HTMLButtonElement | null>(null);
  const hasTaskTranscript = taskTranscript != null;
  const setPanelRef = useCallback((element: HTMLDivElement | null) => {
    panelRef.current = element;
    if (!hasTaskTranscript) dockRef.current = element;
  }, [dockRef, hasTaskTranscript]);
  const dialogId = useId();
  const titleId = useId();
  const project = active ? editorChat?.projectId ?? null : null;
  const [chat, setChat] = useState<{ project: string | null; mode: EditorChatMode }>({ project, mode: 'default' });
  if (chat.project !== project) setChat({ project, mode: 'default' });
  const open = project !== null && (chat.project !== project || chat.mode !== 'closed');
  const previousFocus = useRef(editorChatFocusRequest);
  const synchronize = editorChat?.synchronize;
  const synced = editorChat?.synced;
  const synchronizedOnEntry = useRef<string | null>(null);
  const dropZoneActive = active && (editorChat ? open : presentation?.hidden !== true && dockInsets !== null);
  useEffect(() => {
    if (!dropZoneActive || !zoneRef.current) return;
    return registerComposerDropZone(zoneRef.current);
  }, [dropZoneActive]);
  useEffect(() => {
    if (!project) {
      synchronizedOnEntry.current = null;
    } else if (open && synchronize && synchronizedOnEntry.current !== project) {
      synchronizedOnEntry.current = project;
      if (!synced) synchronize();
    }
  }, [open, project, synced, synchronize]);
  useEffect(() => {
    if (previousFocus.current === editorChatFocusRequest) return;
    previousFocus.current = editorChatFocusRequest;
    if (!editorChatFocusRequest || !project) return;
    synchronize?.();
    setChat({ project, mode: 'focused' });
  }, [editorChatFocusRequest, project, synchronize]);
  useEffect(() => {
    if (!open || chat.mode !== 'focused') return;
    const focusTarget = zoneRef.current?.querySelector('textarea') ?? panelRef.current;
    focusTarget?.focus();
  }, [open, chat]);
  useEffect(() => {
    const dock = panelRef.current;
    if (!open || !dock) return;
    const document = dock.ownerDocument;
    const dismissOutside = (event: MouseEvent): void => {
      const path = event.composedPath();
      if (path.includes(dock) || (launcher.current && path.includes(launcher.current)) || isToastInteraction(event)) return;
      // Leave focus and event handling to the editor control the user pressed.
      setChat({ project, mode: 'closed' });
    };
    const dismissOnKeyboardClick = (event: MouseEvent): void => {
      if (event.detail === 0) dismissOutside(event);
    };
    document.addEventListener('pointerdown', dismissOutside, true);
    document.addEventListener('click', dismissOnKeyboardClick, true);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside, true);
      document.removeEventListener('click', dismissOnKeyboardClick, true);
    };
  }, [open, project]);
  const close = () => {
    setChat({ project, mode: 'closed' });
    launcher.current?.focus();
  };

  if (!active && !hasTaskTranscript) return null;

  const normalHidden = !active || dockInsets === null || presentation?.hidden === true;
  const normalClass = 'pointer-events-none absolute bottom-0 z-20 flex min-w-0 flex-col items-center px-4 sm:px-6';
  const normalStyle = dockInsets ? { left: dockInsets.left, right: dockInsets.right + (presentation?.rightInset ?? 0) } : undefined;
  const surface = taskOrNoThread
    ? renderTaskSurface()
    : hasDocument
      ? renderDocumentSurface()
      : renderConversationSurface();

  const composer = (
    <div
      key="composer"
      ref={zoneRef}
      className={editorChat ? 'relative shrink-0 px-3 pb-3 pt-2' :
        'pointer-events-auto mx-auto flex w-full min-w-0 max-w-[760px] flex-col items-center'}
    >
      {surface}
    </div>
  );

  return (
    <>
      {editorChat && active && (
        <EditorChatLauncher ref={launcher} bot={editorChat.bot} open={open} dialogId={dialogId}
          onClick={() => {
            if (open) close();
            else { synchronize?.(); setChat({ project, mode: 'focused' }); }
          }} />
      )}
      <div
        ref={setPanelRef}
        id={editorChat ? dialogId : undefined}
        role={editorChat ? 'dialog' : undefined}
        data-local-overlay-root={editorChat ? true : undefined}
        aria-labelledby={editorChat ? titleId : undefined}
        tabIndex={editorChat ? -1 : undefined}
        hidden={editorChat ? !open : !hasTaskTranscript && normalHidden}
        style={!editorChat && !hasTaskTranscript ? normalStyle : undefined}
        className={editorChat
          // Reserve room above the panel for the tabs, editor title, and transport.
          ? 'absolute right-4 bottom-15 z-30 flex h-[min(35rem,calc(100%-12rem))] w-[min(27rem,calc(100%-2rem))] min-w-0 flex-col rounded-card border border-border-strong bg-floating-panel shadow-floating'
          : hasTaskTranscript ? 'contents' : normalClass}
        onKeyDown={editorChat ? (event) => {
          if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
          const panel = event.currentTarget;
          const target = event.target instanceof Element ? event.target : null;
          const nestedOverlay = target?.closest('[role="dialog"], [role="menu"], [role="listbox"], [data-state="open"]:not([role="tooltip"])');
          if (nestedOverlay && nestedOverlay !== panel) return;
          if (panel.querySelector('[role="dialog"], [role="menu"], [role="listbox"], [data-state="open"]:not([role="tooltip"]), [aria-haspopup][aria-expanded="true"]')) return;
          event.stopPropagation();
          close();
        } : undefined}
      >
        {editorChat && open && (
          <EditorChatHeader key="editor-chat-header" editorChat={editorChat} titleId={titleId} close={close} />
        )}
        {(hasTaskTranscript || (editorChat && open)) && (
          <div key="editor-chat-transcript"
            className={editorChat ? 'editor-chat-transcript relative min-h-0 flex-1 overflow-hidden' : 'relative min-h-0 min-w-0 flex-1'}>
            {hasTaskTranscript ? taskTranscript : editorChat?.renderTranscript?.()}
          </div>
        )}
        {hasTaskTranscript ? (
          <div key="composer-anchor" ref={dockRef}
            hidden={!editorChat && normalHidden}
            style={!editorChat ? normalStyle : undefined}
            className={editorChat ? 'contents' : normalClass}>
            {composer}
          </div>
        ) : composer}
      </div>
    </>
  );
}
