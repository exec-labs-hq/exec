import { useId, useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { IconAction } from '../../../../components/IconAction.js';
import { ChevronDownGlyph, ChevronRightGlyph, OpenRefGlyph } from '../../../../components/icons/index.js';
import type {
  PrCollection,
  PrPageInfo,
  PrThread,
  PullRequestAction,
} from '../../../../platform/tauri/git/pull-request-types.js';
import { Action } from './SourceControlControls.js';
import { DiscussionComment } from './DiscussionComment.js';
import { CommentComposer } from './PullRequestForms.js';
import { LoadMore } from './PullRequestPagination.js';
import { usePullRequestProvider } from './PullRequestProvider.js';

export function PullRequestThread({
  thread,
  number,
  busy,
  run,
  loadMore,
  onOpenPath,
}: {
  thread: PrThread;
  number: number;
  busy: boolean;
  run: (action: PullRequestAction) => Promise<boolean>;
  loadMore: (collection: PrCollection, page: PrPageInfo, threadId?: string) => Promise<void>;
  onOpenPath?: (path: string, line?: number) => void;
}): React.JSX.Element {
  const { capabilities } = usePullRequestProvider();
  const [open, setOpen] = useState(!thread.isResolved);
  const [replying, setReplying] = useState(false);
  const id = useId();
  const canReply = capabilities.reply !== false && Boolean(thread.comments[0]?.databaseId);
  const status = thread.isResolved
    ? { label: 'Resolved', tone: 'bg-success/15 text-success' }
    : thread.isOutdated
      ? { label: 'Outdated', tone: 'bg-muted text-muted-foreground' }
      : { label: 'Open', tone: 'bg-warning/15 text-warning' };

  return (
    <article className="mb-2.5 overflow-hidden rounded-card border border-border bg-card shadow-inset-hairline">
      <div className="flex items-center gap-1 border-b border-border/60 bg-muted/30 px-2 py-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-compact-control px-1 py-1 text-left type-mono text-muted-foreground outline-none transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <Icon icon={open ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          <span className="min-w-0 flex-1 truncate font-mono" title={thread.path}>
            {thread.path}
            {thread.line ? `:${thread.line}` : ''}
          </span>
          <span className={`shrink-0 rounded-compact-control px-1.5 py-0.5 font-sans type-micro font-medium ${status.tone}`}>
            {status.label}
          </span>
        </button>
        {onOpenPath && (
          <IconAction
            label="Open local file"
            icon={OpenRefGlyph}
            onClick={() => onOpenPath(thread.path, thread.line ?? undefined)}
          />
        )}
      </div>
      <div id={id} hidden={!open} className="px-2.5">
        <div className="divide-rows">
          {thread.comments.map((comment) => (
            <DiscussionComment key={comment.id} comment={comment} />
          ))}
        </div>
        <LoadMore
          page={thread.pageInfo}
          busy={busy}
          onLoad={() => void loadMore('threadComments', thread.pageInfo, thread.id)}
        />
        {(canReply || capabilities.resolveThread) && (
          <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border/60 py-1.5">
            {canReply && (
              <Action disabled={busy} aria-expanded={replying} onClick={() => setReplying((value) => !value)}>
                Reply
              </Action>
            )}
            {capabilities.resolveThread && (
              <Action
                disabled={busy}
                onClick={() =>
                  void run({ kind: 'resolveThread', number, threadId: thread.id, resolved: !thread.isResolved })
                }
              >
                {thread.isResolved ? 'Reopen discussion' : 'Resolve discussion'}
              </Action>
            )}
          </div>
        )}
        {canReply && (
          <div hidden={!replying} className="pb-2.5 pt-1">
            <CommentComposer
              label="Reply to discussion"
              busy={busy}
              onSubmit={(body) => run({ kind: 'reply', number, commentId: thread.comments[0]!.databaseId!, body })}
            />
          </div>
        )}
      </div>
    </article>
  );
}
