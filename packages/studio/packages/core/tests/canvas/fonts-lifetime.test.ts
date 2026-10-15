import { readFile } from 'node:fs/promises'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import type { CanvasKit, Typeface } from 'canvaskit-wasm'
import { initCanvasKit } from '#core/io'
import { SkiaRenderer } from '#core/canvas/renderer'
import { fontManager } from '#core/text/fonts'

let ck: CanvasKit
let bytes: ArrayBuffer
const renderers: SkiaRenderer[] = []
const handles: Typeface[] = []

beforeAll(async () => {
  ck = await initCanvasKit()
  const source = await readFile(new URL('../../assets/Inter-Regular.ttf', import.meta.url))
  bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
})
afterEach(() => {
  for (const renderer of renderers.splice(0)) renderer.destroy()
  for (const handle of handles.splice(0)) if (!handle.isDeleted()) handle.delete()
  fontManager.detachProvider()
  vi.restoreAllMocks()
})

function renderer() {
  const surface = ck.MakeSurface(64, 64)
  if (!surface) throw new Error('CanvasKit surface unavailable')
  const value = new SkiaRenderer(ck, surface)
  renderers.push(value)
  return value
}
function captureFonts() {
  vi.spyOn(fontManager, 'loadFont').mockResolvedValue(bytes)
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(bytes)
  const make = ck.Typeface.MakeFreeTypeFaceFromData.bind(ck.Typeface)
  vi.spyOn(ck.Typeface, 'MakeFreeTypeFaceFromData').mockImplementation(data => {
    const face = make(data)
    if (face) handles.push(face)
    return face
  })
}
function drawLazyHud(value: SkiaRenderer) {
  value.profiler.setVisible(true)
  value.profiler.drawHUD(value.surface.getCanvas(), false)
  value.surface.flush()
}

test('real loadFonts releases its Typeface when the HUD was never enabled', async () => {
  captureFonts()
  const value = renderer()
  await value.loadFonts()
  expect(handles).toHaveLength(1)
  expect(value.textFont?.getGlyphIDs('Exec').length).toBe(4)
  value.destroy()
  value.destroy()
  expect(handles[0].isDeleted()).toBe(true)
})

test('replacement releases the old handle while live and lazy HUDs retain valid Fonts', async () => {
  captureFonts()
  const value = renderer()
  await value.loadFonts()
  drawLazyHud(value)
  await value.loadFonts()
  expect(handles).toHaveLength(2)
  expect(handles[0].isDeleted()).toBe(true)
  expect(handles[1].isDeleted()).toBe(false)
  expect(() => drawLazyHud(value)).not.toThrow()
  value.profiler.setTypeface(handles[1])
  expect(handles[1].isDeleted()).toBe(false)
  expect(() => drawLazyHud(value)).not.toThrow()
  value.destroy()
  expect(handles[1].isDeleted()).toBe(true)
})

test('a load settling after destroy cannot allocate a Typeface', async () => {
  captureFonts()
  let finish!: (data: ArrayBuffer) => void
  vi.mocked(fontManager.loadFont).mockReturnValue(new Promise(resolve => { finish = resolve }))
  const value = renderer()
  const pending = value.loadFonts()
  value.destroy()
  finish(bytes)
  await pending
  expect(handles).toHaveLength(0)
  expect(value.fontProvider).toBeNull()
})

test('replacement before first HUD creation preserves lazy drawing and independent native Fonts', async () => {
  captureFonts()
  const value = renderer()
  await value.loadFonts()
  const independent = new ck.Font(handles[0], 14)
  try {
    await value.loadFonts()
    expect(handles[0].isDeleted()).toBe(true)
    expect(independent.getGlyphIDs('Exec').length).toBe(4)
    expect(() => drawLazyHud(value)).not.toThrow()
    value.destroy()
    expect(handles[1].isDeleted()).toBe(true)
    expect(independent.getGlyphIDs('Exec').length).toBe(4)
  } finally { independent.delete() }
})

test('nonbrowser registration fulfills null without allocating a browser face', async () => {
  expect(await fontManager.registerFontInBrowser('Inter', 'Regular', new ArrayBuffer(0))).toBeNull()
})

test('reloading one real renderer retires only its old provider and preserves the other pane', async () => {
  captureFonts()
  expect(fontManager.providerFor(ck)).toBeNull()
  const first = renderer()
  const second = renderer()
  await first.loadFonts()
  const retired = first.fontProvider
  await second.loadFonts()
  const retained = second.fontProvider
  await first.loadFonts()
  expect(retired?.isDeleted()).toBe(true)
  first.destroy()
  expect(fontManager.providerFor(ck)).toBe(retained)
  expect(retained?.isDeleted()).toBe(false)
  expect(second.textFont?.getGlyphIDs('Exec').length).toBe(4)
  expect(() => drawLazyHud(second)).not.toThrow()
  second.destroy()
  expect(fontManager.providerFor(ck) === null).toBe(true)
})

test('reloading releases its previous native FontMgr and destruction releases the replacement', async () => {
  captureFonts()
  const value = renderer()
  await value.loadFonts()
  const retired = value.fontMgr
  if (!retired) throw new Error('CanvasKit FontMgr unavailable')
  try {
    await value.loadFonts()
    const retained = value.fontMgr
    if (!retained) throw new Error('CanvasKit replacement FontMgr unavailable')
    expect(retained).not.toBe(retired)
    expect(retired.isDeleted()).toBe(true)
    expect(retained.isDeleted()).toBe(false)
    expect(value.textFont?.getGlyphIDs('Exec').length).toBe(4)
    expect(() => drawLazyHud(value)).not.toThrow()
    value.destroy()
    value.destroy()
    expect(retained.isDeleted()).toBe(true)
  } finally {
    value.destroy()
    if (!retired.isDeleted()) retired.delete()
  }
})

test('destroying a never-loaded renderer preserves another pane provider', async () => {
  captureFonts()
  const unloaded = renderer()
  const loaded = renderer()
  await loaded.loadFonts()
  const retained = loaded.fontProvider
  if (!retained) throw new Error('CanvasKit provider unavailable')
  expect(unloaded.fontProvider).toBeNull()
  expect(fontManager.providerFor(ck) === retained).toBe(true)
  unloaded.destroy()
  unloaded.destroy()
  expect(fontManager.providerFor(ck) === retained).toBe(true)
  expect(retained.isDeleted()).toBe(false)
  expect(loaded.textFont?.getGlyphIDs('Exec').length).toBe(4)
  expect(() => drawLazyHud(loaded)).not.toThrow()
  loaded.destroy()
  expect(retained.isDeleted()).toBe(true)
  expect(fontManager.providerFor(ck)).toBeNull()
})
