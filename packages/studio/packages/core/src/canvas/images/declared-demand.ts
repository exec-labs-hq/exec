import type { SceneGraph } from '@exec-studio/scene-graph'

import {
  PREVIEW_IMAGE_BYTES,
  PREVIEW_IMAGE_COUNT,
  PREVIEW_SINGLE_IMAGE_PIXELS
} from './preview-thresholds'

/** Verified metadata for one image: its encoded bytes and its decoded pixel count. */
export interface DeclaredImageSize {
  bytes: number
  pixels: number
}

/**
 * The declared size of every image a canvas has asked to draw on its current document.
 *
 * Image bytes arrive a few at a time, so judging a document by the bytes loaded so far lets the first
 * dozen large photos decode at full size before previews begin. That memory returns to the cache but
 * never to the WebAssembly heap. The declared sizes are known at the first frame, so they apply the
 * same limits as `needsImagePreviews` to the images the document will load, and previews start first.
 */
export class DeclaredImageDemand {
  private sizeOf: ((hash: string) => DeclaredImageSize | undefined) | null = null
  private graph: WeakRef<SceneGraph> | null = null
  private readonly seen = new Set<string>()
  private bytes = 0
  private largestPixels = 0

  /** Without a provider nothing is recorded and the loaded bytes alone decide, as before. */
  setProvider(provider: ((hash: string) => DeclaredImageSize | undefined) | null) {
    this.sizeOf = provider
    this.graph = null
    this.clear()
  }

  /** Keeps the ledger across surface suspension for the same graph, and resets on a new graph. */
  syncGraph(graph: SceneGraph) {
    if (this.graph?.deref() === graph) return
    this.graph = new WeakRef(graph)
    this.clear()
  }

  /**
   * Counts a hash once when its verified metadata is positive; returns true when this hash
   * pushes the document across a preview threshold. Missing or non-positive metadata is retried.
   */
  note(hash: string): boolean {
    if (!this.sizeOf || this.seen.has(hash)) return false
    const size = this.sizeOf(hash)
    if (
      !size ||
      !Number.isFinite(size.bytes) ||
      !Number.isFinite(size.pixels) ||
      size.bytes <= 0 ||
      size.pixels <= 0
    )
      return false
    const before = this.needsPreviews
    this.seen.add(hash)
    this.bytes += size.bytes
    this.largestPixels = Math.max(this.largestPixels, size.pixels)
    return !before && this.needsPreviews
  }

  get needsPreviews(): boolean {
    return (
      this.seen.size > PREVIEW_IMAGE_COUNT ||
      this.bytes > PREVIEW_IMAGE_BYTES ||
      this.largestPixels > PREVIEW_SINGLE_IMAGE_PIXELS
    )
  }

  clear() {
    this.seen.clear()
    this.bytes = 0
    this.largestPixels = 0
  }
}

/**
 * Reports a drawn image to the document's loader, counts its declared size on this graph, and
 * requests one repaint if this image pushes the document into preview mode after the frame started.
 */
export function noteImageDemand(
  r: {
    onImageDemand: ((hash: string) => void) | null
    viewportImageRendering: boolean
    onImagePreviewReady: (() => void) | null
    imagePreviews: { enabled: boolean; declaredDemand: DeclaredImageDemand }
  },
  graph: SceneGraph,
  hash: string
) {
  r.onImageDemand?.(hash)
  r.imagePreviews.declaredDemand.syncGraph(graph)
  if (
    r.imagePreviews.declaredDemand.note(hash) &&
    r.imagePreviews.enabled &&
    !r.viewportImageRendering
  ) {
    r.onImagePreviewReady?.()
  }
}
