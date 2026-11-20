import type { Editor } from '@exec-studio/core/editor'
import type { Vector } from '@exec-studio/scene-graph'
import {
  DEFAULT_SKETCH_STYLE, MAX_SKETCH_POINTS, drawingStrokePluginData, refreshSketchConnectors, sketchBindingPatch,
  roughSketchPoints, sketchBindingTarget, sketchLine, sketchPath, sketchStylePatch, type DrawingSample, type SketchStyle,
  type SketchTool
} from '@exec-studio/core/sketch'

import { parentSpace } from './draw'
import { findDrawParent } from './drop-target'
import type { DragSketch } from './types'

export function isDrawingTool(tool: string): tool is SketchTool {
  return tool === 'DRAW' || tool === 'ARROW' || tool === 'ERASER' || tool === 'LASER'
}

function commonParent(editor: Editor, first: string, last: string): string {
  const graph = editor.graph
  let id = first
  while (id !== last && !graph.isDescendant(last, id)) {
    const parent = graph.getNode(id)?.parentId
    if (!parent) return editor.state.currentPageId
    id = parent
  }
  return id
}

function canWriteAt(editor: Editor, id: string, page: string): boolean {
  for (let node = editor.graph.getNode(id); node; node = editor.graph.getNode(node.parentId ?? '')) {
    if (node.locked || !node.visible) return false
    if (node.id === page) return true
  }
  return false
}

function snapArrow(from: Vector, to: Vector): Vector {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4)
  const distance = Math.hypot(dx, dy)
  return { x: from.x + distance * Math.cos(angle), y: from.y + distance * Math.sin(angle) }
}

const MAX_ERASURES = 256

