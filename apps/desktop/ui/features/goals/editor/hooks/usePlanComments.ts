/** Final Plan editor comments runtime ownership.
 * Human review: comment threads, and the file they project onto disk.
 *
 * There is no approval gate. A plan is reviewed by the people who work on it
 * talking about it and resolving what they raised, so a comment is the only
 * review primitive and `state` is the only verdict.
 *
 * Every mutation is optimistic-free - the server's returned detail is the new
 * truth - and carries an idempotency key, so a retried click cannot record the
 * same words twice.
 *
 * Comment length is unbounded by policy. The only limit anywhere is the API's
 * request ceiling, which refuses with a message naming the problem, so nothing
 * here has to guess a word count.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUser } from "@clerk/react";
import { execWritePlanNotes } from '../../api/disk.js';
import { planAddComment, planSetCommentState } from '../../api.js';
import { organizationMembersList, type OrganizationMember } from '../../../organizations/public.js';
import type { CommentState, PlanDetail } from '../../model/contracts.js';
import type { PlanWorktreeBinding } from '../../model/runtime.js';
import { useCadence } from '../../provider/CadenceContext.js';
import { buildThreads, type CommentThread } from '../comments/model/plan-comments.js';
import { buildPlanNotes } from '../model/plan-notes.js';
import { createProjectionWriter } from '../model/plan-notes-writer.js';
import type { PlanStatusSlot } from '../model/plan-status.js';

export interface PlanComments {
  /** Every human thread on this plan, oldest first. */
  threads: CommentThread[];
  members: OrganizationMember[];
  pending: boolean;
  /** Resolve a user id to a display name, shared with the notes projection. */
  displayNameOf: (userId: string | undefined) => string;
  addComment: (section: string, selection: string, body: string) => Promise<boolean>;
  reply: (parentCommentId: string, body: string) => Promise<boolean>;
  setState: (commentId: string, state: CommentState) => void;
}

