// Extracted from upstream open-pencil 1d15d455f2f5d30f8ede05ed6a041c9502ec3e9c,
// packages/vue/src/controls/effects/helpers.ts (staged sha256 afb61f84b744783b37b113647672fd54fd61240aea6aa1c95e2c4a65e23afb4a).
// Retained spans (inclusive): 9, 27-29, 90-106. `updateType` was nested in `createEffectControlActions` (lines 89, 131 not
// retained) and is lifted to module scope; its statements are unchanged, including `patch(index, changes)` (line 105).
import type { Effect, SceneNode } from '@exec-studio/scene-graph'

type EffectType = Effect['type']

export function isShadow(type: string) {
  return type === 'DROP_SHADOW' || type === 'INNER_SHADOW'
}

export function updateType(
  patch: (index: number, changes: Partial<Effect>) => void,
  node: SceneNode | null,
  index: number,
  type: EffectType
) {
  if (!node) return
  const changes: Partial<Effect> = { type }
  if (!isShadow(type)) {
    changes.offset = { x: 0, y: 0 }
    changes.spread = 0
  } else if (!isShadow(node.effects[index].type)) {
    changes.offset = { x: 0, y: 4 }
    changes.spread = 0
  }
  patch(index, changes)
}
