/**
 * One comment thread, as a card in the plan rail.
 *
 * The card is the whole conversation about one piece of the plan: who asked,
 * what they quoted, what was said back, and whether it is settled. Four actions
 * and no more - jump to the text, resolve, reply, hand it to an agent - because
 * a review column that grows a menu per row stops being readable at ten rows.
 *
 * Replies are one flat level under a single rule. There is no nesting affordance
 * anywhere in this file, so the depth the API enforces is the depth the UI can
 * express.
 */
import { useEffect, useRef, useState } from "react";
import { Avatar } from "@astryxdesign/core/Avatar";
import { Icon } from "@astryxdesign/core/Icon";
import { Tooltip } from "@astryxdesign/core/Tooltip";
import { ChevronDownGlyph, ChevronRightGlyph, JumpToAnchorGlyph, ReopenThreadGlyph, ResolveThreadGlyph } from "../../../shared/icons.js";
import type { PlanComment } from "../../../shared/plan-types.js";
import { relativeAgeIso } from "../plan-ui.js";
import type { CommentThread } from "./plan-comments.js";

/** Author line shared by the root and every reply, so both read identically. */
function AuthorLine({
  name,
  createdAt,
  leading,
  children,
}: {
  name: string;
  createdAt: string;
  leading?: React.ReactNode;
  children?: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex items-center gap-1.5">
      {leading}
      <Avatar name={name} size={20} />
      <span className="min-w-0 truncate type-caption font-medium text-foreground">{name}</span>
      <span className="shrink-0 type-micro text-muted-foreground">{relativeAgeIso(createdAt)}</span>
      {children}
    </div>
  );
}

/**
 * A quiet icon action. Deliberately stateless in appearance: whether a thread is
 * resolved is said by the card - dimmed, with a "Resolved by" line - not by
 * colouring the button that would undo it.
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
          "grid h-6 w-6 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) " +
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 " +
          "disabled:opacity-40 enabled:hover:bg-muted enabled:hover:text-foreground"
        }
      >
        <Icon icon={glyph} size="xsm" color="inherit" />
      </button>
    </Tooltip>
  );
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
        className="block w-full resize-none rounded-sm border border-border bg-card px-2 py-1.5 type-caption text-foreground outline-none transition-colors duration-(--duration-fast) placeholder:text-muted-foreground/70 focus:border-border-strong"
      />
      <div className="mt-1 flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="type-micro text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={submit}
          disabled={!value.trim() || isPending}
          className="rounded-sm bg-primary px-2 py-0.5 type-micro font-medium text-primary-foreground transition-[opacity,transform] duration-(--duration-fast) enabled:hover:opacity-90 enabled:active:scale-95 disabled:bg-muted disabled:text-muted-foreground"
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
  const showBody = expanded;

  return (
    <article
      className={
        "rounded-card border bg-card p-2.5 transition-[border-color,box-shadow] duration-(--duration-fast) " +
        (isResolved ? "border-border/70 opacity-80 hover:opacity-100" : "border-border hover:border-border-strong")
      }
    >
      <AuthorLine
        name={author}
        createdAt={root.createdAt}
        leading={
          <button
            type="button"
            aria-label={expanded ? "Collapse comment thread" : "Expand comment thread"}
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
            className="-ml-1 grid h-6 w-5 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <Icon icon={expanded ? ChevronDownGlyph : ChevronRightGlyph} size="xsm" color="inherit" />
          </button>
        }
      >
        <div className="ml-auto flex shrink-0 items-center gap-0.5">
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
      </AuthorLine>

      {root.anchorSelection.trim() && (
        <p className="mt-1.5 truncate pl-2 type-micro text-muted-foreground">
          {root.anchorSelection.trim()}
        </p>
      )}

      {showBody ? (
        <CommentBody body={root.body} />
      ) : (
        <button
          type="button"
          onClick={() => setExpanded(true)}
          className="mt-1.5 block w-full truncate text-left type-caption text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
        >
          {root.body.trim() || "Open comment"}
        </button>
      )}

      {isResolved && (
        <p className="mt-1.5 type-micro text-muted-foreground">
          Resolved by {displayNameOf(root.resolvedByUserId)}
        </p>
      )}

      {showBody && replies.length > 0 && (
        <div className="mt-2 space-y-2 pl-2.5">
          {replies.map((reply) => (
            <Reply key={reply.id} comment={reply} name={displayNameOf(reply.authorUserId)} />
          ))}
        </div>
      )}

      {showBody && !isResolved && (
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
          <div className="mt-2 flex items-center gap-3">
            <button
              type="button"
              onClick={() => setReplying(true)}
              className="type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
            >
              Reply
            </button>
            <Tooltip
              content={canSendToAgent ? "Ask an agent to address this thread" : "Connect an agent to continue"}
              hasHoverIndication={false}
            >
              <button
                type="button"
                disabled={!canSendToAgent}
                onClick={onSendToAgent}
                className="type-micro font-medium text-muted-foreground transition-colors duration-(--duration-fast) enabled:hover:text-agent disabled:opacity-40"
              >
                Send to agent
              </button>
            </Tooltip>
          </div>
        )
      )}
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
          "mt-1.5 whitespace-pre-wrap type-caption leading-[1.5] text-foreground " +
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
          className="mt-0.5 type-micro text-muted-foreground transition-colors duration-(--duration-fast) hover:text-foreground"
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      )}
    </>
  );
}

function Reply({ comment, name }: { comment: PlanComment; name: string }): React.JSX.Element {
  return (
    <div>
      <AuthorLine name={name} createdAt={comment.createdAt} />
      <CommentBody body={comment.body} />
    </div>
  );
}
