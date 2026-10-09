import { useId, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { Token } from '@astryxdesign/core/Token';
import { ChevronDownGlyph } from '../../../components/icons/index.js';

export interface LowConfidenceSectionProps {
  /** Loaded low confidence suggestions; a lower bound while `incomplete`. */
  count: number;
  incomplete: boolean;
  children: React.ReactNode;
}

/**
 * Suggestions from smooth sessions, kept one click away so the queue stays focused.
 * One card in the same frame as every other group: the toggle is its first row and
 * the lessons are more rows of it, so open and closed read as the same object.
 */
export function LowConfidenceSection({ count, incomplete, children }: LowConfidenceSectionProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <section>
      <div className="overflow-hidden rounded-card border border-border bg-card/60 shadow-inset-hairline divide-y divide-border">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((current) => !current)}
          className="group flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-(--duration-fast) hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="type-caption font-medium text-foreground">Low</span>
            <span className="type-hint normal-case tracking-normal text-muted-foreground">
              From smooth sessions with no correction from you. Worth a look if they would help next time.
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <Token size="sm" color="gray" label={`${count}${incomplete ? '+' : ''}`} />
            <span
              aria-hidden="true"
              className={`text-muted-foreground transition-transform duration-(--duration-fast) group-hover:text-foreground ${open ? 'rotate-0' : '-rotate-90'}`}
            >
              <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
            </span>
          </span>
        </button>
        {open ? <div id={panelId} className="divide-y divide-border">{children}</div> : null}
      </div>
    </section>
  );
}
