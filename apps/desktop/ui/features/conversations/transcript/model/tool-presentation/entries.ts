import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';

/** These fields describe execution, not a tool's parameters or returned value. */
const EXECUTION_DETAILS = new Set(['durationMs', 'readOnlyHint']);

export function withoutExecutionDetails(block: HarnessContentBlock): HarnessContentBlock | null {
  if (block.semanticType !== 'tool.details' || block.storage.kind !== 'inline_json') return block;
  const value = block.storage.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return block;
  const entries = Object.entries(value).filter(([key]) => !EXECUTION_DETAILS.has(key));
  if (entries.length === 0) return null;
  return { ...block, storage: { kind: 'inline_json', value: Object.fromEntries(entries) } };
}

export interface ToolResultEntry {
  readonly full: HarnessContentBlock;
  readonly preview?: HarnessContentBlock;
}

/** Pair only the explicit storage keys; unrelated result parts must never disappear. */
export function toolResultEntries(blocks: readonly HarnessContentBlock[]): readonly ToolResultEntry[] {
  const byKey = new Map(blocks.map((block) => [`${block.revision}:${block.blockKey}`, block]));
  const pairs = new Map<string, ToolResultEntry>();
  for (const preview of blocks) {
    if (!preview.semanticType.endsWith('.preview')) continue;
    const full = byKey.get(`${preview.revision}:${preview.blockKey}.full`);
    if (full?.storage.kind !== 'artifact'
      || full.semanticType !== preview.semanticType.slice(0, -'.preview'.length)) continue;
    const entry = { full, preview };
    pairs.set(full.id, entry);
    pairs.set(preview.id, entry);
  }
  const emitted = new Set<ToolResultEntry>();
  const entries: ToolResultEntry[] = [];
  for (const block of blocks) {
    const entry = pairs.get(block.id) ?? { full: block };
    if (emitted.has(entry)) continue;
    entries.push(entry);
    emitted.add(entry);
  }
  return entries;
}

/** A stored preview contains a head, a storage notice, and a tail. Only the head is a preview. */
export function storedPreviewHead(block: HarnessContentBlock): string | null {
  if (block.storage.kind !== 'inline_text') return null;
  return block.storage.text.split(/\n\n\[\d+ bytes omitted\./u, 1)[0] ?? '';
}
