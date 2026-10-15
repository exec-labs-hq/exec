import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { CanvasKit } from 'canvaskit-wasm'
import { SceneGraph } from '@exec-studio/scene-graph'
import { SkiaRenderer } from '#core/canvas/renderer'
import { createEditor, type Editor } from '#core/editor'
import * as geometry from '#core/geometry'
import { initCanvasKit } from '#core/io'
import { fontManager } from '#core/text/fonts'

let ck: CanvasKit
let bytes: ArrayBuffer
const owners: Array<{ editor: Editor; renderer: SkiaRenderer }> = []
beforeAll(async () => {
  ck = await initCanvasKit()
  const source = await readFile(new URL('../../../assets/Inter-Regular.ttf', import.meta.url))
  bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
})
afterEach(() => {
  for (const { editor, renderer } of owners.splice(0)) {
    editor.dispose()
    renderer.destroy()
  }
  fontManager.detachProvider()
  vi.restoreAllMocks()
})

async function fixture() {
  const graph = new SceneGraph()
  const page = graph.getPages()[0]
  const surface = ck.MakeSurface(256, 256)
  if (!surface) throw new Error('CanvasKit surface unavailable')
  const renderer = new SkiaRenderer(ck, surface)
  const editor = createEditor({ graph, getViewportSize: () => ({ width: 256, height: 256 }) })
  owners.push({ editor, renderer })
  vi.spyOn(fontManager, 'loadFont').mockResolvedValue(bytes)
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(bytes)
  await renderer.loadFonts()
  editor.setCanvasKit(ck, renderer)
  const render = () => renderer.renderFromEditorState(editor.state, graph, null, 256, 256, false)
  const pixels = () => {
    const image = renderer.surface.makeImageSnapshot()
    try {
      const result = image.readPixels(0, 0, {
        alphaType: ck.AlphaType.Unpremul,
        colorType: ck.ColorType.RGBA_8888,
        colorSpace: ck.ColorSpace.SRGB,
        width: 256,
        height: 256
      })
      if (!result) throw new Error('CanvasKit pixels unavailable')
      return createHash('sha256').update(new Uint8Array(result.buffer, result.byteOffset, result.byteLength)).digest('hex')
    } finally { image.delete() }
  }
  return { graph, page, editor, renderer, render, pixels }
}

function evidence(name: string, hashes: Record<string, string>) {
  if (process.env.EXEC_CANVAS_PIXEL_EVIDENCE === '1') {
    process.stdout.write(`CANVAS_PIXEL_CONTROL ${JSON.stringify({ name, hashes })}\n`)
  }
}

test('real picture-hit rendering allocates no geometry for four empty label collections during pan and zoom', async () => {
  const { graph, page, editor, renderer, render, pixels } = await fixture()
  graph.createNode('RECTANGLE', page.id, {
    x: 60, y: 60, width: 80, height: 80,
    fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.8, a: 1 }, opacity: 1, visible: true }]
  })
  render()
  expect(renderer.fontsLoaded).toBe(true)
  const picture = renderer.scenePicture
  expect(picture).not.toBeNull()
  const factory = vi.spyOn(geometry, 'createSceneGeometry')
  const calls: number[] = []
  const hashes: Record<string, string> = {}
  for (const [name, action] of [
    ['stationary', () => {}],
    ['pan', () => editor.pan(12, 8)],
    ['zoom', () => editor.setZoomAroundPoint(1.25, 128, 128)]
  ] as const) {
    factory.mockClear()
    action()
    render()
    calls.push(factory.mock.calls.length)
    hashes[name] = pixels()
    expect(renderer.scenePicture).toBe(picture)
  }
  evidence('empty-collections', hashes)
  expect(calls).toEqual([0, 0, 0])
})

