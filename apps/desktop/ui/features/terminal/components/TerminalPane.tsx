import './TerminalPane.css';

import { useLayoutEffect, useRef, type CSSProperties } from 'react';

import type { TerminalLaunch } from '../runtime/session-owner/contracts.js';
import {
  clearTerminalLinkHandler,
  dockTerminalView,
  fitTerminalView,
  isTauriTerminalRuntime,
  setTerminalLinkHandler,
  terminalOwner,
  terminalTheme,
  terminalViewRecord,
} from '../runtime/terminalRuntime.js';

export interface TerminalPaneProps {
  slotId: string;
  threadId: string;
  cwd: string;
  active?: boolean;
  bottomGutter?: string;
  launch?: TerminalLaunch;
  onEscapeFocus?: () => void;
  onOpenBrowserUrl?: (url: string) => void;
}

/** Imperatively docks the worktree-local xterm view before WebKit paints. */
export function TerminalPane({
  slotId,
  threadId,
  cwd,
  active = true,
  bottomGutter = '0px',
  launch,
  onEscapeFocus,
  onOpenBrowserUrl,
}: TerminalPaneProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const escapeRef = useRef(onEscapeFocus);
  escapeRef.current = onEscapeFocus;
  const shellStyle = { '--exec-terminal-bottom-gutter': bottomGutter } as CSSProperties;

  useLayoutEffect(() => {
    if (!isTauriTerminalRuntime || !containerRef.current) return;
    const container = containerRef.current;
    const record = terminalViewRecord(threadId, slotId);
    terminalOwner.retain(threadId, slotId, cwd, launch);
    terminalOwner.setDataHandler(threadId, slotId, cwd, (data) => record.term.write(data), launch);
    record.term.options.theme = terminalTheme();
    dockTerminalView(record, container);
    record.term.attachCustomKeyEventHandler((event) => {
      if (event.type === 'keydown' && event.key === 'F6' && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        escapeRef.current?.();
        return false;
      }
      return true;
    });
    const themeObserver = new MutationObserver(() => { record.term.options.theme = terminalTheme(); });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    if (active) void terminalOwner.reveal(threadId, slotId, cwd, launch);
    const observer = new ResizeObserver(() => { if (active) fitTerminalView(record, container); });
    observer.observe(container);
    return () => {
      observer.disconnect();
      themeObserver.disconnect();
      terminalOwner.release(threadId, slotId);
    };
  }, [slotId, threadId]);

  useLayoutEffect(() => {
    if (!active || !isTauriTerminalRuntime || !containerRef.current) return;
    const record = terminalViewRecord(threadId, slotId);
    requestAnimationFrame(() => {
      if (!containerRef.current) return;
      fitTerminalView(record, containerRef.current);
      record.term.focus();
      void terminalOwner.reveal(threadId, slotId, cwd, launch);
    });
  }, [active, slotId, threadId]);

  useLayoutEffect(() => {
    if (!isTauriTerminalRuntime) return;
    if (onOpenBrowserUrl) {
      setTerminalLinkHandler(threadId, slotId, onOpenBrowserUrl);
    } else {
      clearTerminalLinkHandler(threadId, slotId);
    }
    return () => {
      clearTerminalLinkHandler(threadId, slotId);
    };
  }, [onOpenBrowserUrl, slotId, threadId]);

  if (!isTauriTerminalRuntime) {
    return <div data-terminal-pane={slotId} className="flex h-full items-start bg-background px-4 py-3 font-mono text-[12.5px] leading-relaxed">Terminal</div>;
  }
  return <div data-terminal-pane={slotId} className="exec-terminal-shell h-full w-full overflow-hidden" style={shellStyle}><div ref={containerRef} className="h-full w-full overflow-hidden" /></div>;
}
