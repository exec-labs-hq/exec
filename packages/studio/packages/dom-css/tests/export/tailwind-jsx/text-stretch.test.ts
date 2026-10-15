import { describe, expect, test } from 'bun:test'

import { sceneNodeToDesignDocument, type DesignElement } from '#dom-css/export'
import { sceneNodesToTailwindJSX } from '#dom-css/index'

import { makeGraph, pageId } from './helpers'

describe('text cross-axis alignment', () => {
  test('nested Fill-width text keeps its stretch after fixed width is removed', () => {
    const graph = makeGraph()
    const outer = graph.createNode('FRAME', pageId(graph), {
      width: 400, height: 300, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN'
    })
    const inner = graph.createNode('FRAME', outer.id, {
      width: 300, height: 200, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN'
    })
    graph.createNode('TEXT', inner.id, {
      width: 300, height: 40, text: 'A paragraph that fills the available width.',
      layoutAlignSelf: 'STRETCH', textAutoResize: 'HEIGHT'
    })
    const document = sceneNodeToDesignDocument(graph, outer.id)
    const innerElement = (document.children[0] as DesignElement).children[0] as DesignElement
    const text = innerElement.children[0] as DesignElement
    expect(innerElement.inlineStyle?.['align-items']).toBe('flex-start')
    expect(text.inlineStyle?.width).toBeUndefined()
    expect(text.inlineStyle?.['align-self']).toBe('stretch')
    expect(sceneNodesToTailwindJSX(graph, [outer.id])).toContain('self-stretch')
  })

  test('center alignment survives the text projection without dropping its fixed width', () => {
    const graph = makeGraph()
    const parent = graph.createNode('FRAME', pageId(graph), {
      width: 300, height: 200, layoutMode: 'VERTICAL', counterAxisAlign: 'MIN'
    })
    const node = graph.createNode('TEXT', parent.id, {
      width: 80, height: 20, text: 'Centered', layoutAlignSelf: 'CENTER', textAutoResize: 'NONE'
    })
    const element = sceneNodeToDesignDocument(graph, node.id).children[0] as DesignElement
    expect(element.inlineStyle?.width).toBe('80px')
    expect(element.inlineStyle?.['align-self']).toBe('center')
  })
})
