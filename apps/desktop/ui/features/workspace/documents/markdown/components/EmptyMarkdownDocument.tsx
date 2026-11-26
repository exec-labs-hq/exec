import { EmptyStateCard } from '../../../../../components/EmptyStateCard.js';
import { DocumentGlyph } from '../../../../../components/icons/index.js';

const editButtonClass = 'h-8 cursor-pointer rounded-sm border border-border bg-muted px-4 type-caption font-medium text-foreground outline-none '
  + 'transition-colors duration-(--duration-fast) ease-standard interactive-surface hover:border-border-strong hover:text-foreground '
  + 'focus-visible:ring-2 focus-visible:ring-ring';

/** A blank document fills the reading surface; its one next step, Edit, sits inside the card. */
export function EmptyMarkdownDocument({ onEdit }: { onEdit: () => void }) {
  return <div className="flex min-h-full flex-1 flex-col pb-4">
    <EmptyStateCard
      variant="hero"
      icon={DocumentGlyph}
      title="This document is empty"
      description="Choose Edit to write it, or ask an agent below."
      action={<button type="button" onClick={onEdit} className={editButtonClass}>Edit</button>}
      className="flex-1"
    />
  </div>;
}
