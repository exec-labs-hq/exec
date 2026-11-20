import type { Canvas } from 'canvaskit-wasm'
import type { SceneNode, Stroke } from '@exec-studio/scene-graph'
import { collectArrowEndpoints, lineArrowEndpoints, type ArrowEndpoint } from '@exec-studio/scene-graph/arrow-caps'
import type { Color } from '@exec-studio/scene-graph/primitives'

import { sketchBindings } from '#core/sketch/connectors'
import type { SkiaRenderer } from './renderer'
import { drawArrowHeads } from './strokes'

/** Draw after the shaft so alignment, dashed paths and filled shapes retain their arrowheads. */
export function drawNodeArrowHeads(
  r: SkiaRenderer,
  canvas: Canvas,
  node: SceneNode,
  stroke: Stroke,
  color: Color
): void {
  const cap = stroke.cap ?? node.strokeCap
  let endpoints: ArrowEndpoint[] = []
  if (node.type === 'LINE') {
    endpoints = lineArrowEndpoints(node.width, node.height, cap)
    if (endpoints.length && sketchBindings(node)) endpoints = endpoints.slice(-1)
  } else if (node.type === 'VECTOR' && node.vectorNetwork) {
    endpoints = collectArrowEndpoints(node.vectorNetwork, cap)
  }
  if (endpoints.length) drawArrowHeads(r, canvas, endpoints, stroke.weight, color, stroke.opacity)
}
