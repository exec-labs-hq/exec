import { Avatar } from '@astryxdesign/core/Avatar';
import { Icon } from '@astryxdesign/core/Icon';

import {
  ChevronRightGlyph,
  JumpToAnchorGlyph,
  ReopenThreadGlyph,
  ResolveThreadGlyph,
  TaskConversationGlyph,
} from '../../../../components/icons/index.js';
import { relativeAgeIso } from '../../model/status.js';
import { IconAction, TextAction } from './components/PlanCommentActions.js';
import { PlanCommentBody } from './components/PlanCommentBody.js';
import { PlanCommentReply } from './components/PlanCommentReply.js';
import { PlanCommentReplyComposer } from './components/PlanCommentReplyComposer.js';
import { usePlanCommentCardController } from './hooks/usePlanCommentCardController.js';
import type { PlanCommentCardProps } from './model/contracts.js';

/** One immutable-depth plan conversation, with durable mutations delegated to its caller. */
export function PlanCommentCard({
  canJump,
  canSendToAgent,
  displayNameOf,
  isPending,
  onJump,
  onReply,
  onSendToAgent,
  onToggleResolved,
  thread,
}: PlanCommentCardProps): React.JSX.Element {
  const { root, replies, isResolved } = thread;
  const controller = usePlanCommentCardController({ isResolved, onReply });
  const author = displayNameOf(root.authorUserId);
  const quote = root.anchorSelection.trim();
  const body = root.body.trim();

  return (
    <article
      className={
        'group/comment rounded-card border p-3 transition-colors duration-(--duration-fast) '
        + (isResolved
          ? 'border-border/40 bg-muted/20 hover:border-border'
          : 'border-border/50 bg-card hover:border-border')
      }
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-expanded={controller.expanded}
          aria-label={controller.expanded ? `Collapse comment from ${author}` : `Expand comment from ${author}`}
          onClick={controller.toggleExpanded}
          className="-my-0.5 flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          <span
            aria-hidden="true"
            className={
              'grid size-3.5 shrink-0 place-items-center text-muted-foreground transition-transform duration-(--duration-fast) ease-standard '
              + (controller.expanded ? 'rotate-90' : '')
            }
          >
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
          <Avatar name={author} size={20} />
          <span className="min-w-0 truncate type-caption font-medium text-foreground">{author}</span>
          <span className="shrink-0 type-micro tabular-nums text-muted-foreground">
            {relativeAgeIso(root.createdAt)}
          </span>
          {isResolved && (
            <span
              title={`Resolved by ${displayNameOf(root.resolvedByUserId)}`}
              className="flex shrink-0 items-center text-success"
            >
              <span className="sr-only">Resolved by {displayNameOf(root.resolvedByUserId)}</span>
              <Icon icon={ResolveThreadGlyph} size="xsm" color="inherit" />
            </span>
          )}
          {!controller.expanded && replies.length > 0 && (
            <span
              className="flex shrink-0 items-center gap-1 type-micro tabular-nums text-muted-foreground"
              aria-label={`${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}`}
            >
              <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />
              <span aria-hidden="true">{replies.length}</span>
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-hover/comment:opacity-100 group-focus-within/comment:opacity-100">
          <IconAction
            label={canJump ? 'Show in plan' : 'That text is no longer in the plan'}
            glyph={JumpToAnchorGlyph}
            isDisabled={!canJump}
            onClick={onJump}
          />
          <IconAction
            label={isResolved ? 'Reopen thread' : 'Resolve thread'}
            glyph={isResolved ? ReopenThreadGlyph : ResolveThreadGlyph}
            isDisabled={isPending}
            onClick={onToggleResolved}
          />
        </div>
      </div>

      <div>
        {quote && (
          <p className="mt-1.5 truncate border-l-2 border-border-strong py-px pl-2 type-micro text-muted-foreground" title={quote}>
            {quote}
          </p>
        )}
        {controller.expanded ? (
          <PlanCommentBody body={body} />
        ) : (
          <button
            type="button"
            aria-label={`Expand comment from ${author}`}
            onClick={controller.expand}
            className="mt-1 block w-full truncate rounded-sm text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {body || 'Open comment'}
          </button>
        )}
        {controller.expanded && replies.length > 0 && (
          <div className="mt-2 space-y-2 border-l border-border pl-2.5">
            {replies.map((reply) => (
              <PlanCommentReply key={reply.id} comment={reply} name={displayNameOf(reply.authorUserId)} />
            ))}
          </div>
        )}
        {controller.expanded && !isResolved && (
          controller.replying ? (
            <PlanCommentReplyComposer
              isPending={isPending}
              onCancel={controller.collapseReply}
              onSubmit={controller.submitReply}
            />
          ) : (
            <div className="-ml-1.5 mt-1.5 flex items-center gap-1">
              <TextAction label="Reply" onClick={controller.startReply} />
              <TextAction
                label="Send to agent"
                isDisabled={!canSendToAgent}
                tooltip={canSendToAgent ? 'Ask an agent to address this thread' : 'Connect an agent to continue'}
                onClick={onSendToAgent}
              />
            </div>
          )
        )}
      </div>
    </article>
  );
}
