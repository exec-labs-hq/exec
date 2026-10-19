import { closeDocument, documentUrl, openDocument, type GenerationDocumentIdentity } from '../../../platform/tauri/documents.js';

const MAX_PREVIEW_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 8 * 1024 * 1024;
let active = 0;
const waiting: Array<() => void> = [];

async function slot(signal: AbortSignal): Promise<() => void> {
  signal.throwIfAborted();
  if (active >= 3) {
    if (waiting.length >= 64) throw new Error('Preview queue is full.');
    await new Promise<void>((resolve, reject) => {
      const enter = () => { active++; signal.removeEventListener('abort', cancel); resolve(); };
      const cancel = () => { const index = waiting.indexOf(enter); if (index >= 0) waiting.splice(index, 1); reject(signal.reason); };
      waiting.push(enter);
      signal.addEventListener('abort', cancel, { once: true });
    });
  } else active++;
  return () => { active--; waiting.shift()?.(); };
}

export async function generationPreview(
  path: string, identity: GenerationDocumentIdentity, mime: string, signal: AbortSignal,
): Promise<Blob> {
  const release = await slot(signal);
  let capability: string | undefined;
  try {
    signal.throwIfAborted();
    const source = await openDocument(path, identity);
    capability = source.capabilityId;
    signal.throwIfAborted();
    if (source.size > MAX_PREVIEW_BYTES) throw new Error('This file is too large to preview here.');
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (let start = 0; start < source.size; start += CHUNK_BYTES) {
      const end = Math.min(source.size, start + CHUNK_BYTES) - 1;
      const response = await fetch(documentUrl(capability), { headers: { Range: `bytes=${start}-${end}` }, signal, cache: 'no-store' });
      if (response.status !== 206 || response.headers.get('Content-Range') !== `bytes ${start}-${end}/${source.size}`) {
        throw new Error('Preview could not be loaded.');
      }
      const bytes = await response.arrayBuffer();
      if (bytes.byteLength !== end - start + 1) throw new Error('Preview could not be loaded.');
      parts.push(new Uint8Array(bytes));
    }
    signal.throwIfAborted();
    return new Blob(parts, { type: mime });
  } finally {
    if (capability) void closeDocument(capability).catch(() => {});
    release();
  }
}
