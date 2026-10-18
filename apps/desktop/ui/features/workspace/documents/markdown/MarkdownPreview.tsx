import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';

import { HEADING_SCROLL_OFFSET, type CanvasStructure } from '../canvas/public.js';
import { renderMarkdown } from './components/MarkdownRenderer.js';
import { markdownStructure } from './model/markdown.js';

const MarkdownLinkContext = createContext<((href: string) => void) | undefined>(undefined);

/** Provides the built-in browser link opener to all descendant `MarkdownPreview` surfaces. */
export const MarkdownLinkProvider = MarkdownLinkContext.Provider;

/** Provides outline navigation without changing reader focus or selection. */
export interface PreviewApi {
  scrollToHeading: (address: string) => boolean;
}

export interface MarkdownPreviewProps {
  content: string;
  apiRef?: { current: PreviewApi | null };
  onStructureChange?: (structure: CanvasStructure) => void;
  onActiveHeadingChange?: (address: string | null) => void;
  /** Extra classes on the article, e.g. `exec-doc-compact` for inline use. */
  className?: string;
  /** Where web links open; without it they open in the system browser. */
  onOpenLink?: (href: string) => void;
  /** Optional document mutation callback for inline interactive blocks. */
  onChange?: (content: string) => void;
}

/** Renders untrusted Markdown as React elements with editor-compatible section addresses. */
export function MarkdownPreview({
  content,
  apiRef,
  onStructureChange,
  onActiveHeadingChange,
  className,
  onOpenLink,
  onChange,
}: MarkdownPreviewProps): React.JSX.Element {
  const hostRef = useRef<HTMLElement | null>(null);
  const inheritedOpenLink = useContext(MarkdownLinkContext);
  const resolvedOpenLink = onOpenLink ?? inheritedOpenLink;
  const structure = useMemo(() => markdownStructure(content), [content]);
  const body = useMemo(
    () => renderMarkdown(content, structure.headings, resolvedOpenLink, onChange),
    [content, structure, resolvedOpenLink, onChange],
  );

  useEffect(() => onStructureChange?.(structure), [onStructureChange, structure]);

  const scrollToHeading = useCallback((address: string): boolean => {
    const host = hostRef.current;
    const target = host?.querySelector(`[data-address="${CSS.escape(address)}"]`);
    if (!host || !target) return false;
    const scroller = scrollParentOf(host);
    const delta = target.getBoundingClientRect().top
      - scroller.getBoundingClientRect().top
      - HEADING_SCROLL_OFFSET;
    scroller.scrollBy({
      top: delta,
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    });
    return true;
  }, []);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = { scrollToHeading };
    return () => { apiRef.current = null; };
  }, [apiRef, scrollToHeading]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !onActiveHeadingChange) return;
    const scroller = scrollParentOf(host);
    let frame = 0;
    let last: string | null = null;
    const measure = (): void => {
      frame = 0;
      const line = scroller.getBoundingClientRect().top + HEADING_SCROLL_OFFSET;
      let current: string | null = null;
      for (const element of host.querySelectorAll<HTMLElement>('[data-address]')) {
        if (element.getBoundingClientRect().top > line) break;
        current = element.dataset.address ?? null;
      }
      if (current === last) return;
      last = current;
      onActiveHeadingChange(current);
    };
    const onScroll = (): void => {
      if (frame) return;
      frame = window.requestAnimationFrame(measure);
    };
    measure();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      window.cancelAnimationFrame(frame);
    };
  }, [content, onActiveHeadingChange]);

  return <article ref={hostRef} className={className ? `exec-doc ${className}` : 'exec-doc'} aria-label="Document preview">{body}</article>;
}

function scrollParentOf(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY;
    if (overflow === 'auto' || overflow === 'scroll') return node;
  }
  return (document.scrollingElement as HTMLElement | null) ?? document.body;
}
