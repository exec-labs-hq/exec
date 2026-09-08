/**
 * Find, over a document.
 *
 * It floats over the top of the page area rather than pushing it down, because
 * opening find must not move the thing a person is reading. Everything else here
 * follows from that one rule: it is compact, it overlays, and it never changes
 * the document's layout.
 */
import { useEffect, useRef } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';

export function DocumentFindBar({
  query,
  onQueryChange,
  hitCount,
  activeHit,
  searching,
  onStep,
  onClose,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  hitCount: number;
  activeHit: number;
  searching: boolean;
  onStep: (direction: 1 | -1) => void;
  onClose: () => void;
}): React.JSX.Element {
  const inputRef = useRef<HTMLInputElement>(null);

  // Opening find and then having to click the field would make the keyboard
  // shortcut pointless.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const status = searching
    ? 'Searching'
    : query.trim().length === 0
      ? ''
      : hitCount === 0
        ? 'No results'
        : `${activeHit + 1} of ${hitCount}`;

  return (
    <div className="absolute right-4 top-3 z-10 flex items-center gap-1 rounded-card border border-border bg-background px-1.5 py-1 shadow-floating">
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onClose();
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            onStep(event.shiftKey ? -1 : 1);
          }
        }}
        placeholder="Find"
        aria-label="Find in document"
        className="h-7 w-44 bg-transparent px-2 type-caption text-foreground outline-none placeholder:text-muted-foreground"
      />

      {/*
        Announced politely so a screen reader hears the result count change
        without the announcement interrupting what someone is typing.
      */}
      <span
        role="status"
        aria-live="polite"
        className="min-w-16 shrink-0 text-center type-caption tabular-nums text-muted-foreground"
      >
        {status}
      </span>

      <FindButton label="Previous result" onClick={() => onStep(-1)} disabled={hitCount === 0}>
        <ChevronUp size={14} strokeWidth={1.5} aria-hidden />
      </FindButton>
      <FindButton label="Next result" onClick={() => onStep(1)} disabled={hitCount === 0}>
        <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
      </FindButton>
      <FindButton label="Close find" onClick={onClose}>
        <X size={14} strokeWidth={1.5} aria-hidden />
      </FindButton>
    </div>
  );
}

function FindButton({
  label,
  onClick,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="grid size-6 shrink-0 place-items-center rounded-compact-control text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring"
    >
      {children}
    </button>
  );
}
