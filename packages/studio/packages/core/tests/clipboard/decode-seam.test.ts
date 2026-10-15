import { beforeAll, describe, expect, test } from 'bun:test'

import { deflateSync, inflateSync } from 'fflate'
import { fromUint8Array } from 'js-base64'

import {
  buildFigmaClipboardHTML,
  buildOpenPencilClipboardHTML,
  parseFigmaClipboard,
  parseOpenPencilClipboard,
  prefetchFigmaSchema
} from '@exec-studio/core/clipboard'
import { ClipboardLimitError, type ClipboardDecode } from '@exec-studio/fig/clipboard'
import { SceneGraph } from '@exec-studio/scene-graph'

function sample() {
  const graph = new SceneGraph()
  const node = graph.createNode('RECTANGLE', graph.getPages()[0].id, { name: 'Card', x: 5, y: 6 })
  return { graph, node }
}

const refuse: ClipboardDecode = () => {
  throw new ClipboardLimitError()
}

describe('bounded clipboard decoder injection', () => {
  beforeAll(prefetchFigmaSchema)

  test('OpenPencil: an injected decoder replaces the unbounded inflate', () => {
    const { graph, node } = sample()
    const calls: string[] = []
    const decode: ClipboardDecode = (format, bytes) => {
      calls.push(format)
      return inflateSync(bytes)
    }
    const parsed = parseOpenPencilClipboard(buildOpenPencilClipboardHTML([node], graph), decode)
    expect(calls).toEqual(['deflate'])
    expect(parsed?.nodes[0]).toMatchObject({ type: 'RECTANGLE', name: 'Card' })
  })

  test('OpenPencil: a limit refusal is not treated as the legacy raw fallback or as invalid data', () => {
    const { graph, node } = sample()
    expect(() =>
      parseOpenPencilClipboard(buildOpenPencilClipboardHTML([node], graph), refuse)
    ).toThrow(ClipboardLimitError)
  })

  test('OpenPencil: other decoder failures keep the legacy raw fallback', () => {
    const raw = new TextEncoder().encode(
      JSON.stringify({ format: 'openpencil/v1', nodes: [{ id: '0:1', type: 'RECTANGLE' }] })
    )
    const html = `<!--(openpencil)${fromUint8Array(raw)}(/openpencil)-->`
    const decode: ClipboardDecode = () => {
      throw new Error('not deflate')
    }
    expect(parseOpenPencilClipboard(html, decode)?.nodes).toHaveLength(1)
  })

  test('OpenPencil: a legitimate large payload still parses without a decoder', () => {
    const payload = JSON.stringify({ format: 'openpencil/v1', nodes: [] })
    const html = `<!--(openpencil)${fromUint8Array(deflateSync(new TextEncoder().encode(payload)))}(/openpencil)-->`
    expect(parseOpenPencilClipboard(html)?.nodes).toEqual([])
  })

  test('Figma: the decoder sees the schema chunk and the data chunk, and a limit refusal propagates', async () => {
    const { graph, node } = sample()
    const html = await buildFigmaClipboardHTML([node], graph)
    expect(html).toBeTruthy()
    const calls: string[] = []
    const decode: ClipboardDecode = (format, bytes) => {
      calls.push(format)
      return inflateSync(bytes)
    }
    const parsed = await parseFigmaClipboard(html!, decode)
    expect(parsed?.nodes.length).toBeGreaterThan(0)
    expect(calls.length).toBe(2)
    await expect(parseFigmaClipboard(html!, refuse)).rejects.toThrow(ClipboardLimitError)
  })

  test('Figma: an ordinary decoder failure still means unrecognized content', async () => {
    const { graph, node } = sample()
    const html = await buildFigmaClipboardHTML([node], graph)
    const decode: ClipboardDecode = () => {
      throw new Error('bad data')
    }
    expect(await parseFigmaClipboard(html!, decode)).toBeNull()
  })
})
