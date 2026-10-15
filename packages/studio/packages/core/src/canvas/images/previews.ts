import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'

import { ResourceCache } from '#core/cache/resource'

const PREVIEW_EDGES = [128, 256, 512, 1024, 2048] as const
const MAX_PENDING = 64
/** Previews decoding at once; the browser decodes off the main thread. */
const DECODE_CONCURRENCY = 4
/** Total entry weight: pinned source bytes + preview bytes + 1, so retention is bounded. */
const PREVIEW_CACHE_WEIGHT = 128 * 1024 * 1024
/** Encoded source bytes held by jobs from admission until their decode settles. */
const HELD_SOURCE_BYTES = 128 * 1024 * 1024
/** Encoded source bytes of decodes running at once (each decode copies them into a Blob). */
const ACTIVE_SOURCE_BYTES = 100 * 1024 * 1024
/** Declared decoded pixels of decodes running at once; a single valid image still runs alone. */
const ACTIVE_PIXEL_BUDGET = 64_000_000
/** Documents with more images, or more encoded image bytes, than these draw previews. */
const PREVIEW_IMAGE_COUNT = 128
const PREVIEW_IMAGE_BYTES = 32 * 1024 * 1024

const previewDecisions = new WeakMap<SceneGraph, { count: number; needed: boolean }>()

/**
 * Whether a document has enough image data to draw previews sized to the view instead of whole
 * images. Kept per document and image count, since the renderer asks on every frame.
 */
export function needsImagePreviews(graph: SceneGraph): boolean {
  const count = graph.images.size
  const known = previewDecisions.get(graph)
  if (known?.count === count) return known.needed
  let needed = count > PREVIEW_IMAGE_COUNT
  let bytes = 0
  for (const data of graph.images.values()) {
    if (needed) break
    bytes += data.byteLength
    needed = bytes > PREVIEW_IMAGE_BYTES
  }
  previewDecisions.set(graph, { count, needed })
  return needed
}

export function previewEdge(node: Pick<SceneNode, 'width' | 'height'>, zoom: number, dpr = 1) {
  const pixels = Math.max(node.width, node.height) * zoom * dpr
  return PREVIEW_EDGES.find((edge) => edge >= pixels) ?? 2048
}

export interface ImagePreview {
  bytes: Uint8Array<ArrayBuffer>
  originalWidth: number
  originalHeight: number
}

/** Browser adapters decode outside the CanvasKit heap; Core stays platform independent. */
export interface ImagePreviewDecoder {
  decode(source: Uint8Array, edge: number): Promise<ImagePreview>
  destroy(): void
}

interface PreviewEntry {
  source: Uint8Array
  preview?: ImagePreview
}
interface PreviewJob {
  key: string
  hash: string
  source: Uint8Array
  edge: number
  /** Charged to heldSourceBytes from admission until released exactly once. */
  held: boolean
  /** True once a worker took the job; a running job releases only when its decode settles. */
  running: boolean
  /** Declared decoded pixels from the optional provider; 0 when unknown. */
  pixels: number
}

/** Per-renderer encoded LRU, with serialized and bounded asynchronous decoding. */
export class ImagePreviewCache {
  private readonly entries: ResourceCache<string, PreviewEntry>
  private readonly pending = new Map<string, PreviewJob>()
  private graph: SceneGraph | null = null
  private queue: PreviewJob[] = []
  private decoder: ImagePreviewDecoder | null = null
  private workers = 0
  private disposed = false
  private generation = 0
  private previewBytes = 0
  private heldSourceBytes = 0
  private activeSourceBytes = 0
  private activePixels = 0
  private activeJobs = 0
  private deferredAdmission = false
  private pixelsFor: ((hash: string) => number | undefined) | null = null

  constructor(
    private readonly ready: () => void,
    maxWeight = PREVIEW_CACHE_WEIGHT
  ) {
    this.entries = new ResourceCache({
      maxEntries: 256,
      maxWeight,
      weight: (entry) => entry.source.byteLength + (entry.preview?.bytes.byteLength ?? 0) + 1,
      dispose: (entry) => {
        this.previewBytes -= entry.preview?.bytes.byteLength ?? 0
      }
    })
  }

  /** Decoded preview memory only; entry weight (which also counts pinned source) bounds retention. */
  get bytes(): number {
    return this.previewBytes
  }
  private canDecode(): boolean {
    return !this.disposed && this.decoder !== null
  }
  get enabled(): boolean {
    return this.canDecode()
  }
  get idle(): boolean {
    return this.workers === 0 && this.queue.length === 0
  }

  setDecoder(decoder: ImagePreviewDecoder) {
    this.reset()
    this.decoder?.destroy()
    this.decoder = decoder
  }

  /** Declared decoded pixels per hash (verified metadata); null restores the ungated default. */
  setPixelProvider(provider: ((hash: string) => number | undefined) | null) {
    this.pixelsFor = provider
  }

  private reset() {
    this.generation++
    this.entries.clear()
    this.pending.clear()
    // Queued jobs never started; running jobs keep their source until their decode settles.
    for (const job of this.queue) this.releaseHeld(job)
    this.queue = []
  }

