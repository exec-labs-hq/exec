import type { Editor } from '@exec-studio/core/editor'
import type { Origin } from './origins'

export type BindingEditor = Pick<Editor,
  'graph' | 'state' | 'onEditorEvent' | 'requestRender' | 'runMutationWithLayout' | 'switchPage'>

export interface ProjectBinding {
  flush(): void
  transact<T>(origin: Origin, fn: () => T): T
  destroy(): void
}
