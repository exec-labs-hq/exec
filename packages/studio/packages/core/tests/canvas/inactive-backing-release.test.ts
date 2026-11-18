import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { CanvasKit, Image, Path, SkPicture, Surface } from 'canvaskit-wasm'

import { SkiaRenderer } from '#core/canvas/renderer'
import { createEditor } from '#core/editor'
import { initCanvasKit } from '#core/io'
import { getTextMeasurer } from '#core/layout'
import { fontManager } from '#core/text/fonts'

let ck: CanvasKit
let fontBytes: ArrayBuffer
const renderers: SkiaRenderer[] = []
const editors: Array<ReturnType<typeof createEditor>> = []

beforeAll(async () => {
  ck = await initCanvasKit()
  const source = await readFile(new URL('../../assets/Inter-Regular.ttf', import.meta.url))
  fontBytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
})

afterEach(() => {
  for (const editor of editors.splice(0)) editor.dispose()
  for (const renderer of renderers.splice(0)) renderer.destroy()
  fontManager.detachProvider()
  vi.restoreAllMocks()
})

function makeEditor() {
  const editor = createEditor()
  editors.push(editor)
  return editor
}

function createRenderer(width = 200, height = 150): SkiaRenderer {
  const surface = ck.MakeSurface(width, height)
  if (!surface) throw new Error('CanvasKit surface unavailable')
  const value = new SkiaRenderer(ck, surface)
  renderers.push(value)
  return value
}

function makePicture(): SkPicture {
  const recorder = new ck.PictureRecorder()
  const canvas = recorder.beginRecording(ck.LTRBRect(0, 0, 32, 32))
  const paint = new ck.Paint()
  canvas.drawRect(ck.LTRBRect(0, 0, 16, 16), paint)
  paint.delete()
  const picture = recorder.finishRecordingAsPicture()
  recorder.delete()
  return picture
}

function makeSnapshotImage(): Image {
  const offscreen = ck.MakeSurface(16, 16)
  if (!offscreen) throw new Error('Offscreen surface unavailable')
  try {
    return offscreen.makeImageSnapshot()
  } finally {
    offscreen.delete()
  }
}

