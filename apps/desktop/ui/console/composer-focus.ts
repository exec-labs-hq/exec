/**
 * Focus rules for the task composer's expand/collapse behaviour.
 *
 * The composer keeps its controls row - including Send - inside a collapsible
 * region, so a mistaken collapse can pull Send out of layout mid-click.
 */

/**
 * Decide whether a focusout should collapse the composer.
 *
 * The desktop app renders in WebKit, which does not move focus to a button on
 * mouse press. Pressing Send therefore blurs the textarea with no
 * relatedTarget at all. Treating that as "focus left the composer" collapses
 * the controls row before the mouse is released, so the button is gone by
 * mouseup, no click is dispatched, the form never submits, and the typed task
 * is silently dropped while the composer visibly shrinks.
 *
 * Only a genuine focus move to a node outside the composer - tabbing away, or
 * clicking a focusable element elsewhere - collapses it. A pointer press
 * outside the composer is already handled by the document-level pointerdown
 * listener, so nothing is lost by ignoring focusout with no next target.
 */
export function collapsesOnFocusOut(
  nextTarget: EventTarget | null,
  isInsideComposer: (target: EventTarget) => boolean,
): boolean {
  if (nextTarget === null) return false;
  return !isInsideComposer(nextTarget);
}
