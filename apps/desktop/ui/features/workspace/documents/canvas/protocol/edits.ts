/**
 * The structured edit protocol.
 *
 * An agent that wants to change a plan does not hand back a rewritten file. It
 * returns a list of operations, each naming the block it means and carrying the
 * hash of the bytes it was looking at. That buys three things a whole-document
 * rewrite cannot:
 *
 *   - a change stays a change. Untouched bytes are never rewritten, so autosave
 *     sees one small diff and the reader's scroll position does not move.
 *   - everything is applied in exactly one transaction, so intermediate plan
 *     bytes never reach the person or the persistence boundary.
 *   - an edit that raced a person's typing is refused rather than applied over
 *     it, because the hash no longer matches.
 *
 * All-or-nothing is the important property. A partially applied set of edits
 * would leave the document in a state no one authored and no one can describe,
 * and the undo entry for it would be equally incoherent.
 */
import { ChangeSet, type ChangeSpec } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { harnessChecklistAnnotations } from '../checklist-guard.js';
import { setAppendHighlight } from '../decorations/appendHighlight.js';
import { blockByAddress, deriveStructure } from '../structure/model.js';

export type PlanEdit =
  /** Replace a block's bytes. The common case: rewrite one paragraph. */
  | { op: 'replaceBlock'; address: string; hash: string; text: string }
  /** Insert new blocks directly after an existing one. */
  | { op: 'insertAfter'; address: string; hash: string; text: string }
  /** Remove a block, and the blank line that separated it from the next. */
  | { op: 'deleteBlock'; address: string; hash: string }
  /**
   * Add to the end of the document. The one operation with no address, because
   * "the end" is the one location that cannot go stale. This is how the
   * existing append path maps onto the protocol with no change in behaviour.
   */
  | { op: 'appendToDocument'; text: string };

export type PlanEditRefusal =
  /** The document changed under the agent. The person's bytes win. */
  | { reason: 'stale'; address: string }
  /** The named block no longer exists, usually because it was deleted. */
  | { reason: 'unknown_address'; address: string }
  /** The document is not writable right now. */
  | { reason: 'read_only' }
  /** Nothing to do. Not an error, but not a transaction either. */
  | { reason: 'empty' };

export type PlanEditResult =
  | { ok: true; from: number; to: number; applied: number }
  | { ok: false; refusal: PlanEditRefusal };

/** How long an applied edit stays washed, matching an agent append. */
export const EDIT_HIGHLIGHT_MS = 6000;

/**
 * Apply `edits` to `view` as one transaction, or refuse and change nothing.
 *
 * Every address is resolved and every hash checked against the *current*
 * document before a single byte is written. Resolving lazily, edit by edit,
 * would mean the second edit is validated against a document the first one
 * already changed, which is how a partially applied set sneaks in.
 */
export function applyPlanEdits(view: EditorView, edits: readonly PlanEdit[]): PlanEditResult {
  if (view.state.readOnly) return { ok: false, refusal: { reason: 'read_only' } };
  if (edits.length === 0) return { ok: false, refusal: { reason: 'empty' } };

  const { state } = view;
  const structure = deriveStructure(state);
  const changes: ChangeSpec[] = [];
  let touchedFrom = Number.POSITIVE_INFINITY;
  let touchedTo = 0;

  for (const edit of edits) {
    if (edit.op === 'appendToDocument') {
      if (!edit.text) continue;
      const at = state.doc.length;
      // A document that does not end in a blank line gets one, so an appended
      // block is a block rather than a continuation of the last paragraph.
      const separator = at === 0 || state.doc.sliceString(at - 2, at) === '\n\n' ? '' : '\n\n';
      changes.push({ from: at, to: at, insert: separator + edit.text });
      touchedFrom = Math.min(touchedFrom, at);
      touchedTo = Math.max(touchedTo, at);
      continue;
    }

    const block = blockByAddress(structure, edit.address);
    if (!block) {
      return { ok: false, refusal: { reason: 'unknown_address', address: edit.address } };
    }
    if (block.hash !== edit.hash) {
      return { ok: false, refusal: { reason: 'stale', address: edit.address } };
    }

    switch (edit.op) {
      case 'replaceBlock':
        changes.push({ from: block.from, to: block.to, insert: edit.text });
        break;
      case 'insertAfter':
        changes.push({ from: block.to, to: block.to, insert: `\n\n${edit.text}` });
        break;
      case 'deleteBlock': {
        // Take the blank line after the block too, otherwise deleting leaves a
        // widening gap every time.
        let to = block.to;
        while (to < state.doc.length && state.doc.sliceString(to, to + 1) === '\n') to += 1;
        changes.push({ from: block.from, to, insert: '' });
        break;
      }
    }
    touchedFrom = Math.min(touchedFrom, block.from);
    touchedTo = Math.max(touchedTo, block.to);
  }

  if (changes.length === 0) return { ok: false, refusal: { reason: 'empty' } };

  // Built before dispatch so the washed range can be expressed in the
  // coordinates the document will have once the change lands.
  const changeSet = ChangeSet.of(changes, state.doc.length);
  const from = changeSet.mapPos(touchedFrom, -1);
  const to = changeSet.mapPos(touchedTo, 1);

  view.dispatch({
    changes: changeSet,
    effects: setAppendHighlight.of(to > from ? { from, to } : null),
    annotations: harnessChecklistAnnotations,
    scrollIntoView: true,
  });

  return { ok: true, from, to, applied: changes.length };
}

/** A one-line explanation of a refusal, in the person's language. */
export function describeRefusal(refusal: PlanEditRefusal): string {
  switch (refusal.reason) {
    case 'stale':
      return 'This part of the plan changed while the update was being written, so nothing was applied.';
    case 'unknown_address':
      return 'The section this update refers to is no longer in the plan, so nothing was applied.';
    case 'read_only':
      return 'The plan is not editable right now, so nothing was applied.';
    case 'empty':
      return 'There was nothing to change.';
  }
}
