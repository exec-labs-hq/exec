import { useState } from 'react';

import { Icon } from '@astryxdesign/core/Icon';

import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../../components/icons/index.js';
import { ReviewBody, parseReviewBody, severityLabel, severityTone } from '../../../../reviews/public.js';
import type { PlanComment } from '../../../model/contracts.js';

/** One immutable AI finding, disclosed only when a person asks to read its full evidence. */
export function PlanReviewFindingRow({
  canDraft,
  comment,
  onDraftFix,
}: {
  comment: PlanComment;
  canDraft: boolean;
  onDraftFix: () => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const severity = comment.severity ?? 'low';
  const parts = parseReviewBody(comment.body);
  const headline = parts[0]?.text || comment.body.trim();

  return (
    <article className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
        className="flex w-full min-w-0 items-start gap-1.5 rounded-sm px-1 py-1 text-left transition-colors duration-(--duration-fast) hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
      >
        <span
          aria-hidden="true"
          className={`mt-[3px] h-3 w-0.5 shrink-0 rounded-pill bg-current ${severityTone(severity)}`}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate type-caption leading-[1.45] text-foreground">{headline}</span>
          <span className="mt-0.5 block truncate type-micro text-muted-foreground">
            {severityLabel(severity)} · {comment.anchorSection || 'Plan'}
          </span>
        </span>
        <span className="mt-[1px] shrink-0 text-muted-foreground">
          <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </button>
      {expanded && <div className="pb-1.5 pl-[14px] pr-1"><ReviewBody body={comment.body} /></div>}
      {expanded && (
        <div className="flex justify-end pb-1.5 pr-1">
          <button
            type="button"
            disabled={!canDraft}
            onClick={onDraftFix}
            className="type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            Draft fix
          </button>
        </div>
      )}
    </article>
  );
}
