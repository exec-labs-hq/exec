import type { SceneGraph, SceneNode } from '@exec-studio/scene-graph'
import { ResourceCache } from '#core/cache/resource'
import { DeclaredImageDemand, type DeclaredImageSize } from './declared-demand'
import { getEncodedImagePixels } from './header-dimensions'
import {
  PREVIEW_IMAGE_BYTES,
  PREVIEW_IMAGE_COUNT,
  PREVIEW_SINGLE_IMAGE_PIXELS
} from './preview-thresholds'

const PREVIEW_EDGES = [128, 256, 512, 1024, 2048] as const
const MAX_PENDING = 64
const DECODE_CONCURRENCY = 4
const PREVIEW_CACHE_WEIGHT = 512 * 1024 * 1024
const HELD_SOURCE_BYTES = 256 * 1024 * 1024
const ACTIVE_SOURCE_BYTES = 200 * 1024 * 1024
const ACTIVE_PIXEL_BUDGET = 64_000_000

export { noteImageDemand } from './declared-demand'

/** Whether a document has, or declares it will load, enough image bytes or pixels for previews. */
export function needsImagePreviews(graph: SceneGraph, declared?: DeclaredImageDemand): boolean {
  declared?.syncGraph(graph)
  if (declared?.needsPreviews || graph.images.size > PREVIEW_IMAGE_COUNT) return true
  let bytes = 0
  for (const data of graph.images.values()) {
    bytes += data.byteLength
    if (bytes > PREVIEW_IMAGE_BYTES || getEncodedImagePixels(data) > PREVIEW_SINGLE_IMAGE_PIXELS)
      return true
  }
  return false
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
  /** What the document declares it will load; lets previews start before its bytes arrive. */
  readonly declaredDemand = new DeclaredImageDemand()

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

  /**
   * Verified metadata per hash: declared decoded pixels, and optionally declared bytes with pixels so
   * previews start before the bytes load. Null restores the ungated default.
   */
  setPixelProvider(
    provider: ((hash: string) => number | undefined) | null,
    declared: ((hash: string) => DeclaredImageSize | undefined) | null = null
  ) {
    this.pixelsFor = provider ?? (declared ? (hash) => declared(hash)?.pixels : null)
    this.declaredDemand.setProvider(declared)
  }

  private reset() {
    this.generation++
    this.deferredAdmission = false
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

  private settle(job: PreviewJob): boolean {
    this.activeJobs--
    this.activeSourceBytes -= job.source.byteLength
    this.activePixels -= job.pixels
    this.releaseHeld(job)
    this.drain()
    const notify = this.deferredAdmission && !this.disposed
    this.deferredAdmission = false
    return notify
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
        let deferredReady = false
        try {
          preview = await decoder.decode(job.source, job.edge)
        } catch (error) {
          if (generation === this.generation && !this.disposed)
            console.warn('Image preview decode failed:', error)
        } finally {
          deferredReady = this.settle(job)
        }
        if (this.disposed) continue
        const fresh = generation === this.generation && this.pending.get(job.key) === job
        if (fresh) {
          this.pending.delete(job.key)
          const stored = this.entries.set(job.key, { source: job.source, preview })
          if (stored) this.previewBytes += preview?.bytes.byteLength ?? 0
          else this.entries.set(job.key, { source: job.source })
        }
        if ((fresh && preview) || deferredReady) this.ready()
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
    this.declaredDemand.setProvider(null)
  }
}
