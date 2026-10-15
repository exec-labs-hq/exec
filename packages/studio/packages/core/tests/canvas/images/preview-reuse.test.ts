import { afterEach, expect, test, vi } from 'vitest'

import { SceneGraph } from '@exec-studio/scene-graph'

import { ImagePreviewCache, type ImagePreview } from '#core/canvas/images/previews'

const caches: ImagePreviewCache[] = []
const settle = async () => {
  for (let step = 0; step < 8; step++) await Promise.resolve()
}
const preview = (width: number, height: number, bytes = new Uint8Array([4, 5, 6])): ImagePreview => ({
  bytes,
  originalWidth: width,
  originalHeight: height
})

function fixture(width = 128, height = 128) {
  const graph = new SceneGraph()
  const source = new Uint8Array([1, 2, 3])
  graph.images.set('image', source)
  const decode = vi.fn(async () => preview(width, height))
  const destroy = vi.fn()
  const cache = new ImagePreviewCache(() => undefined)
  cache.setDecoder({ decode, destroy })
  caches.push(cache)
  return { graph, source, decode, destroy, cache }
}

afterEach(() => {
  for (const cache of caches.splice(0)) cache.destroy()
})

test('a complete 128-pixel preview keeps one decode, key and encoded buffer across zoom levels', async () => {
  const { graph, source, decode, cache } = fixture(64, 128)
  expect(cache.get(graph, 'image', 128)).toBeUndefined()
  await settle()
  const first = cache.get(graph, 'image', 128)
  expect(first?.key).toBe('image:preview:128')
  expect(cache.bytes).toBe(3)

  for (const edge of [256, 512, 1024, 2048, 256, 2048]) {
    const current = cache.get(graph, 'image', edge)
    expect(current?.key).toBe(first?.key)
    expect(current?.preview).toBe(first?.preview)
    expect(current?.preview.bytes).toBe(first?.preview.bytes)
    await settle()
    expect(decode).toHaveBeenCalledTimes(1)
    expect(cache.bytes).toBe(3)
  }
  expect(decode).toHaveBeenCalledWith(source, 128)
  expect([...source]).toEqual([1, 2, 3])
  expect(cache.idle).toBe(true)
  cache.release()
  expect(cache.bytes).toBe(0)
})

test('a larger original admits higher detail while retaining the lower-level fallback', async () => {
  const { graph, decode, cache } = fixture(1024, 512)
  cache.get(graph, 'image', 128)
  await settle()
  const first = cache.get(graph, 'image', 128)
  expect(cache.get(graph, 'image', 256)?.preview).toBe(first?.preview)
  expect(decode).toHaveBeenCalledTimes(2)
  await settle()
  expect(cache.get(graph, 'image', 256)?.key).toBe('image:preview:256')
  expect(cache.bytes).toBe(6)
})

test('source-array replacement and graph replacement cannot reuse a previous complete preview', async () => {
  const { graph, decode, cache } = fixture()
  cache.get(graph, 'image', 128)
  await settle()
  const first = cache.get(graph, 'image', 128)
  const replacement = new Uint8Array([7, 8, 9])
  graph.images.set('image', replacement)
  expect(cache.get(graph, 'image', 256)).toBeUndefined()
  expect(decode).toHaveBeenLastCalledWith(replacement, 256)
  await settle()
  expect(cache.get(graph, 'image', 256)?.preview).not.toBe(first?.preview)
  expect(decode).toHaveBeenCalledTimes(2)

  const other = new SceneGraph()
  other.images.set('image', replacement)
  expect(cache.get(other, 'image', 512)).toBeUndefined()
  expect(cache.bytes).toBe(0)
  await settle()
  expect(decode).toHaveBeenCalledTimes(3)
  expect(cache.get(other, 'image', 512)?.key).toBe('image:preview:512')
  expect(cache.bytes).toBe(3)
})

test.each([
  [NaN, 128],
  [128, NaN],
  [Infinity, 128],
  [128, Infinity],
  [0, 128],
  [128, 0],
  [-1, 128],
  [128, -1]
])('invalid original dimensions %s x %s cannot suppress a higher-level decode', async (width, height) => {
  const { graph, decode, cache } = fixture(width, height)
  cache.get(graph, 'image', 128)
  await settle()
  cache.get(graph, 'image', 256)
  expect(decode).toHaveBeenCalledTimes(2)
  await settle()
  expect(cache.bytes).toBe(6)
})

test('retirement discards queued work and late complete previews without restoring encoded retention', async () => {
  const graph = new SceneGraph()
  const pending: Array<(value: ImagePreview) => void> = []
  const decode = vi.fn(() => new Promise<ImagePreview>((resolve) => pending.push(resolve)))
  const destroy = vi.fn()
  const ready = vi.fn()
  const cache = new ImagePreviewCache(ready)
  cache.setDecoder({ decode, destroy })
  caches.push(cache)
  for (let image = 0; image < 6; image++) {
    graph.images.set(String(image), new Uint8Array([image]))
    cache.get(graph, String(image), 128)
  }
  expect(decode).toHaveBeenCalledTimes(4)
  cache.destroy()
  expect(cache.bytes).toBe(0)
  for (const complete of pending) complete(preview(128, 128))
  await settle()
  expect(decode).toHaveBeenCalledTimes(4)
  expect(destroy).toHaveBeenCalledTimes(1)
  expect(ready).not.toHaveBeenCalled()
  expect(cache.bytes).toBe(0)
  expect(cache.idle).toBe(true)
})
