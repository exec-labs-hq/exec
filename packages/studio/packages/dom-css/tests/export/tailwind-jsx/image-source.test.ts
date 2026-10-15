import { describe, expect, test } from 'bun:test'

import { sceneNodesToTailwindJSX } from '#dom-css/index'

import { makeGraph, pageId } from './helpers'

const HASH = 'a'.repeat(40)

function imageNode() {
  const graph = makeGraph()
  graph.images.set(HASH, new Uint8Array([1, 2, 3]))
  const node = graph.createNode('RECTANGLE', pageId(graph), {
    width: 100,
    height: 50,
    fills: [
      {
        type: 'IMAGE',
        imageHash: HASH,
        imageScaleMode: 'FILL',
        color: { r: 1, g: 1, b: 1, a: 1 },
        opacity: 1,
        visible: true
      }
    ]
  })
  return { graph, id: node.id }
}

describe('image source in Tailwind JSX', () => {
  test('inlines the image bytes by default', () => {
    const { graph, id } = imageNode()
    expect(sceneNodesToTailwindJSX(graph, [id])).toContain('src="data:image/png;base64,AQID"')
  })

  test('uses the resolver result instead of the bytes', () => {
    const { graph, id } = imageNode()
    const jsx = sceneNodesToTailwindJSX(graph, [id], {
      imageSource: (hash) => `media/aa/${hash}.png`
    })
    expect(jsx).toContain(`src="media/aa/${HASH}.png"`)
    expect(jsx).not.toContain('base64')
  })

  test('falls back to the bytes for an image the resolver does not know', () => {
    const { graph, id } = imageNode()
    const jsx = sceneNodesToTailwindJSX(graph, [id], { imageSource: () => undefined })
    expect(jsx).toContain('src="data:image/png;base64,AQID"')
  })
})
