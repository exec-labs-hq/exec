/**
 * A fading wash over a region an agent just wrote.
 *
 * The highlight is view state only - it carries no app state and never touches
 * the document - so undoing the append simply leaves nothing to decorate. The
 * range maps through later edits, so typing above it does not smear it.
 */
import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';

/** Mark `from..to` as freshly written. A null payload clears the highlight. */
export const setAppendHighlight = StateEffect.define<{ from: number; to: number } | null>();

const highlightMark = Decoration.mark({ class: 'cm-exec-append' });

const appendHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setAppendHighlight)) continue;
      next = effect.value && effect.value.to > effect.value.from
        ? Decoration.set([highlightMark.range(effect.value.from, effect.value.to)])
        : Decoration.none;
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function appendHighlight(): Extension {
  return appendHighlightField;
}
