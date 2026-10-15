import type { Editor } from '@exec-studio/core/editor'

import type { HitTestFns } from '#input/gestures/select'
import { resolveHit } from '#input/gestures/select/hit'
import { pressesSelection } from '#input/gestures/select/move'

/** Whether a mouse press opens the context menu: the right button, or Ctrl with the primary button (macOS). */
export function isContextPress(event: Pick<MouseEvent, 'button' | 'ctrlKey'>): boolean {
  return event.button === 2 || (event.button === 0 && event.ctrlKey)
}

/**
 * Aims a context menu at the layer under the press, as Figma does: a layer already in the selection
 * (or inside a selected one) keeps the whole selection, any other layer becomes the selection, and empty
 * canvas clears it. The press never starts a drag or marquee, because the menu swallows its mouseup.
 */
export function selectForContextMenu(
  event: Pick<MouseEvent, 'metaKey'>,
  cx: number,
  cy: number,
  editor: Editor,
  fns: HitTestFns
) {
  const hit = resolveHit(cx, cy, editor, fns, event.metaKey)
  if (!hit) {
    editor.clearSelection()
    return
  }
  if (editor.state.selectedIds.has(hit.id) || pressesSelection(hit, cx, cy, editor)) return
  editor.select([hit.id])
}
