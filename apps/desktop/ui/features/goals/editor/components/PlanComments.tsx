/** Final Plan editor comments presentation.
 * The plan's comment column.
 *
 * Human review is this list. It follows Properties in the rail because
 * properties and the checklist are reference, while a comment is work to do.
 *
 * The filter is the same segmented pill the composer uses. Two controls of the
 * same kind on one screen must look the same, so this borrows the pattern rather
 * than inventing a second one.
 */
import { useRef, useState } from "react";
import { PlanRailEmpty, PlanRailGroup } from '../../inspector/PlanRailGroup.js';
import { PlanCommentCard } from '../comments/PlanCommentCard.js';
import { filterThreads, type CommentFilter, type CommentThread } from '../comments/model/plan-comments.js';

const FILTERS: Array<{ value: CommentFilter; label: string }> = [
  { value: "open", label: "Open" },
  { value: "resolved", label: "Resolved" },
  { value: "all", label: "All" },
];

const EMPTY_COPY: Record<CommentFilter, string> = {
  open: "No open comments. Select text in the plan and add one.",
  resolved: "No resolved comments yet.",
  all: "No comments yet. Select text in the plan and add one.",
};

export function PlanComments({
  planId,
  threads,
  displayNameOf,
  isPending,
  canSendToAgent,
  isAnchorPresent,
  onJump,
  onToggleResolved,
  onReply,
  onSendToAgent,
}: {
  planId: string;
  threads: CommentThread[];
  displayNameOf: (userId: string | undefined) => string;
  isPending: boolean;
  canSendToAgent: boolean;
  /** Whether a thread's quoted text still exists in the current document. */
  isAnchorPresent: (thread: CommentThread) => boolean;
  onJump: (thread: CommentThread) => void;
  onToggleResolved: (thread: CommentThread) => void;
  onReply: (thread: CommentThread, body: string) => void;
  onSendToAgent: (thread: CommentThread) => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState<CommentFilter>("open");
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const visible = filterThreads(threads, filter);
  const openCommentCount = threads.filter((thread) => !thread.isResolved).length;

  return (
    <PlanRailGroup
      storageKey={`plan:${planId}:comments`}
      title="Comments"
      meta={
        openCommentCount > 0 ? (
          <span
            aria-label={`${openCommentCount} open comment thread${openCommentCount === 1 ? "" : "s"}`}
            className="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 type-micro tabular-nums text-primary-foreground"
          >
            {openCommentCount}
          </span>
        ) : undefined
      }
    >
      <div
        role="radiogroup"
        aria-label="Filter comments"
        className="relative mb-2 grid h-7 grid-cols-3 items-center rounded-sm border border-border bg-muted/40 p-0.5"
      >
        <span
          aria-hidden="true"
          // The thumb is exactly one cell wide - the track's inner width over
          // three - so translating by its own width lands it on each cell
          // without accumulating a fraction of a pixel of drift.
          className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%-4px)/3)] rounded-sm bg-card transition-transform duration-(--duration-segment) ease-emphasized"
          style={{ transform: `translateX(${FILTERS.findIndex((entry) => entry.value === filter) * 100}%)` }}
        />
        {FILTERS.map((entry, index) => (
          <button
            key={entry.value}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={filter === entry.value}
            tabIndex={filter === entry.value ? 0 : -1}
            onClick={() => setFilter(entry.value)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
              event.preventDefault();
              const step = event.key === "ArrowLeft" ? FILTERS.length - 1 : 1;
              const next = (index + step) % FILTERS.length;
              setFilter(FILTERS[next]!.value);
              tabRefs.current[next]?.focus();
            }}
            className={
              "relative z-10 flex h-6 w-full items-center justify-center rounded-sm type-micro font-medium " +
              "transition-colors duration-(--duration-segment) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 " +
              (filter === entry.value ? "text-foreground" : "text-muted-foreground hover:text-foreground")
            }
          >
            {entry.label}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <PlanRailEmpty>{EMPTY_COPY[filter]}</PlanRailEmpty>
      ) : (
        <ul className="max-h-80 space-y-2 overflow-y-auto overscroll-contain pr-1">
          {visible.map((thread) => (
            <li key={thread.root.id}>
              <PlanCommentCard
                thread={thread}
                displayNameOf={displayNameOf}
                isPending={isPending}
                canJump={isAnchorPresent(thread)}
                canSendToAgent={canSendToAgent}
                onJump={() => onJump(thread)}
                onToggleResolved={() => onToggleResolved(thread)}
                onReply={(body) => onReply(thread, body)}
                onSendToAgent={() => onSendToAgent(thread)}
              />
            </li>
          ))}
        </ul>
      )}
    </PlanRailGroup>
  );
}