export function startSketchGesture(
  editor: Editor, start: DrawingSample, preferences: SketchStyle = {}, isLocked = () => false
): DragSketch | null {
  const tool = editor.state.activeTool
  if (!isDrawingTool(tool) || !Number.isFinite(start.x + start.y)) return null
  const style = { ...DEFAULT_SKETCH_STYLE, ...preferences }
  const graph = editor.graph
  const page = editor.state.currentPageId
  const parentAt = (point: Vector) => findDrawParent(point.x, point.y, tool === 'ARROW' ? 'LINE' : 'VECTOR', editor)
  const initialParent = parentAt(start)
  const points = [start]
  const erasures = new Set<string>()
  let last = start
  let samplingScale = 1
  let finished = false
  const valid = () => editor.graph === graph && editor.state.currentPageId === page && editor.state.activeTool === tool
  const paint = () => {
    editor.state.sketchPreview = {
      tool, style, points: tool === 'DRAW' || tool === 'LASER' ? (points.at(-1) === last ? [...points] : [...points, last]) : [start, last],
      eraseIds: tool === 'ERASER' ? erasures : undefined
    }
    editor.requestRepaint()
  }
  const hit = (point: Vector) => graph.hitTestDeep(point.x, point.y, page, 4 / editor.state.zoom)
  const anchor = (point: Vector) => {
    const node = hit(point)
    return sketchBindingTarget(node) ? node.id : null
  }
  const eraseAt = (point: Vector) => {
    if (erasures.size >= MAX_ERASURES) return
    const node = hit(point)
    // The highest rendered hit owns the pointer. Passing over an annotation cannot erase what's below it.
    if (!node || !canWriteAt(editor, node.id, page)) return
    if (node.type === 'FRAME' || node.type === 'SECTION' || node.childIds.length > 0) return
    erasures.add(node.id)
  }
  const startTarget = tool === 'ARROW' ? anchor(start) : null
  if (tool === 'ERASER') eraseAt(start)
  paint()

  function finish() {
    finished = true
    editor.state.sketchPreview = null
    editor.requestRepaint()
  }

  function record(point: DrawingSample) {
    const previous = points[points.length - 1]
    if (Math.hypot(point.x - previous.x, point.y - previous.y) * editor.state.zoom < samplingScale) return
    if (points.length >= MAX_SKETCH_POINTS - 1) {
      let write = 1
      for (let read = 2; read < points.length; read += 2) points[write++] = points[read]
      points.length = write
      samplingScale *= 2
    }
    points.push(point)
    if (tool === 'LASER' && points.length > 32) points.shift()
  }

  function traceEraser(next: Vector) {
    const distance = Math.hypot(next.x - last.x, next.y - last.y) * editor.state.zoom
    const count = Math.ceil(Math.min(64, Math.max(1, distance / 4)))
    for (let i = 1; i <= count; i++) {
      eraseAt({ x: last.x + (next.x - last.x) * i / count, y: last.y + (next.y - last.y) * i / count })
    }
  }

  return {
    type: 'sketch',
    update(x, y, constrain, pressure) {
      if (finished || !valid() || !Number.isFinite(x + y)) return
      const next = { x, y, pressure: pressure ?? last.pressure }
      if (tool === 'ERASER') traceEraser(next)
      last = tool === 'ARROW' && constrain ? { ...snapArrow(start, next) } : next
      if (tool === 'DRAW' || tool === 'LASER') record(last)
      paint()
    },
    cancel() { if (!finished) finish() },
    commit() {
      if (finished) return
      finish()
      if (!valid() || tool === 'LASER') return
      if (tool === 'ERASER') {
        editor.deleteNodes([...erasures].filter(id => canWriteAt(editor, id, page)))
        return
      }
      const clicked = Math.hypot(last.x - start.x, last.y - start.y) * editor.state.zoom < 2
      const end = clicked ? { x: start.x + 100, y: start.y } : last
      // The shape under the pointer-down may have been removed while the gesture ran.
      const startShape = sketchBindingTarget(graph.getNode(startTarget ?? '')) ? startTarget : null
      const tipTarget = tool === 'ARROW' ? anchor(end) : null
      // An arrow that stays inside one shape would be pulled to that shape's edge, so it stays free.
      const withinOneShape = startShape !== null && tipTarget === startShape
      const parent = tool === 'ARROW' && !clicked
        ? commonParent(editor, initialParent, parentAt(last))
        : initialParent
      if (!canWriteAt(editor, parent, page) || !editor.acceptsChildren(parent)) return
      const local = parentSpace(editor, parent)
      const position = (point: DrawingSample) => ({ ...local(point.x, point.y), pressure: point.pressure })
      const type = tool === 'ARROW' ? 'LINE' : 'VECTOR'
      const tail = points[points.length - 1]
      if (tail.x !== last.x || tail.y !== last.y) points.push(last)
      if (points.length === 1) points.push({ x: start.x + 0.1, y: start.y })
      const samples = tool === 'DRAW' ? roughSketchPoints(points, style.roughness).map(position) : []
      const geometry = tool === 'ARROW' ? sketchLine(position(start), position(end)) : sketchPath(samples)
      const id = editor.undo.runBatch(tool === 'DRAW' ? 'Draw stroke' : 'Draw arrow', () => {
        const id = editor.createShape(type, 0, 0, 0, 0, parent, tool === 'ARROW' ? 'Arrow' : 'Stroke')
        const node = graph.getNode(id)!
        const binding = tool === 'ARROW'
          ? sketchBindingPatch(node, {
              start: withinOneShape ? null : startShape,
              end: withinOneShape || clicked ? null : tipTarget
            }, style.arrowCap)
          : { pluginData: drawingStrokePluginData(node.pluginData, samples) }
        editor.updateNodeWithUndo(id, {
          ...geometry, ...binding, ...sketchStylePatch({ ...node, ...binding }, style), layoutPositioning: 'ABSOLUTE'
        })
        if (tool === 'ARROW') refreshSketchConnectors(graph, page, new Set([id]))
        return id
      })
      if (tool === 'ARROW') {
        editor.select([id])
        if (!isLocked()) editor.setTool('SELECT')
      }
    }
  }
}
