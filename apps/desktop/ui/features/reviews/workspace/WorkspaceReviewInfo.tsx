import { Icon } from '@astryxdesign/core/Icon';
import { InfoGlyph } from '../../../components/icons/index.js';
import { reviewerCountSentence } from '../model/reviewer-selection.js';

/** Compact disclosure of what one review shares and where it is configured. */
export function WorkspaceReviewInfo({ reviewerCount, hasUnsavedBuffers, onOpenSettings }: {
  reviewerCount: number;
  hasUnsavedBuffers: boolean;
  onOpenSettings: () => void;
}): React.JSX.Element {
  return <div className="group relative inline-flex">
    <button type="button" aria-label="About AI review" className="grid h-5 w-5 place-items-center rounded-compact-control text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"><Icon icon={InfoGlyph} size="xsm" color="inherit" /></button>
    <div role="note" className="pointer-events-none absolute right-0 top-[calc(100%+6px)] z-40 w-56 rounded-card border border-border-strong bg-card p-2.5 opacity-0 transition-opacity duration-(--duration-fast) group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100">
      <p className="type-micro leading-[1.5] text-muted-foreground">{reviewerCountSentence(reviewerCount)}</p>
      <p className="mt-1 type-micro leading-[1.5] text-muted-foreground">Saved changes are sent to the reviewers you choose.{hasUnsavedBuffers && ' Only saved worktree changes are reviewed.'}</p>
      <button type="button" onClick={onOpenSettings} className="mt-1.5 type-micro font-medium text-foreground underline-offset-2 transition-colors duration-(--duration-fast) hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">Manage provider approvals</button>
    </div>
  </div>;
}
