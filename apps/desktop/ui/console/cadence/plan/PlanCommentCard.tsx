/**
 * One comment thread, as a card in the plan rail.
 *
 * The card is the whole conversation about one piece of the plan: who asked,
 * what they quoted, what was said back, and whether it is settled. Four actions
 * and no more - jump to the text, resolve, reply, hand it to an agent - because
 * a review column that grows a menu per row stops being readable at ten rows.
 *
 * Layout rule: the card has exactly one content edge, and it is the card's own
 * padding. The arrow, the quote, the body, the replies, and the actions all
 * start on that line; the avatar is the only thing inset, because the arrow
 * precedes it on the header row.
 *
 * Nothing reserves a gutter down the left side. Indenting the whole card to
 * clear the arrow spent 22px of a 300px rail on an empty column and shortened
 * every line of every comment to pay for it.
 *
 * Replies are one flat level under a single rule. There is no nesting affordance
 * anywhere in this file, so the depth the API enforces is the depth the UI can
 * express.
 */
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@astryxdesign/core/Avatar";
import { Icon } from "@astryxdesign/core/Icon";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import {
  ChevronRightGlyph,
  JumpToAnchorGlyph,
  ReopenThreadGlyph,
  ResolveThreadGlyph,
  TaskConversationGlyph,
} from "../../../shared/icons.js";
import type { PlanComment } from "../../../shared/plan-types.js";
import { relativeAgeIso } from "../plan-ui.js";
import type { CommentThread } from "./plan-comments.js";

/**
 * A quiet icon action, revealed by hover or keyboard focus.
 *
 * Ten threads meant twenty always-lit buttons, so the column read as chrome
 * with some text in it. The buttons keep their space at all times, so nothing
 * reflows when a row lights up, and focus reveals them for anyone who never
 * touches a pointer.
 */
