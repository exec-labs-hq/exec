import { useId, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph, ChevronRightGlyph } from '../../../../components/icons/index.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import type { PullRequest } from '../../../../platform/tauri/git/pull-request-types.js';
import { cardClass } from './SourceControlControls.js';
import { formatMergeableState, formatReviewDecision } from '../model/format.js';
import { ProviderLink, usePullRequestProvider } from './PullRequestProvider.js';

export function PullRequestMetadata({ pr }: { pr: PullRequest }): React.JSX.Element {
  const { capabilities } = usePullRequestProvider();
  const [description, setDescription] = useState(false);
  const id = useId();
  const status = pr.isDraft ? 'Draft' : pr.state === 'OPEN' ? 'Open' : pr.state === 'MERGED' ? 'Merged' : 'Closed';
  return (
    <section className={`${cardClass} px-2.5 py-2`}>
      <h2 className="mb-1.5 type-caption font-semibold leading-snug text-foreground">
        <ProviderLink
          url={pr.url}
          className="text-foreground no-underline transition-colors duration-(--duration-fast) hover:text-primary hover:underline"
        >
          {pr.title}
        </ProviderLink>
      </h2>
      <div className="flex flex-wrap items-center gap-2">
        <SemanticToken
          label={status}
          tone={pr.isDraft ? 'warning' : pr.state === 'OPEN' ? 'active' : pr.state === 'MERGED' ? 'success' : 'neutral'}
          size="sm"
        />
        <span
          className="min-w-0 truncate font-mono type-micro text-muted-foreground"
          title={`${pr.headRefName} → ${pr.baseRefName}`}
        >
          {pr.headRefName} → {pr.baseRefName}
        </span>
      </div>
      {(capabilities.reviews || capabilities.merge) && (
        <p className="mt-1.5 type-micro text-muted-foreground">
          {formatReviewDecision(pr.reviewDecision)} · {formatMergeableState(pr.mergeable)}
        </p>
      )}
      {pr.body && (
        <>
          <button
            type="button"
            aria-expanded={description}
            aria-controls={id}
            onClick={() => setDescription((value) => !value)}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded-sm py-0.5 text-xs text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:underline"
          >
            <Icon icon={description ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
            <span>Description</span>
          </button>
          <div
            id={id}
            hidden={!description}
            className="mt-1 rounded-sm border border-border/60 bg-card/50 p-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap break-words"
          >
            {pr.body}
          </div>
        </>
      )}
    </section>
  );
}
