import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

/** A body-level title field keeps the tablist composed solely of tabs. */
export function WorkspaceTabTitleEditor({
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
        className="h-6 min-w-0 flex-1 rounded-sm border border-border-strong bg-background px-1.5 type-hint normal-case tracking-normal text-foreground outline-none focus-visible:border-border-strong focus-visible:outline-none"
      />
    </form>,
    document.body,
  );
}
