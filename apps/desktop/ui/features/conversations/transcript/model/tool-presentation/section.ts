import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import type { OutputContentPart } from '../../../../../entities/workspace-tab/model/output-content.js';
import { presentBlock } from './blocks.js';
import type { PresentedBlock } from './contracts.js';
import { storedPreviewHead, toolResultEntries } from './entries.js';
import { presentToolBlock, type ToolIoSection } from './io.js';
import { toolPreview } from './preview.js';

export interface PresentedToolSection {
  readonly block: HarnessContentBlock;
  readonly presented: PresentedBlock;
  readonly parts?: readonly OutputContentPart[];
}

/** One logical document, one preview, one viewer action. Storage previews are not extra results. */
export function presentToolSection(
  section: ToolIoSection,
  failed = false,
  artifactPreviews: ReadonlyMap<string, string> = new Map(),
): PresentedToolSection {
  const entries = toolResultEntries(section.blocks);
  const first = entries[0]!.full;
  const parts = entries.map(({ full }) => {
    const presented = presentToolBlock(full);
    return { body: presented.body, artifactId: presented.artifactId };
  });
  const remote = parts.some((part) => part.artifactId !== null);
  const body = remote ? null : parts.map((part) => part.body ?? '').join('\n\n');
  const previewParts: string[] = [];
  for (const [index, { full, preview }] of entries.entries()) {
    const text = full.storage.kind === 'artifact'
      ? artifactPreviews.get(full.storage.artifactId) ?? (preview ? storedPreviewHead(preview) : null)
      : parts[index]!.body;
    // Later parts cannot precede an earlier result that is still loading.
    if (text === null || text === undefined) break;
    previewParts.push(text);
  }
  const preview = previewParts.join('\n\n');
  const shown = presentBlock({ ...first, storage: { kind: 'inline_text', text: preview } }, failed, toolPreview(preview));
  return {
    block: { ...first, id: `${section.blocks[0]!.id}.io-${section.title.toLowerCase()}`,
      ...(entries.length > 1 ? { mediaType: 'text/plain', byteCount: null } : {}) },
    presented: { ...shown, title: section.title, body,
      artifactId: parts.length === 1 ? parts[0]!.artifactId : null,
      truncated: remote || shown.truncated },
    ...(remote && parts.length > 1 ? { parts } : {}),
  };
}
