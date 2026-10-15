import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';

/**
 * Decode one artifact range into text.
 *
 * Decoding is non-fatal because a range boundary can split a multi-byte
 * character, and a replacement glyph is better than a thrown render.
 */
export function decodeBase64Text(value: string): string {
  const binary = globalThis.atob(value);
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

/** Bytes as something a person reads, not a number they decode. */
export function formatByteCount(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Explain a command failure using recorded exit metadata, never output text guesses. */
export function toolFailureNote(blocks: readonly HarnessContentBlock[]): string | null {
  for (const block of blocks) {
    if (block.semanticType !== 'tool.exit' || !block.complete || block.storage.kind !== 'inline_json') continue;
    const value = block.storage.value;
    if (!isRecord(value)) continue;
    const exitCode = value.exitCode;
    if (typeof exitCode === 'number' && Number.isSafeInteger(exitCode) && exitCode !== 0) {
      return `Exit code ${exitCode}`;
    }
  }
  return null;
}

/** The one-line summary shown on a collapsed row. */
export function toolChipText(
  detail: string | undefined,
  blocks: readonly HarnessContentBlock[],
): string | null {
  const provided = detail?.trim();
  if (provided) return provided;
  const input = blocks.find((block) => block.semanticType === 'tool.input');
  if (!input || input.storage.kind !== 'inline_json') return null;
  const value = input.storage.value;
  if (!isRecord(value)) return null;
  // Vendors name the primary argument differently, so try the common ones in
  // rough order of how identifying they are.
  for (const key of ['path', 'file_path', 'filePath', 'command', 'pattern', 'query', 'url']) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}
