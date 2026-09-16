/** Final Plan editor targeted-review repair ownership.
 * Turning a review finding into one addressed edit.
 *
 * A finding already says where it is. `Fix with AI` used to ignore that and ask
 * an agent to rewrite the entire plan, which a person then reviewed as a
 * whole-file diff to find the one paragraph that changed.
 *
 * When the finding can be pinned to a block, the fix becomes one operation
 * against that block, applied under the hash guard, reversible with one undo.
 * When it cannot, the whole-document proposal remains, because guessing which
 * paragraph a vague finding meant would be worse than showing the diff.
 *
 * The address and hash are captured **before** the agent runs, not after.
 * Resolving at apply time would happily overwrite whatever occupies that
 * position by then, and the guard would be decorative.
 */
import type { CanvasApi } from '../../../workspace/documents/canvas/public.js';
import type { PlanComment } from '../../model/contracts.js';

export interface FixTarget {
  /** Derived address, e.g. `s2/s1/p3`. Only meaningful with `hash`. */
  address: string;
  /** Hash of the block's bytes at the moment the fix was requested. */
  hash: string;
  /** The block's current text, so the agent can be shown what to replace. */
  text: string;
}

/**
 * Resolve the block a finding refers to, or null to fall back.
 *
 * Only an exact anchor selection is trusted. A finding that names a section but
 * no text could mean any paragraph in it, and picking one would be a guess
 * dressed up as precision.
 */
export function resolveFixTarget(api: CanvasApi | null, comment: PlanComment | undefined): FixTarget | null {
  if (!api || !comment) return null;
  const anchor = comment.anchorSelection?.trim();
  if (!anchor) return null;

  const document = api.range()?.text;
  if (!document) return null;

  const at = document.indexOf(anchor);
  // An anchor appearing more than once is ambiguous: the finding does not say
  // which occurrence it meant, so this is a fall-back case, not a coin toss.
  if (at < 0 || document.indexOf(anchor, at + 1) >= 0) return null;

  const block = api.blockAtPos(at);
  if (!block) return null;
  return { address: block.address, hash: block.hash, text: document.slice(block.from, block.to) };
}

/**
 * The instruction for a targeted fix.
 *
 * It asks for the replacement block and nothing else. A model told to "fix the
 * plan" returns a plan; a model told to return one block returns one block, and
 * the difference is the whole point of the operation.
 */
export function targetedFixPrompt(comment: PlanComment, target: FixTarget): string {
  return [
    "Revise exactly one block of an Exec plan.",
    `Review comment: ${comment.body}`,
    comment.suggestedFix ? `Suggested direction: ${comment.suggestedFix}` : "Use your best judgment.",
    "This is the current text of the block, and the only text you may change:",
    "```markdown",
    target.text,
    "```",
    "Return the replacement markdown for that block, and nothing else, in your response.",
    "Do not write a whole plan. Do not include headings that were not already in the block.",
    "Do not modify any file.",
  ].join("\n\n");
}
