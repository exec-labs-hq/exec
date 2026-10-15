import type { HarnessContentBlock } from '../../../../../entities/harness/model/content.js';
import { presentBlock } from './blocks.js';
import type { PresentedBlock } from './contracts.js';
import { toolPreview } from './preview.js';
import { withoutExecutionDetails } from './entries.js';

export interface ToolIoSection {
  readonly title: 'Input' | 'Output';
  readonly blocks: readonly HarnessContentBlock[];
}

/** Identity and source bookkeeping are already represented by the tool row. */
const TOOL_BOOKKEEPING = new Set(['tool.identity', 'tool.metadata', 'tool.locations', 'tool.exit']);

export function isToolInput(block: HarnessContentBlock): boolean {
  return block.semanticType === 'tool.input' || block.semanticType.startsWith('tool.input.')
    || block.relation === 'input' || block.semanticType === 'web.search.query';
}

/** Keep vendor results, including unknown shapes, without exposing vendor section labels. */
export function toolIoSections(blocks: readonly HarnessContentBlock[]): readonly ToolIoSection[] {
  const input: HarnessContentBlock[] = [];
  const output: HarnessContentBlock[] = [];
  for (const stored of [...blocks].sort((a, b) => a.ordinal - b.ordinal)) {
    const block = withoutExecutionDetails(stored);
    if (!block || TOOL_BOOKKEEPING.has(block.semanticType)) continue;
    (isToolInput(block) ? input : output).push(block);
  }
  const sections: ToolIoSection[] = [];
  if (input.length > 0) sections.push({ title: 'Input', blocks: input });
  if (output.length > 0) sections.push({ title: 'Output', blocks: output });
  return sections;
}

/** Display the actual JSON value: keys such as text/output may be arguments or result siblings. */
export function presentToolBlock(block: HarnessContentBlock, failed = false): PresentedBlock {
  const title = isToolInput(block) ? 'Input' : 'Output';
  if (block.storage.kind !== 'inline_json') {
    const preview = block.storage.kind === 'inline_text' ? toolPreview(block.storage.text) : undefined;
    return { ...presentBlock(block, failed, preview), title };
  }
  let text: string;
  try {
    text = typeof block.storage.value === 'string' ? block.storage.value
      : JSON.stringify(block.storage.value, null, 2) ?? '';
  } catch {
    text = 'This content could not be displayed.';
  }
  return { ...presentBlock({ ...block, storage: { kind: 'inline_text', text } }, failed, toolPreview(text)), title };
}
