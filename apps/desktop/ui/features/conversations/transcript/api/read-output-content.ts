import type { OutputContentPart } from '../../../../entities/workspace-tab/model/output-content.js';
import { readHarnessArtifactRange } from '../../../../platform/tauri/harness/artifacts.js';

export const OUTPUT_COPY_RANGE_BYTES = 64 * 1024;
export const MAX_OUTPUT_COPY_BYTES = 16 * 1024 * 1024;
export class OutputCopyError extends Error {}

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new DOMException('Cancelled', 'AbortError');
}

function readRange(id: string, offset: number, signal: AbortSignal) {
  checkCancelled(signal);
  return new Promise<Awaited<ReturnType<typeof readHarnessArtifactRange>>>((resolve, reject) => {
    const cancel = () => reject(signal.reason ?? new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', cancel, { once: true });
    void readHarnessArtifactRange(id, offset, OUTPUT_COPY_RANGE_BYTES).then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel));
  });
}

/** Copy canonical sources completely, never a preview or a partially loaded viewer body. */
export async function readOutputContent(parts: readonly OutputContentPart[], signal: AbortSignal): Promise<string> {
  const chunks: string[] = [];
  let bytesRead = 0;
  const reserve = (length: number) => {
    if (bytesRead + length > MAX_OUTPUT_COPY_BYTES) {
      throw new OutputCopyError('This output is too large to copy. Open the full output to select the text you need.');
    }
  };
  for (const [index, part] of parts.entries()) {
    checkCancelled(signal);
    if (index > 0) { chunks.push('\n\n'); bytesRead += 2; }
    if (part.artifactId === null) {
      const text = part.body ?? '';
      const length = new TextEncoder().encode(text).byteLength;
      reserve(length);
      chunks.push(text);
      bytesRead += length;
      continue;
    }
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let offset = 0;
    let total: number | null = null;
    do {
      const range = await readRange(part.artifactId, offset, signal);
      checkCancelled(signal);
      const bytes = Uint8Array.from(atob(range.dataBase64), (character) => character.charCodeAt(0));
      const next = offset + bytes.length;
      if (range.artifactId !== part.artifactId || range.offset !== offset
        || !Number.isSafeInteger(range.totalBytes) || range.totalBytes < next
        || range.byteCount !== bytes.length || bytes.length > OUTPUT_COPY_RANGE_BYTES
        || (total !== null && total !== range.totalBytes)
        || (bytes.length === 0 && next < range.totalBytes)) {
        throw new OutputCopyError('Could not read the complete output. Try copying again.');
      }
      reserve(range.totalBytes - offset);
      total = range.totalBytes;
      chunks.push(decoder.decode(bytes, { stream: next < total }));
      bytesRead += bytes.length;
      offset = next;
    } while (offset < total);
  }
  checkCancelled(signal);
  return chunks.join('');
}