  private releaseHeld(job: PreviewJob) {
    if (!job.held) return
    job.held = false
    this.heldSourceBytes -= job.source.byteLength
  }

  /** Lets go of a document's previews and image bytes, keeping the decoder for the next one. */
  release() {
    this.reset()
    this.graph = null
  }

  get(
    graph: SceneGraph,
    hash: string,
    edge: number
  ): { key: string; preview: ImagePreview } | undefined {
    if (!this.enabled) return undefined
    if (this.graph !== graph) {
      this.reset()
      this.graph = graph
    }
    const source = graph.images.get(hash)
    if (!source) return undefined
    const key = `${hash}:preview:${edge}`
    const existing = this.entries.peek(key)
    if (existing && existing.source !== source) this.entries.delete(key)
    // A level containing the whole source needs no larger decode or second encoded buffer.
    for (const candidate of PREVIEW_EDGES) {
      const candidateKey = `${hash}:preview:${candidate}`
      const entry = this.entries.peek(candidateKey)
      const preview = entry?.preview
      if (
        entry?.source === source &&
        preview &&
        Number.isFinite(preview.originalWidth) &&
        preview.originalWidth > 0 &&
        Number.isFinite(preview.originalHeight) &&
        preview.originalHeight > 0 &&
        Math.max(preview.originalWidth, preview.originalHeight) <= candidate
      ) {
        this.entries.get(candidateKey)
        return { key: candidateKey, preview }
      }
    }
    if (!this.entries.has(key) && !this.pending.has(key) && this.pending.size < MAX_PENDING) {
      if (this.heldSourceBytes > 0 && this.heldSourceBytes + source.byteLength > HELD_SOURCE_BYTES) {
        // Refused work becomes eligible again when a running decode settles and repaints.
        this.deferredAdmission = true
      } else {
        const job: PreviewJob = {
          key,
          hash,
          source,
          edge,
          held: true,
          running: false,
          pixels: this.pixelsFor?.(hash) ?? 0
        }
        this.heldSourceBytes += source.byteLength
        this.pending.set(key, job)
        this.queue.push(job)
        this.drain()
      }
    }
    // Keep an available level visible while the requested resolution is decoding.
    for (const candidate of [edge, ...[...PREVIEW_EDGES].reverse().filter((n) => n !== edge)]) {
      const candidateKey = `${hash}:preview:${candidate}`
      const entry = this.entries.get(candidateKey)
      if (entry?.preview && entry.source === source)
        return { key: candidateKey, preview: entry.preview }
    }
    return undefined
  }

  private drain() {
    // A head that does not fit waits for a running decode to settle; spinning workers here
    // would never end, because a worker that cannot start the head exits synchronously.
    while (
      this.workers < DECODE_CONCURRENCY &&
      this.queue.length > 0 &&
      this.canDecode() &&
      this.fits(this.queue[0])
    ) {
      this.workers++
      void this.work()
    }
  }

  /** A job starts when nothing else runs, or when it fits both the byte and the pixel budget. */
  private fits(job: PreviewJob): boolean {
    return (
      this.activeJobs === 0 ||
      (this.activeSourceBytes + job.source.byteLength <= ACTIVE_SOURCE_BYTES &&
        this.activePixels + job.pixels <= ACTIVE_PIXEL_BUDGET)
    )
  }

  private settle(job: PreviewJob) {
    this.activeJobs--
    this.activeSourceBytes -= job.source.byteLength
    this.activePixels -= job.pixels
    this.releaseHeld(job)
    this.drain()
    if (this.deferredAdmission) {
      this.deferredAdmission = false
      this.ready()
    }
  }

  private async work() {
    try {
      while (this.queue.length && this.canDecode()) {
        const head = this.queue[0]
        if (!head || !this.fits(head)) break
        const job = this.queue.shift()
        const decoder = this.decoder
        if (!job || !decoder) break
        job.running = true
        this.activeJobs++
        this.activeSourceBytes += job.source.byteLength
        this.activePixels += job.pixels
        const generation = this.generation
        let preview: ImagePreview | undefined
        try {
          preview = await decoder.decode(job.source, job.edge)
        } catch (error) {
          if (generation === this.generation && !this.disposed)
            console.warn('Image preview decode failed:', error)
        } finally {
          this.settle(job)
        }
        if (this.disposed || generation !== this.generation || this.pending.get(job.key) !== job)
          continue
        this.pending.delete(job.key)
        const stored = this.entries.set(job.key, { source: job.source, preview })
        if (stored) this.previewBytes += preview?.bytes.byteLength ?? 0
        if (!stored) {
          // Remember oversized results as failures instead of decoding them on every repaint.
          this.entries.set(job.key, { source: job.source })
        }
        if (preview) this.ready()
      }
    } finally {
      this.workers--
    }
  }

  destroy() {
    this.disposed = true
    this.reset()
    this.decoder?.destroy()
    this.decoder = null
    this.graph = null
  }
}
