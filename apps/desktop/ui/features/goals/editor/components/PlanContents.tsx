/** Final Plan editor contents presentation.
 * The plan's sections, as a list you can click.
 *
 * This replaced a standalone outline lane. Navigation belongs beside the facts,
 * the checklist, and the discussion, not in a third column that took 240px of
 * document width to show a handful of short strings.
 *
 * One rule governs the interaction: a row moves the viewport, never the caret.
 * Someone clicking through sections is reading. Dropping them into edit mode
 * with a caret parked in a heading would be a side effect they did not ask for
 * and would not notice until they typed.
 */
import type { CanvasHeading } from '../../../workspace/documents/canvas/public.js';
import { PlanRailEmpty } from '../../inspector/PlanRailGroup.js';

/**
 * Headings deeper than this are not listed.
 *
 * A rail is a way back to a section, not a book index. Past three levels the
 * indent runs out of width and the list stops being scannable.
 */
const MAX_LEVEL = 3;

/** Indent per level. The first level sits flush. */
const INDENT_PX = 12;

export function PlanContents({
  headings,
  activeAddress,
  onSelect,
}: {
  headings: readonly CanvasHeading[];
  /** Address of the section currently being read, from the canvas scroll-spy. */
  activeAddress: string | null;
  onSelect: (address: string) => void;
}): React.JSX.Element {
  const visible = headings.filter((heading) => heading.level <= MAX_LEVEL && heading.text);
  if (visible.length === 0) {
    return <PlanRailEmpty>Add headings to navigate this plan.</PlanRailEmpty>;
  }

  // A document that opens with a single H1 title, then uses H2 for its real
  // sections, should not indent every section under the title. Levels are
  // therefore normalised against the shallowest heading present.
  const base = Math.min(...visible.map((heading) => heading.level));

  return (
    <nav aria-label="Contents" className="-mx-1 flex flex-col">
      {visible.map((heading) => {
        const isActive = heading.address === activeAddress;
        return (
          <button
            key={heading.address}
            type="button"
            onClick={() => onSelect(heading.address)}
            aria-current={isActive ? "true" : undefined}
            title={heading.text}
            style={{ paddingLeft: 8 + (heading.level - base) * INDENT_PX }}
            className={
              "relative flex h-7 items-center rounded-compact-control pr-2 text-left type-caption transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 "
              + (isActive
                ? "text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground")
            }
          >
            {/* The active marker is a bar rather than a filled row: the rail
                already has enough surfaces, and a bar reads at a glance. */}
            <span
              aria-hidden="true"
              className={
                "absolute left-0 top-1 bottom-1 w-0.5 rounded-pill transition-opacity duration-(--duration-fast) "
                + (isActive ? "bg-primary opacity-100" : "opacity-0")
              }
            />
            <span className="min-w-0 flex-1 truncate">{heading.text}</span>
          </button>
        );
      })}
    </nav>
  );
}
