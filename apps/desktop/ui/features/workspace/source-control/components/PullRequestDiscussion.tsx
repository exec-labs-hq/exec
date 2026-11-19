import { useState } from 'react';
import type {
  PrCollection,
  PrPageInfo,
  PullRequest,
  PullRequestAction,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { SemanticToken } from '../../../../components/SemanticToken.js';
import { sentenceCase } from '../model/format.js';
import { DiscussionComment } from './DiscussionComment.js';
import { PanelDisclosure } from './PanelDisclosure.js';
import { CommentComposer, ReviewComposer } from './PullRequestForms.js';
import { LoadMore } from './PullRequestPagination.js';
import type { PrAccordionSection } from './PullRequestPane.js';
import { usePullRequestProvider } from './PullRequestProvider.js';
import { PullRequestThread } from './PullRequestThread.js';
import { Action } from './SourceControlControls.js';

export { ProviderLink } from './PullRequestProvider.js';
export { LoadMore } from './PullRequestPagination.js';

export function PullRequestDiscussion({
  pr,
  busy,
  activeSection,
  onToggleSection,
  run,
  loadMore,
  onOpenPath,
}: {
  pr: PullRequest;
  busy: boolean;
  activeSection: PrAccordionSection | null;
  onToggleSection: (id: PrAccordionSection) => void;
  run: (action: PullRequestAction) => Promise<boolean>;
  loadMore: (collection: PrCollection, page: PrPageInfo, threadId?: string) => Promise<void>;
  onOpenPath?: (path: string, line?: number) => void;
}): React.JSX.Element {
  const { capabilities } = usePullRequestProvider();
  const [showResolved, setShowResolved] = useState(false);
  const threads = pr.threads.filter((thread) => showResolved || !thread.isResolved);
  const commentCount = `${pr.comments.length}${pr.pageInfo.comments.hasNextPage ? '+' : ''}`;
  const threadCount = `${pr.threads.length}${pr.pageInfo.threads.hasNextPage ? '+' : ''}`;
  const reviewCount = `${pr.reviews.length}${pr.pageInfo.reviews.hasNextPage ? '+' : ''}`;
  const canWriteReview = capabilities.review !== false && pr.state === 'OPEN';
  const hasReviews = pr.reviews.length > 0 || pr.pageInfo.reviews.hasNextPage;

  return (
    <>
      {capabilities.comments && (
        <PanelDisclosure
          title="Conversation"
          open={activeSection === 'conversation'}
          onToggle={() => onToggleSection('conversation')}
          description={commentCount}
        >
          {pr.comments.length > 0 ? (
            <div className="divide-rows">
              {pr.comments.map((comment) => (
                <DiscussionComment key={comment.id} comment={comment} />
              ))}
            </div>
          ) : (
            <p className="py-1.5 text-xs text-muted-foreground">No comments yet.</p>
          )}
          <LoadMore
            page={pr.pageInfo.comments}
            busy={busy}
            onLoad={() => void loadMore('comments', pr.pageInfo.comments)}
          />
          {capabilities.comment !== false && (
            <div className="pt-2">
              <CommentComposer busy={busy} onSubmit={(body) => run({ kind: 'comment', number: pr.number, body })} />
            </div>
          )}
        </PanelDisclosure>
      )}
      {capabilities.threads && (pr.threads.length > 0 || pr.pageInfo.threads.hasNextPage) && (
        <PanelDisclosure
          title="Code discussions"
          open={activeSection === 'threads'}
          onToggle={() => onToggleSection('threads')}
          description={threadCount}
        >
          <div className="mb-2 flex justify-end">
            <Action aria-pressed={showResolved} onClick={() => setShowResolved((value) => !value)}>
              {showResolved ? 'Hide resolved' : 'Show resolved'}
            </Action>
          </div>
          {!threads.length && (
            <p className="py-1.5 text-xs text-muted-foreground">
              No {showResolved ? '' : 'unresolved '}code discussions on this page.
            </p>
          )}
          {threads.map((thread) => (
            <PullRequestThread
              key={thread.id}
              thread={thread}
              number={pr.number}
              busy={busy}
              run={run}
              loadMore={loadMore}
              onOpenPath={onOpenPath}
            />
          ))}
          <LoadMore
            page={pr.pageInfo.threads}
            busy={busy}
            onLoad={() => void loadMore('threads', pr.pageInfo.threads)}
          />
        </PanelDisclosure>
      )}
      {capabilities.reviews && (hasReviews || canWriteReview) && (
        <PanelDisclosure
          title={hasReviews ? 'Reviews' : 'Write a review'}
          open={activeSection === 'reviews'}
          onToggle={() => onToggleSection('reviews')}
          description={hasReviews ? reviewCount : undefined}
        >
          {hasReviews && (
            <div className="flex flex-col gap-2">
              {pr.reviews.map((review) => (
                <article
                  key={review.id}
                  className="rounded-card border border-border bg-card p-2.5 shadow-inset-hairline"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border bg-muted type-micro font-semibold text-muted-foreground"
                      >
                        {review.author.slice(0, 1).toUpperCase() || '?'}
                      </span>
                      <span className="truncate text-xs font-medium text-foreground">{review.author}</span>
                    </div>
                    <SemanticToken
                      label={sentenceCase(review.state) || 'Reviewed'}
                      tone={
                        review.state === 'APPROVED'
                          ? 'success'
                          : review.state === 'CHANGES_REQUESTED'
                            ? 'warning'
                            : 'neutral'
                      }
                      size="sm"
                    />
                  </div>
                  {review.body && (
                    <p className="mt-2 whitespace-pre-wrap break-words type-caption text-foreground/90">
                      {review.body}
                    </p>
                  )}
                </article>
              ))}
            </div>
          )}
          <LoadMore
            page={pr.pageInfo.reviews}
            busy={busy}
            onLoad={() => void loadMore('reviews', pr.pageInfo.reviews)}
          />
          {canWriteReview &&
            (hasReviews ? (
              <div className="mt-2.5">
                <PanelDisclosure title="Write a review" nested>
                  <ReviewComposer pr={pr} busy={busy} run={run} />
                </PanelDisclosure>
              </div>
            ) : (
              <ReviewComposer pr={pr} busy={busy} run={run} />
            ))}
        </PanelDisclosure>
      )}
    </>
  );
}
