import type { CanvasHeading } from '../../canvas/public.js';

export interface MarkdownOutlineProps {
  headings: readonly CanvasHeading[];
  /** Address of the heading the reader is at, or null above the first one. */
  activeAddress: string | null;
  onSelect: (address: string) => void;
}

/** Fewer than this and a document has no shape worth a map. */
const MIN_HEADINGS = 2;
const INDENT_PX = 10;

/**
 * "On this page": the headings of a document as a quiet list beside it, with the reader's place
 * marked. It exists for windows wide enough that a reading column leaves room, and renders nothing
 * for a document too short to need one.
 */
export function MarkdownOutline({ headings, activeAddress, onSelect }: MarkdownOutlineProps): React.JSX.Element | null {
  if (headings.length < MIN_HEADINGS) return null;
  const top = Math.min(...headings.map((heading) => heading.level));
  return (
    <nav aria-label="On this page" className="flex flex-col gap-0.5">
      <p className="mb-1.5 px-2 type-hint uppercase tracking-wide text-muted-foreground">On this page</p>
      {headings.map((heading) => {
        const active = heading.address === activeAddress;
        return (
          <button
            key={heading.address}
            type="button"
            aria-current={active ? 'location' : undefined}
            onClick={() => onSelect(heading.address)}
            style={{ paddingLeft: 8 + (heading.level - top) * INDENT_PX }}
            className={
              'min-w-0 truncate rounded-sm border-l-2 py-1 pr-2 text-left type-caption outline-none ' +
              'transition-colors duration-(--duration-fast) interactive-surface focus-visible:bg-accent ' +
              (active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')
            }
          >
            {heading.text}
          </button>
        );
      })}
    </nav>
  );
}
