import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { findFailureText, unwrapPayload } from './payload.js';

/** Keep the small inspector bounded; the output viewer owns larger content. */
const MAX_ERROR_DETAIL_CHARACTERS = 20_000;

export interface ToolFailureDetail {
  readonly title: 'Error details' | 'Recorded output';
  readonly text: string | null;
  readonly truncated: boolean;
  readonly block: HarnessContentBlock | null;
}

function inlineText(block: HarnessContentBlock): string | null {
  if (block.storage.kind === 'inline_text') return block.storage.text;
  if (block.storage.kind === 'inline_json') return unwrapPayload(block.storage.value);
  return null;
}

function detail(block: HarnessContentBlock, title: ToolFailureDetail['title'], text: string | null): ToolFailureDetail {
  return { title, block, text: text?.slice(0, MAX_ERROR_DETAIL_CHARACTERS) ?? null,
    truncated: text !== null && text.length > MAX_ERROR_DETAIL_CHARACTERS };
}

/** Selection never infers failure or stderr from ordinary command output. */
export function toolFailureDetail(blocks: readonly HarnessContentBlock[]): ToolFailureDetail {
  const candidates = blocks.filter((block) => block.relation === 'error'
    || block.semanticType === 'process.stderr' || block.semanticType === 'tool.error'
    || block.semanticType.startsWith('tool.output') || block.relation === 'tool_output');
  for (const block of candidates) {
    if (block.relation === 'error' || block.semanticType === 'process.stderr' || block.semanticType === 'tool.error') {
      const text = block.storage.kind === 'inline_json'
        ? findFailureText(block.storage.value) ?? inlineText(block) : inlineText(block);
      if (text?.trim() || block.storage.kind === 'artifact') return detail(block, 'Error details', text);
    }
  }
  for (const block of candidates) {
    if (block.storage.kind !== 'inline_json') continue;
    const text = findFailureText(block.storage.value);
    if (text) return detail(block, 'Error details', text);
  }
  for (const block of candidates) {
    const text = inlineText(block);
    if (text?.trim()) return detail(block, 'Recorded output', text);
  }
  const saved = candidates.find((block) => block.storage.kind === 'artifact');
  return saved ? detail(saved, 'Recorded output', null)
    : { title: 'Error details', block: null, text: null, truncated: false };
}
