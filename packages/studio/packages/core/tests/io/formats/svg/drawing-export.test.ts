import { expect, test } from 'vitest'
import { SceneGraph } from '@exec-studio/scene-graph'
import { colorToFill } from '@exec-studio/scene-graph/color'
import { renderNodesToSVG } from '@exec-studio/core/io/formats/svg'
import { sketchBindingPatch } from '@exec-studio/core/sketch'

test('a selected arrow in a rotated frame uses the line origin and exports only its resolved end head', () => {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const frame = graph.createNode('FRAME', page.id, { x: 150, y: 140, width: 200, height: 100, rotation: 30 })
  const arrow = graph.createNode('LINE', frame.id, {
    x: 10, y: 30, width: 100, rotation: 10, fills: [],
    strokes: [{ ...colorToFill('#123456'), align: 'CENTER', cap: 'ARROW_LINES', weight: 2 }]
  })
  graph.updateNode(arrow.id, sketchBindingPatch(arrow, { start: null, end: frame.id }))
  const output = renderNodesToSVG(graph, page.id, [arrow.id])!
  expect(output).toContain('rotate(40, 0, 0)')
  expect(output.match(/<line\b/g)).toHaveLength(3)
  expect(output).not.toContain(frame.id)
})
