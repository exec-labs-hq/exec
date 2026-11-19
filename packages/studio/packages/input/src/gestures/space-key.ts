import { cell, type ListenerScope } from '#input/runtime'
import { windowOf } from '../surface/owner-realm'

export function useSpaceHeld(scope: ListenerScope, canvas?: HTMLCanvasElement | null) {
  const spaceHeld = cell(false)
  const view = windowOf(canvas)
  scope.listen(view, 'keydown', (event: KeyboardEvent) => {
    if (event.code === 'Space') spaceHeld.value = true
  })
  scope.listen(view, 'keyup', (event: KeyboardEvent) => {
    if (event.code === 'Space') spaceHeld.value = false
  })
  scope.listen(view, 'blur', () => { spaceHeld.value = false })
  return spaceHeld
}
