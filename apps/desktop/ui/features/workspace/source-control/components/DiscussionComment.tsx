import type { PrComment } from '../../../../platform/tauri/git/pull-request-types.js';
import { ProviderLink } from './PullRequestProvider.js';

export function DiscussionComment({ comment }: { comment: PrComment }): React.JSX.Element {
  return (
    <article className="flex gap-2.5 py-2.5">
      <span
        aria-hidden="true"
        className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-border bg-muted type-micro font-semibold text-muted-foreground"
      >
        {comment.author.slice(0, 1).toUpperCase() || '?'}
      </span>
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{comment.author}</span>
          <ProviderLink
            url={comment.url}
            className="shrink-0 text-muted-foreground no-underline transition-colors duration-(--duration-fast) hover:text-foreground hover:underline"
            fallbackClassName="shrink-0 text-muted-foreground"
            errorClassName="basis-full break-words text-xs text-danger"
          >
            <time className="tabular-nums type-micro" dateTime={comment.createdAt}>
              {comment.createdAt.slice(0, 10)}
            </time>
          </ProviderLink>
        </div>
        {comment.diffHunk && (
          <pre className="quiet-scrollbar mb-2 max-h-28 overflow-auto rounded-sm border border-border/60 bg-background p-2 font-mono type-mono text-muted-foreground">
            {comment.diffHunk}
          </pre>
        )}
        <p className="whitespace-pre-wrap break-words type-caption text-foreground/90">
          {comment.body || 'No comment text.'}
        </p>
      </div>
    </article>
  );
}
