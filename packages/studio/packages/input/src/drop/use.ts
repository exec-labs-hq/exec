import { cell, type Cell, type ListenerScope } from '../runtime'
import type { CanvasInputHooks } from '../types'

import type { Editor } from '@exec-studio/core/editor'

import { findMoveDropTarget } from '#input/gestures/drop-target'

const RASTER_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif'
])
const COMPONENT_MIME = 'application/x-openpencil-component'

function hasComponentData(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes(COMPONENT_MIME) ?? false
}

function dropPoint(e: DragEvent, canvas: HTMLCanvasElement, editor: Editor) {
  const rect = canvas.getBoundingClientRect()
  return editor.screenToCanvas(e.clientX - rect.left, e.clientY - rect.top)
}

function componentDropPlacement(componentId: string, cx: number, cy: number, editor: Editor) {
  const component = editor.graph.getNode(componentId)
  if (component?.type !== 'COMPONENT') return null

  const target = findMoveDropTarget(cx, cy, editor)
  const parentId = target?.id ?? editor.state.currentPageId
  const parentOffset =
    parentId === editor.state.currentPageId
      ? { x: 0, y: 0 }
      : editor.graph.getAbsolutePosition(parentId)
  return {
    parentId,
    x: cx - parentOffset.x - component.width / 2,
    y: cy - parentOffset.y - component.height / 2
  }
}

export function attachCanvasDrop(
  canvasRef: Cell<HTMLCanvasElement | null>,
  editor: Editor,
  scope: ListenerScope,
  hooks: CanvasInputHooks
) {
  const isDraggingOver = cell(false)

  scope.listen(canvasRef.value, 'dragover', (e: DragEvent) => {
    if (!(hooks.isEnabled?.() ?? true)) return
    if (!hasComponentData(e) && !hasFileData(e)) return
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
    isDraggingOver.value = true
  })

  scope.listen(canvasRef.value, 'dragenter', (e: DragEvent) => {
    if (!(hooks.isEnabled?.() ?? true)) return
    if (!hasComponentData(e) && !hasFileData(e)) return
    hooks.onActivate?.()
    e.preventDefault()
    isDraggingOver.value = true
  })

  scope.listen(canvasRef.value, 'dragleave', () => {
    isDraggingOver.value = false
  })

  scope.listen(canvasRef.value, 'drop', (e: DragEvent) => {
    if (!(hooks.isEnabled?.() ?? true)) return
    hooks.onActivate?.()
    e.preventDefault()
    isDraggingOver.value = false

    const canvas = canvasRef.value
    if (!canvas) return
    const point = dropPoint(e, canvas, editor)

    const componentId = e.dataTransfer?.getData(COMPONENT_MIME)
    if (componentId) {
      const placement = componentDropPlacement(componentId, point.x, point.y, editor)
      if (!placement) return
      editor.createInstanceFromComponent(componentId, placement.x, placement.y, placement.parentId)
      editor.requestRender()
      return
    }

    const files = filterCanvasFiles(e.dataTransfer?.files ?? null)
    if (!files.length) return
    void Promise.resolve().then(() => hooks.onImport?.({source: 'drop', at: point})).catch((error: unknown) => {
      console.error('Dropped image could not be imported', error)
    })
  })

  scope.listen(canvasRef.value, 'paste', (event) => {
    if (editor.state.editingTextId || !(hooks.isEnabled?.() ?? true)) return
    if (!extractImageFilesFromClipboard(event).length) return
    event.preventDefault()
    const canvas = canvasRef.value
    if (!canvas) return
    const at = editor.screenToCanvas(canvas.clientWidth / 2, canvas.clientHeight / 2)
    void Promise.resolve().then(() => hooks.onImport?.({source: 'clipboard', at})).catch((error: unknown) => {
      console.error('Clipboard image could not be imported', error)
    })
  })
  return { isDraggingOver }
}

function hasFileData(e: DragEvent): boolean {
  return e.dataTransfer?.types.includes('Files') ?? false
}

export function filterCanvasFiles(files: ArrayLike<File> | Iterable<File> | null): File[] {
  if (!files) return []
  return Array.from(files).filter((file) => RASTER_IMAGE_TYPES.has(file.type))
}

export function extractImageFilesFromClipboard(e: ClipboardEvent): File[] {
  const files = e.clipboardData?.files
  return files ? Array.from(files).filter((file) => RASTER_IMAGE_TYPES.has(file.type)) : []
}
