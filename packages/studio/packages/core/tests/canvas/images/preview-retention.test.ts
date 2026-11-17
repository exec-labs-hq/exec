import { test, expect } from 'bun:test'

import { SceneGraph } from '@exec-studio/scene-graph'

import { ImagePreviewCache, type ImagePreview } from '#core/canvas/images/previews'

const MB = 1024 * 1024
const tick = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
const preview = (bytes = 5): ImagePreview => ({
  bytes: new Uint8Array(bytes),
  originalWidth: 8,
  originalHeight: 8
})

/** A decoder whose every decode stays pending until the test completes it. */
function pendingDecoder() {
  const pending: Array<() => void> = []
  let running = 0
  let peak = 0
  return {
    pending,
    peak: () => peak,
    decoder: {
      decode: () => {
        running++
        peak = Math.max(peak, running)
        return new Promise<ImagePreview>((resolve) => {
          pending.push(() => {
            running--
            resolve(preview())
          })
        })
      },
      destroy: () => undefined
    }
  }
}

function graphWith(sizes: number[]) {
  const graph = new SceneGraph()
  sizes.forEach((size, index) => graph.images.set(`h${index}`, new Uint8Array(size)))
  return graph
}

test('declared decoded pixels bound concurrent decodes while a lone large image still runs', async () => {
  const graph = graphWith([10, 10, 10])
  const { decoder, pending, peak } = pendingDecoder()
  const pixels: Record<string, number> = { h0: 40_000_000, h1: 40_000_000, h2: 70_000_000 }
  const cache = new ImagePreviewCache(() => undefined)
  cache.setPixelProvider((hash) => pixels[hash])
  cache.setDecoder(decoder)
  cache.get(graph, 'h0', 128)
  cache.get(graph, 'h1', 128)
  await tick()
  expect(pending.length).toBe(1)
  pending.shift()?.()
  await tick()
  expect(pending.length).toBe(1)
  pending.shift()?.()
  await tick()
  cache.get(graph, 'h2', 128)
  await tick()
  expect(pending.length).toBe(1)
  expect(peak()).toBe(1)
  pending.shift()?.()
  await tick()
  cache.destroy()
})

test('active encoded source bytes bound concurrent decodes', async () => {
  const graph = graphWith([120 * MB, 120 * MB])
  const { decoder, pending, peak } = pendingDecoder()
  const cache = new ImagePreviewCache(() => undefined)
  cache.setDecoder(decoder)
  cache.get(graph, 'h0', 128)
  cache.get(graph, 'h1', 128)
  await tick()
  expect(pending.length).toBe(1)
  pending.shift()?.()
  await tick()
  expect(pending.length).toBe(1)
  expect(peak()).toBe(1)
  pending.shift()?.()
  await tick()
  cache.destroy()
})

test('held source bytes refuse new admission until a decode settles, then repaint', async () => {
  const graph = graphWith([120 * MB, 120 * MB, 120 * MB])
  const { decoder, pending } = pendingDecoder()
  let ready = 0
  const cache = new ImagePreviewCache(() => {
    ready++
  })
  cache.setDecoder(decoder)
  cache.get(graph, 'h0', 128)
  cache.get(graph, 'h1', 128)
  cache.get(graph, 'h2', 128)
  await tick()
  // The third job was refused, not queued: only the first is decoding.
  expect(pending.length).toBe(1)
  const before = ready
  pending.shift()?.()
  await tick()
  expect(ready).toBeGreaterThan(before)
  // h1 now runs; the re-admitted h2 is held (240 MB) but waits on the active byte budget.
  cache.get(graph, 'h2', 128)
  await tick()
  expect(pending.length).toBe(1)
  pending.shift()?.()
  await tick()
  expect(pending.length).toBe(1)
  cache.destroy()
})

test('entry weight counts the pinned source bytes, so retention is bounded by total weight', async () => {
  const graph = graphWith([30, 30])
  const cache = new ImagePreviewCache(() => undefined, 40)
  cache.setDecoder({ decode: async () => preview(5), destroy: () => undefined })
  cache.get(graph, 'h0', 128)
  await tick()
  expect(cache.bytes).toBe(5)
  cache.get(graph, 'h1', 128)
  await tick()
  // 30 + 5 + 1 = 36 fits once; a second entry evicts the first.
  expect(cache.bytes).toBe(5)
  cache.destroy()
})
