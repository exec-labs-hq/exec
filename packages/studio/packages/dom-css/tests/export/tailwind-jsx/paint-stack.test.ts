import { describe, expect, test } from 'bun:test'

import { sceneNodeToDesignDocument, type DesignElement } from '#dom-css/export'
import { compileTailwindCSS, designDocumentToSceneGraph, sceneNodesToTailwindJSX } from '#dom-css/index'
import type { Fill } from '@exec-studio/scene-graph'

import { makeGraph, pageId } from './helpers'

const FIRST = 'a'.repeat(40)
const SECOND = 'b'.repeat(40)
const solid = (opacity = 1): Fill => ({
  type: 'SOLID', color: { r: 0, g: 0, b: 0, a: 1 }, opacity, visible: true
})
const image = (hash = FIRST, overrides: Partial<Fill> = {}): Fill => ({
  type: 'IMAGE', imageHash: hash, imageScaleMode: 'FILL',
  color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true, ...overrides
})

function fixture(fills: Fill[], withChild = false) {
  const graph = makeGraph()
  graph.images.set(FIRST, new Uint8Array([1, 2, 3]))
  graph.images.set(SECOND, new Uint8Array([4, 5, 6]))
  const node = graph.createNode('FRAME', pageId(graph), {
    width: 100, height: 60, fills, cornerRadius: 8
  })
  if (withChild) graph.createNode('TEXT', node.id, { text: 'Overlay', width: 60, height: 20 })
  const resolved: string[] = []
  const imageSource = (hash: string) => {
    resolved.push(hash)
    return `media/${hash}.png`
  }
  const element = () => sceneNodeToDesignDocument(graph, node.id, { imageSource }).children[0] as DesignElement
  return { graph, node, resolved, imageSource, element }
}

function paints(element: DesignElement): DesignElement[] {
  return element.children.filter((child): child is DesignElement =>
    child.type === 'element' && !child.sourceSceneNodeId
  )
}

describe('visible image paint stacks', () => {
  test('generated image above an existing solid is emitted and resolved', () => {
    const f = fixture([solid(), image()])
    const element = f.element()
    expect(f.resolved).toEqual([FIRST])
    expect(paints(element).map((paint) => paint.inlineStyle?.['background-image'] ?? paint.inlineStyle?.['background-color']))
      .toEqual(['#000000', `url("media/${FIRST}.png")`])
    expect(element.attrs.src).toBeUndefined()
  })

  test('imported URL images remain above their CSS background color', () => {
    const graph = designDocumentToSceneGraph({
      type: 'document',
      children: [{
        type: 'element', tagName: 'img', attrs: { src: 'https://example.test/image.png' },
        children: [], inlineStyle: { width: '100px', height: '60px', 'background-color': 'red' }
      }]
    })
    const node = graph.getNode(graph.getPages()[0].childIds[0])!
    const element = sceneNodeToDesignDocument(graph, node.id).children[0] as DesignElement
    expect(paints(element)).toHaveLength(2)
    expect(paints(element)[1].inlineStyle?.['background-image']).toBe('url("https://example.test/image.png")')
  })

  test('hidden image never resolves or becomes a leaf image', () => {
    const f = fixture([image(FIRST, { visible: false }), solid()])
    const element = f.element()
    expect(f.resolved).toEqual([])
    expect(element.tagName).toBe('div')
    expect(element.attrs.src).toBeUndefined()
    expect(element.inlineStyle?.['background-color']).toBe('#000000')
  })

  test('zero-opacity images never resolve unused file assets', () => {
    const f = fixture([solid(), image(FIRST, { opacity: 0 })])
    const element = f.element()
    expect(f.resolved).toEqual([])
    expect(element.attrs.src).toBeUndefined()
    expect(element.inlineStyle?.['background-color']).toBe('#000000')
  })

  test('image and text overlay share a containing block with paints behind the text', () => {
    const f = fixture([image()], true)
    const element = f.element()
    expect(element.attrs.src).toBeUndefined()
    expect(element.inlineStyle).toMatchObject({ position: 'relative', isolation: 'isolate' })
    expect(paints(element)[0].inlineStyle).toMatchObject({
      position: 'absolute', inset: '0', 'z-index': '-1', 'pointer-events': 'none',
      'border-radius': 'inherit', 'background-image': `url("media/${FIRST}.png")`,
      'background-size': 'cover', 'background-position': 'center', 'background-repeat': 'no-repeat'
    })
    expect(element.children.at(-1)).toMatchObject({ type: 'element', children: [{ type: 'text', text: 'Overlay' }] })
  })

  test('multiple images retain painter order, fit, opacity and intervening solid overlay', () => {
    const f = fixture([image(), solid(0.25), image(SECOND, { imageScaleMode: 'FIT', opacity: 0.4 })])
    const stack = paints(f.element())
    expect(stack).toHaveLength(3)
    expect(stack[0].inlineStyle?.['background-image']).toContain(FIRST)
    expect(stack[1].inlineStyle?.['background-color']).toBe('rgba(0, 0, 0, 0.25)')
    expect(stack[2].inlineStyle).toMatchObject({
      'background-image': `url("media/${SECOND}.png")`, 'background-size': 'contain', opacity: '0.4'
    })
    expect(f.resolved).toEqual([FIRST, SECOND])
  })

  test('translucent leaf image paints do not fade the node or its border', () => {
    const f = fixture([solid(), image(FIRST, { opacity: 0.5 })])
    f.node.opacity = 0.8
    const element = f.element()
    expect(element.inlineStyle?.opacity).toBe('0.8')
    expect(paints(element)[1].inlineStyle?.opacity).toBe('0.5')
  })

  test('retains absolute positioning while isolating layered paints', () => {
    const f = fixture([image()], true)
    f.node.layoutPositioning = 'ABSOLUTE'
    const element = f.element()
    expect(element.inlineStyle?.position).toBe('absolute')
    expect(element.inlineStyle?.isolation).toBe('isolate')
  })

  test('exports working background classes for every paint layer', async () => {
    const f = fixture([solid(), image()], true)
    const jsx = sceneNodesToTailwindJSX(f.graph, [f.node.id], { imageSource: f.imageSource })
    expect(jsx).not.toMatch(/<(?:div|svg|p)[^>]*\bsrc=/)
    expect(jsx).toContain(FIRST)
    const classes = [...jsx.matchAll(/className=(?:"([^"]*)"|\{("(?:[^"\\]|\\.)*")\})/g)]
      .flatMap((match) => (match[1] ?? JSON.parse(match[2]) as string).split(/\s+/))
    const css = await compileTailwindCSS(classes)
    expect(css).toContain('background-image: url(')
    expect(css).toContain('z-index: calc(1 * -1)')
    expect(css).toContain('isolation: isolate')
  })
})
