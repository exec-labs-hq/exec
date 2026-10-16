/**
 * Decodes base64 fixture blobs to bytes. `Uint8Array.fromBase64` only exists from Node 25,
 * but the supported floor is Node 20 and CI runs Node 22, so decode through `Buffer`.
 */
export function decodeBlobs(blobs: readonly string[]): Uint8Array[] {
  return blobs.map((value) => new Uint8Array(Buffer.from(value, 'base64')))
}
