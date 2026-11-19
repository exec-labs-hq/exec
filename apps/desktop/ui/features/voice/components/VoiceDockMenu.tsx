import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';

const EDGE = 8;
const WIDTH = 240;

/** Dock menus escape the sidebar's clipping boundary and stay inside their own viewport. */
export function VoiceDockMenu({ anchor, onClose, children }: {
  anchor: RefObject<HTMLDivElement | null>;
  onClose: () => void;
  children: ReactNode;
}): React.JSX.Element | null {
  const menu = useRef<HTMLDivElement>(null);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const doc = anchor.current?.ownerDocument;
  useLayoutEffect(() => {
    const target = anchor.current;
    const panel = menu.current;
    const view = target?.ownerDocument.defaultView;
    if (!target || !panel || !view) return;
    const measure = () => {
      const rect = target.getBoundingClientRect();
      const height = panel.getBoundingClientRect().height;
      const width = Math.min(WIDTH, Math.max(0, view.innerWidth - EDGE * 2));
      const above = rect.top - height - EDGE;
      const wantedTop = above >= EDGE ? above : rect.bottom + EDGE;
      const next = { left: Math.max(EDGE, Math.min(rect.left, view.innerWidth - width - EDGE)),
        top: Math.max(EDGE, Math.min(wantedTop, view.innerHeight - height - EDGE)), width,
        maxHeight: Math.max(0, view.innerHeight - EDGE * 2) };
      setPosition(current => current?.left === next.left && current.top === next.top
        && current.width === next.width && current.maxHeight === next.maxHeight ? current : next);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(panel);
    view.addEventListener('resize', measure);
    view.addEventListener('scroll', measure, true);
    return () => { observer?.disconnect(); view.removeEventListener('resize', measure); view.removeEventListener('scroll', measure, true); };
  }, [anchor, children]);
  useEffect(() => {
    if (!doc) return;
    const pointer = (event: PointerEvent) => {
      const path = event.composedPath();
      if (anchor.current && path.includes(anchor.current)) return;
      if (menu.current && path.includes(menu.current)) return;
      latestClose.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      const trigger = anchor.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]');
      latestClose.current(); trigger?.focus();
    };
    doc.addEventListener('pointerdown', pointer);
    doc.addEventListener('keydown', key);
    return () => { doc.removeEventListener('pointerdown', pointer); doc.removeEventListener('keydown', key); };
  }, [anchor, doc]);
  return doc ? createPortal(<div ref={menu} data-testid="voice-huddle-menu" className="menu-pop quiet-scrollbar fixed z-40 flex overflow-y-auto"
    style={{ ...position, visibility: position ? 'visible' : 'hidden' }}>{children}</div>, doc.body) : null;
}
