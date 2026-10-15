import { expect, test } from 'bun:test'

import { SceneGraph } from '@exec-studio/scene-graph'

import { describeVisual } from '../../../src/tools/describe/summaries'

// An agent verifies generated images through describe; an image fill must not be invisible to it.
test('reports an image fill alongside the solid fill beneath it', () => {
  const graph = new SceneGraph()
  const node = graph.createNode('RECTANGLE', graph.getPages()[0].id, {
    fills: [
      { type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, opacity: 1, visible: true },
      {
        type: 'IMAGE',
        imageHash: 'abc',
        imageScaleMode: 'FILL',
        color: { r: 1, g: 1, b: 1, a: 1 },
        opacity: 1,
        visible: true
      }
    ]
  })
  expect(describeVisual(node, graph)).toBe('#000000 fill, image fill')
})