test('releaseInactiveBacking drops retained pictures, backing textures, previews, images, labels and paths', async () => {
  vi.spyOn(fontManager, 'loadFont').mockResolvedValue(fontBytes)
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(fontBytes)

  const editor = makeEditor()
  const renderer = createRenderer()
  editor.setCanvasKit(ck, renderer)
  await renderer.loadFonts()

  const page = editor.graph.getPages()[0]
  editor.graph.createNode('FRAME', page.id, {
    name: 'Dashboard Frame',
    x: 10,
    y: 20,
    width: 120,
    height: 80
  })

  renderer.renderFromEditorState(editor.state, editor.graph, null, 200, 150)

  const scenePic = renderer.scenePicture
  expect(scenePic).not.toBeNull()

  const backingImage = makeSnapshotImage()
  const buildSurface: Surface | null = ck.MakeSurface(32, 32)
  if (!buildSurface) throw new Error('Build surface unavailable')
  const nodePic = makePicture()
  const subtreePic = makePicture()
  const cachedImage = makeSnapshotImage()
  const builder = new ck.PathBuilder()
  builder.addRect(ck.LTRBRect(0, 0, 10, 10))
  const cachedPath: Path = builder.detachAndDelete()

  const backingGeom = {
    pageId: page.id, sceneVersion: 1, positionPreviewVersion: 0,
    fontGeneration: renderer.fontGeneration, anchorPanX: 0, anchorPanY: 0,
    marginDeviceX: 0, marginDeviceY: 0, panX: 0, panY: 0, zoom: 1,
    width: 16, height: 16, dpr: 1, worldX: 0, worldY: 0, worldWidth: 16, worldHeight: 16
  }
  renderer.sceneBacking = { ...backingGeom, image: backingImage }
  renderer.sceneBackingBuild = {
    ...backingGeom, surface: buildSurface, graph: editor.graph, childIds: [], index: 0, startedAt: 0
  }
  renderer.sceneBackingNeedsCrispRender = true
  renderer.sceneBackingPreviewUntil = 42_000
  renderer.sceneBackingAllocationFailed = true
  renderer.nodePictureCache.set('node-a', nodePic)
  renderer.subtreePictureCache.set('sub-a', {
    picture: subtreePic,
    pageId: page.id,
    sceneVersion: 1,
    positionPreviewVersion: 0,
    fontGeneration: 0
  })
  renderer.imageCache.set('img-hash', cachedImage)
  renderer.vectorPathCache.set('vec-a', [cachedPath])
  const transientPic = makePicture()
  renderer.transientPreviews.set('node-a', {
    graph: editor.graph,
    pageId: page.id,
    picture: transientPic
  })

  let releaseDecode!: () => void
  renderer.imagePreviews.setDecoder({
    decode: () =>
      new Promise((resolve) => {
        releaseDecode = () =>
          resolve({ bytes: new Uint8Array([1, 2, 3]), originalWidth: 64, originalHeight: 64 })
      }),
    destroy: vi.fn()
  })
  editor.graph.images.set('preview-hash', new Uint8Array(64))
  renderer.imagePreviews.get(editor.graph, 'preview-hash', 128)
  expect(renderer.labelParagraphCache.size()).toBeGreaterThan(0)

  renderer.releaseInactiveBacking()

  expect(scenePic!.isDeleted()).toBe(true)
  expect(backingImage.isDeleted()).toBe(true)
  expect(buildSurface.isDeleted()).toBe(true)
  expect(nodePic.isDeleted()).toBe(true)
  expect(subtreePic.isDeleted()).toBe(true)
  expect(cachedImage.isDeleted()).toBe(true)
  expect(cachedPath.isDeleted()).toBe(true)

  expect(renderer.scenePicture).toBeNull()
  expect(renderer.scenePicturePositionPreviewVersion).toBe(-1)
  expect(renderer.scenePicturePageId).toBeNull()
  expect(renderer.sceneBacking).toBeNull()
  expect(renderer.sceneBackingBuild).toBeNull()
  expect(renderer.sceneBackingNeedsCrispRender).toBe(false)
  expect(renderer.sceneBackingPreviewUntil).toBe(0)
  expect(renderer.sceneBackingAllocationFailed).toBe(false)
  expect(renderer.transientPreviews.size).toBe(0)
  expect(renderer.imageCache.size).toBe(0)
  expect(renderer.labelParagraphCache.size()).toBe(0)
  expect(renderer.vectorPathCache.size).toBe(0)
  expect(renderer.imageMemoryGraph).toBeNull()
  expect(renderer.imageMemoryPage).toBeNull()
  expect(renderer.imagePreviews.enabled).toBe(true)
  expect(renderer.isDestroyed()).toBe(false)

  releaseDecode?.()
  transientPic.delete()
  renderer.renderFromEditorState(editor.state, editor.graph, null, 200, 150)
  expect(renderer.scenePicture).not.toBeNull()
  expect(renderer.imageMemoryGraph).toBe(editor.graph)

  editor.dispose()
  renderer.destroy()
  expect(() => renderer.releaseInactiveBacking()).not.toThrow()
})