function IconAction({
  label,
  glyph,
  onClick,
  isDisabled,
}: {
  label: string;
  glyph: typeof JumpToAnchorGlyph;
  onClick: () => void;
  isDisabled?: boolean;
}): React.JSX.Element {
  return (
    <Tooltip content={label} hasHoverIndication={false}>
      <button
        type="button"
        aria-label={label}
        disabled={isDisabled}
        onClick={onClick}
        className={
          "grid size-6 shrink-0 place-items-center rounded-sm text-muted-foreground " +
          "transition-[color,background-color,opacity] duration-(--duration-fast) " +
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 " +
          "disabled:opacity-40 enabled:hover:bg-muted enabled:hover:text-foreground"
        }
      >
        <Icon icon={glyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
}

/** A text action in the expanded thread. Both actions share one shape. */
function TextAction({
  label,
  onClick,
  isDisabled,
  tooltip,
}: {
  label: string;
  onClick: () => void;
  isDisabled?: boolean;
  tooltip?: string;
}): React.JSX.Element {
  const button = (
    <button
      type="button"
      disabled={isDisabled}
      onClick={onClick}
      className={
        "flex h-6 shrink-0 items-center rounded-sm px-1.5 type-micro font-medium text-muted-foreground " +
        "transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 " +
        "enabled:hover:bg-muted enabled:hover:text-foreground disabled:opacity-40"
      }
    >
      {label}
    </button>
  );
  return tooltip
    ? <Tooltip content={tooltip} hasHoverIndication={false}>{button}</Tooltip>
    : button;
}

function ReplyComposer({
  onSubmit,
  onCancel,
  isPending,
}: {
  onSubmit: (body: string) => void;
  onCancel: () => void;
  isPending: boolean;
}): React.JSX.Element {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const submit = (): void => {
    const body = value.trim();
    if (!body || isPending) return;
    onSubmit(body);
  };
  return (
    <div className="mt-2">
      {/* Recessed against the card, so the field reads as somewhere to type
          rather than as another panel sitting on top of one. */}
      <textarea
        ref={ref}
        rows={2}
        value={value}
        aria-label="Reply"
        placeholder="Reply..."
        onChange={(event) => setValue(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onCancel();
            return;
          }
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
        className="block w-full resize-none rounded-sm border border-border bg-background px-2 py-1.5 type-caption leading-[1.5] text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground/70 focus:border-border-strong"
      />
      <div className="mt-1.5 flex items-center gap-2">
        <span aria-hidden="true" className="min-w-0 flex-1 truncate type-micro text-muted-foreground">
          Return to send
        </span>
        <TextAction label="Cancel" onClick={onCancel} />
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim() || isPending}
          className="flex h-6 shrink-0 items-center rounded-sm bg-primary px-2 type-micro font-medium text-primary-foreground outline-none transition-colors duration-(--duration-fast) focus-visible:ring-2 focus-visible:ring-ring/70 enabled:hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground"
        >
          Reply
        </button>
      </div>
    </div>
  );
}

export function PlanCommentCard({
  thread,
  displayNameOf,
  isPending,
  canJump,
  canSendToAgent,
  onJump,
  onToggleResolved,
  onReply,
  onSendToAgent,
}: {
  thread: CommentThread;
  displayNameOf: (userId: string | undefined) => string;
  isPending: boolean;
  /** False when the quoted text is no longer anywhere in the plan. */
  canJump: boolean;
  canSendToAgent: boolean;
  onJump: () => void;
  onToggleResolved: () => void;
  onReply: (body: string) => void;
  onSendToAgent: () => void;
}): React.JSX.Element {
  const { root, replies, isResolved } = thread;
  // Every thread opens folded. The column is a list of what was raised, and a
  // scannable list of headers beats a wall of open conversations; the one you
  // came for is a click away. Resolving collapses the thread it settles, since
  // a settled thread is a record rather than work in front of someone.
  const [expanded, setExpanded] = useState(false);
  const [replying, setReplying] = useState(false);
  useEffect(() => {
    if (isResolved) setExpanded(false);
  }, [isResolved]);

  const author = displayNameOf(root.authorUserId);
  const quote = root.anchorSelection.trim();
  const body = root.body.trim();

  return (
    <article
      className={
        "group/comment rounded-card border p-3 transition-colors duration-(--duration-fast) " +
        // A settled thread is recessed, never dimmed: fading the text of a
        // record makes it look disabled and drops it below contrast.
        (isResolved
          ? "border-border/40 bg-muted/20 hover:border-border"
          : "border-border/50 bg-card hover:border-border")
      }
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse comment from ${author}` : `Expand comment from ${author}`}
          onClick={() => setExpanded((current) => !current)}
          className="-my-0.5 flex min-w-0 flex-1 items-center gap-2 rounded-sm py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {/* One arrow that turns, rather than two glyphs that swap. */}
          <span
            aria-hidden="true"
            className={
              "grid size-3.5 shrink-0 place-items-center text-muted-foreground transition-transform duration-(--duration-fast) ease-standard " +
              (expanded ? "rotate-90" : "")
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
          {/* Replies are content, not chrome, so the count stays visible while
              the thread is folded and disappears once they are on screen. */}
          {!expanded && replies.length > 0 && (
            <span
              className="flex shrink-0 items-center gap-1 type-micro tabular-nums text-muted-foreground"
              aria-label={`${replies.length} ${replies.length === 1 ? "reply" : "replies"}`}
            >
              <Icon icon={TaskConversationGlyph} size="xsm" color="inherit" />
              <span aria-hidden="true">{replies.length}</span>
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity duration-(--duration-fast) group-hover/comment:opacity-100 group-focus-within/comment:opacity-100">
          <IconAction
            label={canJump ? "Show in plan" : "That text is no longer in the plan"}
            glyph={JumpToAnchorGlyph}
            isDisabled={!canJump}
            onClick={onJump}
          />
          <IconAction
            label={isResolved ? "Reopen thread" : "Resolve thread"}
            glyph={isResolved ? ReopenThreadGlyph : ResolveThreadGlyph}
            isDisabled={isPending}
            onClick={onToggleResolved}
          />
        </div>
      </div>

      <div>
        {quote && (
          // Quoted plan text, drawn as a quote. Without the rule it read as a
          // second, dimmer title for the comment.
          <p className="mt-1.5 truncate border-l-2 border-border-strong py-px pl-2 type-micro text-muted-foreground" title={quote}>
            {quote}
          </p>
        )}

        {expanded ? (
          <CommentBody body={body} />
        ) : (
          <button
            type="button"
            aria-label={`Expand comment from ${author}`}
            onClick={() => setExpanded(true)}
            className="mt-1 block w-full truncate rounded-sm text-left type-caption text-foreground outline-none transition-colors duration-(--duration-fast) hover:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            {body || "Open comment"}
          </button>
        )}

        {expanded && replies.length > 0 && (
          <div className="mt-2 space-y-2 border-l border-border pl-2.5">
            {replies.map((reply) => (
              <Reply key={reply.id} comment={reply} name={displayNameOf(reply.authorUserId)} />
            ))}
          </div>
        )}

        {expanded && !isResolved && (
          replying ? (
            <ReplyComposer
              isPending={isPending}
              onCancel={() => setReplying(false)}
              onSubmit={(body) => {
                setReplying(false);
                onReply(body);
              }}
            />
          ) : (
            <div className="-ml-1.5 mt-1.5 flex items-center gap-1">
              <TextAction label="Reply" onClick={() => setReplying(true)} />
              <TextAction
                label="Send to agent"
                isDisabled={!canSendToAgent}
                tooltip={canSendToAgent ? "Ask an agent to address this thread" : "Connect an agent to continue"}
                onClick={onSendToAgent}
              />
            </div>
          )
        )}
      </div>
    </article>
  );
}

/**
 * A comment body, clamped until asked otherwise.
 *
 * Bodies are uncapped by design, so one long note must not push every other
 * thread off the rail. The clamp is presentation only: the full text is in the
 * DOM, in notes.md, and one click away.
 */
function CommentBody({ body }: { body: string }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const text = body.trim();
  const isLong = text.length > 280 || text.split("\n").length > 6;
  return (
    <>
      <p
        className={
          "mt-1 whitespace-pre-wrap type-caption leading-[1.5] text-foreground " +
          (isLong && !expanded ? "line-clamp-6" : "")
        }
      >
        {text}
      </p>
      {isLong && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="mt-0.5 rounded-sm type-micro font-medium text-muted-foreground outline-none transition-colors duration-(--duration-fast) hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

/** A reply: the same voice as the root, one step quieter and one rule in. */
function Reply({ comment, name }: { comment: PlanComment; name: string }): React.JSX.Element {
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <Avatar name={name} size={16} />
        <span className="min-w-0 truncate type-micro font-medium text-foreground">{name}</span>
        <span className="shrink-0 type-micro tabular-nums text-muted-foreground">
          {relativeAgeIso(comment.createdAt)}
        </span>
      </div>
      <CommentBody body={comment.body} />
    </div>
  );
}
