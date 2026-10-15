import { cell, type ListenerScope } from '#input/runtime'

export function useSpaceHeld(scope: ListenerScope) {
  const spaceHeld = cell(false)
  scope.listen(window, 'keydown', (event: KeyboardEvent) => {
    if (event.code === 'Space') spaceHeld.value = true
  })
  scope.listen(window, 'keyup', (event: KeyboardEvent) => {
    if (event.code === 'Space') spaceHeld.value = false
  })
  scope.listen(window, 'blur', () => { spaceHeld.value = false })
  return spaceHeld
}