test('releaseSurfaceBacking deletes SkSurface once, guards render, preserves CPU text measurement and avoids double-free on replace or destroy', async () => {
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(fontBytes)
  fontManager.markLoaded('Inter', 'Regular', fontBytes)

  const editor = makeEditor()
  const renderer = createRenderer(160, 120)
  const surface1 = renderer.surface
  const delete1 = vi.spyOn(surface1, 'delete')
  const flush1 = vi.spyOn(surface1, 'flush')
  editor.setCanvasKit(ck, renderer)
  await renderer.loadFonts()

  const page = editor.graph.getPages()[0]
  const text = editor.graph.createNode('TEXT', page.id, {
    text: 'CPU paragraph measurement',
    textAutoResize: 'WIDTH_AND_HEIGHT'
  })
  renderer.renderFromEditorState(editor.state, editor.graph, null, 160, 120)
  expect(renderer.scenePicture).not.toBeNull()
  flush1.mockClear()

  renderer.releaseSurfaceBacking()
  renderer.releaseSurfaceBacking()
  expect(flush1).toHaveBeenCalledOnce()
  expect(delete1).toHaveBeenCalledOnce()
  expect(surface1.isDeleted()).toBe(true)
  expect(renderer.surfaceReleased).toBe(true)
  expect(renderer.scenePicture).toBeNull()

  // Rendering while surfaceReleased is a no-op, while CPU text measurement still works with loaded fonts.
  renderer.renderFromEditorState(editor.state, editor.graph, null, 160, 120)
  renderer.render(editor.graph, new Set())
  expect(renderer.scenePicture).toBeNull()
  expect(renderer.measureTextNode(text)).toMatchObject({
    width: expect.any(Number),
    height: expect.any(Number)
  })

  const surface2 = ck.MakeSurface(160, 120)!
  const delete2 = vi.spyOn(surface2, 'delete')
  renderer.replaceSurface(surface2)
  expect(delete1).toHaveBeenCalledOnce()
  expect(renderer.surfaceReleased).toBe(false)
  renderer.renderFromEditorState(editor.state, editor.graph, null, 160, 120)
  expect(renderer.scenePicture).not.toBeNull()

  renderer.releaseSurfaceBacking()
  expect(delete2).toHaveBeenCalledOnce()
  renderer.destroy()
  expect(delete2).toHaveBeenCalledOnce()
  editor.dispose()
})

test('multi-renderer Editor keeps TextEditor synced and delegates installTextMeasurer to live renderer without use-after-free', async () => {
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(fontBytes)
  fontManager.markLoaded('Inter', 'Regular', fontBytes)

  const editor = makeEditor()
  const first = createRenderer(120, 90)
  const second = createRenderer(120, 90)
  await first.loadFonts()
  await second.loadFonts()
  const page = editor.graph.getPages()[0]
  const frame = editor.graph.createNode('FRAME', page.id, {
    layoutMode: 'VERTICAL',
    primaryAxisSizing: 'HUG',
    counterAxisSizing: 'HUG'
  })
  const textNode = editor.graph.createNode('TEXT', frame.id, {
    text: 'Hello Exec',
    textAutoResize: 'WIDTH_AND_HEIGHT',
    width: 0,
    height: 0
  })

  editor.setCanvasKit(ck, first)
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBe(first)

  editor.setCanvasKit(ck, second)
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBe(second)

  const measureFirst = vi.spyOn(first, 'measureTextNode')
  const measureSecond = vi.spyOn(second, 'measureTextNode').mockImplementation(() => {
    throw new Error('Destroyed renderer must not be called for text measurement')
  })

  editor.removeCanvasRenderer(second)
  second.destroy()
  expect(editor.renderer).toBe(first)
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBe(first)

  editor.runLayoutForNode(frame.id)
  expect(measureSecond).not.toHaveBeenCalled()
  expect(measureFirst).toHaveBeenCalled()
  expect(measureFirst.mock.results[0]?.value).toMatchObject({
    width: expect.any(Number),
    height: expect.any(Number)
  })
  expect(textNode.width).toBeGreaterThan(0)
  expect(textNode.height).toBeGreaterThan(0)

  editor.removeCanvasRenderer(first)
  expect(editor.renderer).toBeNull()
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBeNull()
  expect(getTextMeasurer()).toBeNull()

  editor.setCanvasKit(ck, first)
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBe(first)

  editor.dispose()
  expect(Reflect.get(editor.textEditor!, 'renderer')).toBeNull()
  expect(getTextMeasurer()).toBeNull()
})
