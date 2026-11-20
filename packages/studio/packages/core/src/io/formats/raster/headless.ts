import type { Rect } from '@exec-studio/scene-graph/primitives'
import type { CanvasKit } from 'canvaskit-wasm'

import type { SceneGraph } from '@exec-studio/scene-graph'

import { SkiaRenderer } from '#core/canvas'
import { createImageCache, ONE_SHOT_IMAGE_CACHE_BYTES } from '#core/canvas/images/cache'
import {
  acquireHeadlessExportLease,
  activeHeadlessExportLeaseCount,
  getCanvasKit,
  waitForZeroHeadlessExportLeases
} from '#core/canvaskit'

import { renderNodesToImage, renderThumbnail, type ExportFormat } from './render'

interface HeadlessRendererBundle {
  ck: CanvasKit
  renderer: SkiaRenderer
}

let cachedRenderer: SkiaRenderer | null = null
let rendererPromise: Promise<HeadlessRendererBundle> | null = null
let leaseTail: Promise<void> = Promise.resolve()
let idleDisposalScheduled = false

export function initCanvasKit(): Promise<CanvasKit> {
  return getCanvasKit()
}

async function enqueueHeadlessExclusive<T>(work: () => Promise<T>): Promise<T> {
  const previous = leaseTail
  let release!: () => void
  leaseTail = new Promise<void>((resolve) => {
    release = resolve
  })
  await previous
  try {
    return await work()
  } finally {
    release()
  }
}

function scheduleIdleRendererDisposal(): void {
  if (idleDisposalScheduled || (!cachedRenderer && !rendererPromise)) return
  idleDisposalScheduled = true
  void waitForZeroHeadlessExportLeases().then(async () => {
    idleDisposalScheduled = false
    if (activeHeadlessExportLeaseCount() > 0) {
      scheduleIdleRendererDisposal()
      return
    }
    const disposed = await disposeHeadlessRendererIfIdle()
    if (!disposed && (cachedRenderer || rendererPromise)) {
      scheduleIdleRendererDisposal()
    }
  })
}

export async function withHeadlessRendererLease<T>(work: () => Promise<T>): Promise<T> {
  const releaseExportLease = acquireHeadlessExportLease()
  try {
    return await enqueueHeadlessExclusive(async () => {
      try {
        return await work()
      } finally {
        releaseExportLease()
        if (activeHeadlessExportLeaseCount() === 0) {
          await destroyCachedRendererNow()
        } else {
          scheduleIdleRendererDisposal()
        }
      }
    })
  } finally {
    releaseExportLease()
  }
}

function clearTransientRendererCaches(renderer: SkiaRenderer): void {
  renderer.invalidateAllPictures()
  renderer.imageCache.clear()
  renderer.imageMemoryGraph = null
  renderer.imageMemoryPage = null
}

async function createRenderer(): Promise<HeadlessRendererBundle> {
  const ck = await initCanvasKit()
  const surface = ck.MakeSurface(1, 1)
  if (!surface) throw new Error('Failed to create CanvasKit surface')
  const renderer = new SkiaRenderer(ck, surface)
  renderer.imageCache = createImageCache(ONE_SHOT_IMAGE_CACHE_BYTES)
  try {
    renderer.viewportWidth = 1
    renderer.viewportHeight = 1
    renderer.dpr = 1
    await renderer.loadFonts()
    cachedRenderer = renderer
    return { ck, renderer }
  } catch (error) {
    renderer.destroy()
    throw error
  }
}

function getRenderer(): Promise<HeadlessRendererBundle> {
  if (rendererPromise && !cachedRenderer?.isDestroyed()) return rendererPromise
  cachedRenderer = null
  const pending = createRenderer().catch((error: unknown) => {
    if (rendererPromise === pending) rendererPromise = null
    throw error
  })
  rendererPromise = pending
  return pending
}

async function destroyCachedRendererNow(): Promise<boolean> {
  const pending = rendererPromise
  rendererPromise = null
  const existing = cachedRenderer
  cachedRenderer = null
  if (existing) {
    if (!existing.isDestroyed()) existing.destroy()
    return true
  }
  if (pending) {
    const bundle = await pending.catch(() => null)
    if (bundle) {
      if (!bundle.renderer.isDestroyed()) bundle.renderer.destroy()
      return true
    }
  }
  return false
}

export async function disposeHeadlessRendererIfIdle(): Promise<boolean> {
  if (activeHeadlessExportLeaseCount() > 0) return false
  return enqueueHeadlessExclusive(async () => {
    if (activeHeadlessExportLeaseCount() > 0) return false
    return destroyCachedRendererNow()
  })
}

export async function disposeHeadlessRenderer(): Promise<void> {
  while (true) {
    await waitForZeroHeadlessExportLeases()
    const disposed = await enqueueHeadlessExclusive(async () => {
      if (activeHeadlessExportLeaseCount() > 0) return false
      await destroyCachedRendererNow()
      return true
    })
    if (disposed) return
  }
}

export function __peekHeadlessRendererForTests(): SkiaRenderer | null {
  return cachedRenderer
}

export async function headlessRenderNodes(
  graph: SceneGraph,
  pageId: string,
  nodeIds: string[],
  options: {
    scale?: number
    format?: ExportFormat
    quality?: number
    trimTransparent?: boolean
    region?: Rect
    includePageBackground?: boolean
  } = {}
): Promise<Uint8Array | null> {
  return withHeadlessRendererLease(async () => {
    const { ck, renderer } = await getRenderer()
    clearTransientRendererCaches(renderer)
    try {
      await renderer.prepareForExport(graph, pageId, nodeIds)
      return renderNodesToImage(ck, renderer, graph, pageId, nodeIds, {
        scale: options.scale ?? 1,
        format: options.format ?? 'PNG',
        quality: options.quality,
        trimTransparent: options.trimTransparent,
        region: options.region,
        includePageBackground: options.includePageBackground
      })
    } finally {
      clearTransientRendererCaches(renderer)
    }
  })
}

export async function headlessRenderThumbnail(
  graph: SceneGraph,
  pageId: string,
  width: number,
  height: number
): Promise<Uint8Array | null> {
  return withHeadlessRendererLease(async () => {
    const { ck, renderer } = await getRenderer()
    clearTransientRendererCaches(renderer)
    try {
      return renderThumbnail(ck, renderer, graph, pageId, width, height)
    } finally {
      clearTransientRendererCaches(renderer)
    }
  })
}
