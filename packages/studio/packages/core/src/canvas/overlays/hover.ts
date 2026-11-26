import type { Canvas } from 'canvaskit-wasm'

import { isPresentedAudioClip, type SceneGraph } from '@exec-studio/scene-graph'

import type { SkiaRenderer } from '#core/canvas/renderer'
import { SECTION_HOVER_STROKE_WIDTH } from '#core/constants'
import { createSceneGeometry, type RotationPreview } from '#core/geometry'

import { groupCornerRadii } from './group-corners'

export function drawHoverHighlight(
  r: SkiaRenderer,
  canvas: Canvas,
  graph: SceneGraph,
  hoveredNodeId?: string | null,
  preview?: RotationPreview | null
): void {
  const node = hoveredNodeId ? graph.getNode(hoveredNodeId) : undefined
  // A ready audio clip is drawn as a card of its own, which answers the pointer itself.
  if (!node || isPresentedAudioClip(node.media)) return
  r.auxStroke.setStrokeWidth((node.type === 'SECTION' ? SECTION_HOVER_STROKE_WIDTH : 1) / r.zoom)
  r.auxStroke.setColor(r.outlineColor(node, graph))
  r.auxStroke.setPathEffect(null)
  canvas.save()
  canvas.concat(createSceneGeometry(graph, preview).screenMatrix(node, r))
  // A group has no shape of its own; its outline rounds where the layers it holds do.
  const radii = node.type === 'GROUP' ? groupCornerRadii(graph, node) : null
  if (radii) {
    const [tl, tr, br, bl] = radii
    canvas.drawRRect(
      new Float32Array([0, 0, node.width, node.height, tl, tl, tr, tr, br, br, bl, bl]),
      r.auxStroke
    )
  } else {
    r.strokeNodeShape(canvas, node, r.auxStroke)
  }
  canvas.restore()
}