test('selection and node edits still change native pixels and an empty collection returns a fresh result', async () => {
  const { graph, page, editor, renderer, render, pixels } = await fixture()
  const node = graph.createNode('RECTANGLE', page.id, {
    x: 60, y: 60, width: 80, height: 80,
    fills: [{ type: 'SOLID', color: { r: 0.2, g: 0.5, b: 0.8, a: 1 }, opacity: 1, visible: true }]
  })
  render()
  const ordinary = pixels()
  const viewport = renderer.worldViewport
  expect(renderer.labelCache.getFrames(graph, viewport)).toEqual([])
  expect(renderer.labelCache.getFrames(graph, viewport)).not.toBe(renderer.labelCache.getFrames(graph, viewport))
  editor.select([node.id])
  render()
  const selected = pixels()
  expect(selected).not.toBe(ordinary)
  editor.clearSelection()
  render()
  expect(pixels()).toBe(ordinary)
  graph.updateNode(node.id, { width: 110 })
  render()
  const edited = pixels()
  expect(edited).not.toBe(ordinary)
  graph.updateNode(node.id, { width: 80 })
  render()
  expect(pixels()).toBe(ordinary)
  evidence('selection-and-edit', { ordinary, selected, edited })
})

test('mixed and nonempty labels preserve viewport, preview, document and page invalidation and native pixels', async () => {
  const { graph, page, editor, renderer, render, pixels } = await fixture()
  const frame = graph.createNode('FRAME', page.id, { name: 'Card', x: 30, y: 55, width: 100, height: 60 })
  render()
  const mixed = pixels()
  expect(renderer.labelCache.getAllFrames().map(item => item.nodeId)).toEqual([frame.id])
  expect(renderer.labelCache.getAllSections()).toEqual([])
  const section = graph.createNode('SECTION', page.id, { name: 'Section', x: 145, y: 55, width: 90, height: 60 })
  const component = graph.createNode('COMPONENT', page.id, { name: 'Button', x: 30, y: 160, width: 80, height: 60 })
  const set = graph.createNode('COMPONENT_SET', page.id, { name: 'Variants', x: 145, y: 160, width: 90, height: 60 })
  render()
  const allLabels = pixels()
  expect(allLabels).not.toBe(mixed)
  const cache = renderer.labelCache
  const viewport = renderer.worldViewport
  expect(cache.getFrames(graph, viewport).map(item => item.node.id)).toEqual([frame.id])
  expect(cache.getSections(graph, viewport).map(item => item.node.id)).toEqual([section.id])
  expect(cache.getComponents(graph, viewport).map(item => item.node.id)).toEqual([component.id, set.id])
  expect(cache.getComponentSets(graph, viewport).map(item => item.node.id)).toEqual([set.id])
  const factory = vi.spyOn(geometry, 'createSceneGeometry')
  cache.getFrames(graph, viewport)
  expect(factory).toHaveBeenCalledTimes(1)
  const ordinaryOrigin = cache.getFrames(graph, viewport)[0].absX
  editor.setRotationPreview({ nodeId: frame.id, angle: 90 })
  render()
  expect(cache.getFrames(graph, viewport, editor.state.rotationPreview)[0].absX).not.toBe(ordinaryOrigin)
  const preview = pixels()
  expect(preview).not.toBe(allLabels)
  editor.setRotationPreview(null)
  render()
  expect(pixels()).toBe(allLabels)
  graph.updateNode(frame.id, { name: 'Renamed' })
  render()
  const renamed = pixels()
  expect(renamed).not.toBe(allLabels)
  graph.updateNode(frame.id, { name: 'Card' })
  render()
  expect(pixels()).toBe(allLabels)
  editor.setZoomAroundPoint(0.75, 128, 128)
  render()
  const zoomed = pixels()
  expect(zoomed).not.toBe(allLabels)
  editor.setZoomAroundPoint(1, 128, 128)
  editor.pan(-1000, -1000)
  render()
  expect(cache.getAllFrames()).toHaveLength(1)
  expect(cache.getFrames(graph, renderer.worldViewport)).toEqual([])
  editor.pan(1000, 1000)
  render()
  expect(pixels()).toBe(allLabels)
  const emptyPage = graph.addPage('Empty')
  await editor.switchPage(emptyPage.id)
  render()
  expect(cache.getAllFrames()).toEqual([])
  expect(cache.getAllSections()).toEqual([])
  expect(cache.getAllComponents()).toEqual([])
  expect(cache.getComponentSets(graph, renderer.worldViewport)).toEqual([])
  const empty = pixels()
  expect(empty).not.toBe(allLabels)
  await editor.switchPage(page.id)
  render()
  expect(pixels()).toBe(allLabels)
  evidence('nonempty-and-mixed', { mixed, allLabels, preview, renamed, zoomed, empty })
})
