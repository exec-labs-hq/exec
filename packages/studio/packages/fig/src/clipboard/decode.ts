/** Exec addition: lets a host bound decompression of untrusted clipboard payloads. */
export type ClipboardDecode = (format: 'deflate' | 'zstd', bytes: Uint8Array) => Uint8Array

/** Thrown by an injected decoder past its output bound; parsers never swallow it as invalid data. */
export class ClipboardLimitError extends Error {
  constructor(message = 'Clipboard data is too large') {
    super(message)
    this.name = 'ClipboardLimitError'
  }
}
