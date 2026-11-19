import type { Image } from 'canvaskit-wasm'

import { ResourceCache } from '#core/cache/resource'

export const IMAGE_CACHE_BYTES = 384 * 1024 * 1024

/**
 * An export renderer lives only as long as its export leases and draws each image once or twice, so it
 * needs the image in hand and a few recent ones. More decoded copies raise the WebAssembly heap
 * high-water mark, which the process never gives back. An image heavier than this is drawn and released.
 */
export const ONE_SHOT_IMAGE_CACHE_BYTES = 64 * 1024 * 1024

/** Own decoded images, including an estimate for their mipmaps. Pictures may retain references. */
export function createImageCache<T extends Pick<Image, 'width' | 'height' | 'delete'> = Image>(
  maxBytes = IMAGE_CACHE_BYTES
) {
  return new ResourceCache<string, T>({
    maxEntries: 256,
    maxWeight: maxBytes,
    weight: (image) => Math.ceil(image.width() * image.height() * 4 * (4 / 3)),
    dispose: (image) => image.delete()
  })
}