export function usePlanComments({
  organizationId,
  detail,
  setDetail,
  binding,
  status,
}: {
  organizationId: string | null;
  detail: PlanDetail | null;
  setDetail: (next: PlanDetail) => void;
  binding: PlanWorktreeBinding | null;
  status: PlanStatusSlot;
}): PlanComments {
  const { refreshPlans } = useCadence();
  const { user } = useUser();
  const [members, setMembers] = useState<OrganizationMember[]>([]);
  const [pending, setPending] = useState(false);
  const { reportError } = status;

  // The roster is what turns a user id into a name, in the rail and in the file
  // a teammate will read in git. Every member can comment now, so it is loaded
  // for every member rather than only for the plan's owner.
  useEffect(() => {
    if (!organizationId) return;
    let cancelled = false;
    void organizationMembersList(organizationId, undefined, 100)
      .then((page) => {
        if (!cancelled) setMembers(page.members);
      })
      .catch(() => {
        if (!cancelled) setMembers([]);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId]);

  /** Names for the screen, where "You" is the clearest thing a person can read. */
  const displayNameOf = useCallback(
    (userId: string | undefined): string => {
      if (!userId) return "Someone";
      if (userId === user?.id) return "You";
      const member = members.find((entry) => entry.user_id === userId);
      return member?.display_name || member?.email || "A teammate";
    },
    [members, user?.id],
  );

  /**
   * Names for the committed file, which is a different problem.
   *
   * `notes.md` is read by a teammate in git and by an agent in a worktree, so a
   * name that depends on who is looking would make the same conversation
   * produce different bytes on two machines - a permanent, meaningless diff.
   * There is therefore no "You" here.
   *
   * Only a display name may be written. An email address is personal data, and
   * a user id is account data; neither belongs in a repository that may be
   * public. Returning null when the roster cannot name someone is deliberate:
   * the projection turns it into a stable alias, so this function has nothing
   * to fall back to and cannot leak an identifier by accident.
   */
  const projectionNameOf = useCallback(
    (userId: string | undefined): string | null => {
      if (!userId) return null;
      return members.find((entry) => entry.user_id === userId)?.display_name || null;
    },
    [members],
  );

  const threads = useMemo(() => buildThreads(detail?.comments ?? []), [detail?.comments]);

  // The projection follows the server's truth, so it is derived from the same
  // detail the rail renders rather than from each mutation's return value. A
  // reload, a teammate's comment arriving with it, and a local reply all reach
  // disk through this one path.
  //
  // One serialized writer per mounted plan surface. Two concurrent writes could
  // otherwise land out of order and leave the older projection on disk; see
  // plan-notes-writer.ts. The target is keyed by plan and worktree as well as
  // content, because two plans can project identical bytes - most obviously two
  // plans with no comments - and one must never suppress the other's write.
  const writerRef = useRef<ReturnType<typeof createProjectionWriter> | null>(null);
  const targetRef = useRef<{ slug: string; worktreePath: string } | null>(null);
  if (writerRef.current === null) {
    writerRef.current = createProjectionWriter(async (body) => {
      const target = targetRef.current;
      if (!target) return;
      await execWritePlanNotes(target.slug, target.worktreePath, body);
    });
  }
  const notes = useMemo(
    () => (detail
      ? buildPlanNotes(detail.plan.title, detail.comments, projectionNameOf, {
        runs: detail.reviewRuns,
        confirmedRevisionId: detail.plan.confirmedPlanRevisionId,
      })
      : null),
    [detail, projectionNameOf],
  );
  useEffect(() => {
    const slug = detail?.plan.slug;
    if (notes === null || !slug || !binding?.threadId) return;
    targetRef.current = { slug, worktreePath: binding.worktreePath };
    // The key identifies the request; only `notes` is ever written to disk.
    const key = `${binding.worktreePath}\u0000${detail.plan.id}\u0000${notes}`;
    void writerRef.current?.write(key, notes);
  }, [binding, detail?.plan.id, detail?.plan.slug, notes]);

  const apply = useCallback(
    async (operation: () => Promise<PlanDetail>, failure: string): Promise<boolean> => {
      setPending(true);
      try {
        setDetail(await operation());
        await refreshPlans();
        return true;
      } catch (error) {
        reportError(error, failure);
        return false;
      } finally {
        setPending(false);
      }
    },
    [refreshPlans, reportError, setDetail],
  );

  const write = useCallback(
    async (parentCommentId: string | null, section: string, selection: string, body: string): Promise<boolean> => {
      const revision = detail?.plan.confirmedPlanRevisionId;
      // A comment anchors to the confirmed revision, and the API rejects any
      // other anchor. Refusing here, out loud, beats a click that goes nowhere.
      if (!detail || !revision) {
        reportError(null, "Confirm this plan before adding comments.");
        return false;
      }
      if (!organizationId) {
        reportError(null, "Couldn't add that comment. Try again in a moment.");
        return false;
      }
      const key = crypto.randomUUID();
      return apply(
        () => planAddComment(
          organizationId, detail.plan.id, key, revision, parentCommentId,
          section, selection, body, key,
        ),
        parentCommentId ? "Couldn't post that reply." : "Couldn't post that comment.",
      );
    },
    [apply, detail, organizationId, reportError],
  );

  return {
    threads,
    members,
    pending,
    displayNameOf,
    addComment: (section, selection, body) => write(null, section, selection, body),
    // A reply carries no anchor of its own: the root owns where the thread
    // points, so a reply cannot drift away from the text it is about.
    reply: (parentCommentId, body) => write(parentCommentId, "", "", body),
    setState: (commentId, state) => {
      if (!organizationId || !detail) return;
      void apply(
        () => planSetCommentState(organizationId, detail.plan.id, commentId, state, crypto.randomUUID()),
        state === "resolved" ? "Couldn't resolve that thread." : "Couldn't reopen that thread.",
      );
    },
  };
}
