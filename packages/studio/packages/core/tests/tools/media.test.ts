import { describe, expect, test } from 'bun:test'

import { FigmaAPI } from '#core/figma-api'
import { describe as describeTool } from '#core/tools/describe'
import { getNode } from '#core/tools/read/nodes'
import { SceneGraph, type Fill } from '@exec-studio/scene-graph'

const HASH = '2fb3971d5765f42a2e612080fa9391cabe81bfc4'
const FILE = `media/2f/${HASH}.png`

const image = (imageHash: string, visible = true): Fill => ({
  type: 'IMAGE',
  imageHash,
  imageScaleMode: 'FILL',
  color: { r: 1, g: 1, b: 1, a: 1 },
  opacity: 1,
  visible
})

/** A frame holding one layer per case, with a host that knows only HASH. */
function setup() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0].id
  const frame = graph.createNode('FRAME', page, { name: 'Hero', width: 300, height: 200 })
  const make = (name: string, fills: Fill[], state?: string) =>
    graph.createNode('RECTANGLE', frame.id, {
      name,
      width: 50,
      height: 50,
      fills,
      pluginData: state ? [{ pluginId: 'studio', key: 'generationState', value: state }] : []
    })
  const ready = make('ready', [image(HASH)], 'done')
  const hidden = make('hidden', [image(HASH, false)])
  const unknown = make('unknown', [image('b'.repeat(40))])
  const pending = make('pending', [], 'pending')
  const running = make('running', [], 'running')
  const failed = make('failed', [], 'failed')
  const figma = new FigmaAPI(graph)
  figma.mediaPath = (hash) => (hash === HASH ? FILE : undefined)
  return { graph, figma, frame, ready, hidden, unknown, pending, running, failed }
}

const childOf = (result: Record<string, unknown>, id: string) =>
  (result.children as Record<string, unknown>[]).find((child) => child.id === id)

describe('image files in read tools', () => {
  test('describe names the file behind a ready image and marks pending and failed ones', () => {
    const { figma, frame, ready, hidden, unknown, pending, running, failed } = setup()
    const result = describeTool.execute(figma, { id: frame.id }) as Record<string, unknown>
    expect(childOf(result, ready.id)).toMatchObject({ media: [FILE] })
    expect(childOf(result, ready.id)).not.toHaveProperty('generation')
    expect(childOf(result, hidden.id)).not.toHaveProperty('media')
    expect(childOf(result, unknown.id)).not.toHaveProperty('media')
    expect(childOf(result, pending.id)).toMatchObject({ generation: 'pending' })
    expect(childOf(result, running.id)).toMatchObject({ generation: 'pending' })
    expect(childOf(result, failed.id)).toMatchObject({ generation: 'failed' })
  })

  test('describe of the image layer itself carries the same fields', () => {
    const { figma, ready, pending } = setup()
    expect(describeTool.execute(figma, { id: ready.id })).toMatchObject({ media: [FILE] })
    expect(describeTool.execute(figma, { id: pending.id })).toMatchObject({ generation: 'pending' })
  })

  test('get_node adds the same fields to the node and its children', () => {
    const { figma, frame, ready, failed } = setup()
    const result = getNode.execute(figma, { id: frame.id }) as Record<string, unknown>
    expect(childOf(result, ready.id)).toMatchObject({ media: [FILE] })
    expect(childOf(result, failed.id)).toMatchObject({ generation: 'failed' })
    expect(result).not.toHaveProperty('media')
  })

  test('without a host hook, files are omitted but a pending image is still reported', () => {
    const { figma, frame, ready, pending } = setup()
    figma.mediaPath = undefined
    const result = describeTool.execute(figma, { id: frame.id }) as Record<string, unknown>
    expect(childOf(result, ready.id)).not.toHaveProperty('media')
    expect(childOf(result, pending.id)).toMatchObject({ generation: 'pending' })
  })
})
