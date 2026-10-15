import { readFile } from 'node:fs/promises'
import CanvasKitInit, { type CanvasKit } from 'canvaskit-wasm'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { SkiaRenderer } from '#core/canvas/renderer'
import { fontManager } from '#core/text/fonts'
import { SECTION_TITLE_FONT_FAMILY } from '#core/constants'

vi.mock('#core/constants', async original => ({
  ...await original<typeof import('#core/constants')>(), IS_BROWSER: true
}))

class BrowserFace {
  readonly loaded: Promise<FontFace>
  private resolve!: (face: FontFace) => void
  private reject!: (reason: Error) => void
  constructor(readonly family: string, readonly source: ArrayBuffer,
    readonly descriptors: FontFaceDescriptors) {
    this.loaded = new Promise((resolve, reject) => { this.resolve = resolve; this.reject = reject })
    faces.push(this)
  }
  load() { return this.loaded }
  succeed() { this.resolve(this as unknown as FontFace) }
  fail() { this.reject(new Error('Font unavailable')) }
}
let ck: CanvasKit
let bytes: ArrayBuffer
let faces: BrowserFace[]
let live: Set<FontFace>
const renderers: SkiaRenderer[] = []
const settle = () => new Promise<void>(resolve => { setTimeout(resolve, 0) })

beforeAll(async () => {
  ck = await CanvasKitInit({ locateFile: file => new URL(file, import.meta.resolve('canvaskit-wasm')).pathname })
  const source = await readFile(new URL('../../assets/Inter-Regular.ttf', import.meta.url))
  bytes = source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
})
beforeEach(() => {
  faces = []
  live = new Set()
  vi.stubGlobal('window', {})
  vi.stubGlobal('document', { fonts: live })
  vi.stubGlobal('FontFace', BrowserFace)
  vi.spyOn(fontManager, 'loadFont').mockResolvedValue(bytes)
  vi.spyOn(fontManager, 'fetchBundledFont').mockResolvedValue(bytes)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  for (const face of faces) face.succeed()
  await settle()
  for (const renderer of renderers.splice(0)) renderer.destroy()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
async function mount() {
  const surface = ck.MakeSurface(1, 1)
  if (!surface) throw new Error('CanvasKit surface unavailable')
  const renderer = new SkiaRenderer(ck, surface)
  renderers.push(renderer)
  await renderer.loadFonts()
  return renderer
}
function titleFaces() { return faces.filter(face => face.family === SECTION_TITLE_FONT_FAMILY) }

test('actual browser registration returns its loaded face with existing descriptors', async () => {
  const result = fontManager.registerFontInBrowser('Unrelated', 'SemiBold Italic', bytes)
  const face = faces[0]
  expect(face.descriptors).toEqual({ weight: '600', style: 'italic' })
  face.succeed()
  expect((await result) === face as unknown).toBe(true)
  expect(live.has(face as unknown as FontFace)).toBe(true)
})

test('concurrent actual renderer mounts share one title registration and register every provider', async () => {
  const [first, second] = await Promise.all([mount(), mount()])
  expect(first.fontProvider).not.toBe(second.fontProvider)
  expect(first.fontProvider?.countFamilies()).toBe(1)
  expect(second.fontProvider?.countFamilies()).toBe(1)
  expect(titleFaces()).toHaveLength(1)
  titleFaces()[0].succeed()
  await settle()
  expect(live.size).toBe(1)
  first.destroy()
  second.destroy()
  await mount()
  expect(titleFaces()).toHaveLength(1)
  expect(live.size).toBe(1)
})

test('a failed actual title load is handled and the next real mount retries once', async () => {
  await mount()
  titleFaces()[0].fail()
  await settle()
  expect(live.size).toBe(0)
  await mount()
  expect(titleFaces()).toHaveLength(2)
  titleFaces()[1].succeed()
  await settle()
  expect(live.size).toBe(1)
  await mount()
  expect(titleFaces()).toHaveLength(2)
})

test('removing the owned title face allows one replacement without deleting other faces', async () => {
  await mount()
  const title = titleFaces()[0]
  title.succeed()
  await settle()
  const unrelated = fontManager.registerFontInBrowser('Other', 'Regular', bytes)
  faces.at(-1)!.succeed()
  await unrelated
  live.delete(title as unknown as FontFace)
  await Promise.all([mount(), mount()])
  expect(titleFaces()).toHaveLength(2)
  titleFaces()[1].succeed()
  await settle()
  expect(live.size).toBe(2)
})

test('a late title completion across renderer retirement remains one shared face', async () => {
  const first = await mount()
  first.destroy()
  await mount()
  expect(titleFaces()).toHaveLength(1)
  titleFaces()[0].succeed()
  await settle()
  expect(live.size).toBe(1)
})
