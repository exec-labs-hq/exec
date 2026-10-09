import { parseMarkdown } from '@astryxdesign/core/Markdown';

/** Only complete, standalone checklist replies use the compact result view. */
export function completedChecklist(content: string, streaming: boolean): string | null {
  if (streaming || !/^\s*[-+*]\s+\[[xX]\]/.test(content)) return null;
  const blocks = parseMarkdown(content);
  const list = blocks[0];
  if (blocks.length !== 1 || list?.type !== 'list' || list.ordered || list.items.length === 0) return null;
  if (!list.items.every((item) => item.checked === true
    && item.children.length === 1 && item.children[0]?.type === 'paragraph')) return null;
  // The AST above excludes code blocks, mixed prose, nested lists and pending tasks.
  // Keep the agent's inline Markdown and persisted reply unchanged.
  return content.replace(/^([ \t]*[-+*][ \t]+)\[[xX]\][ \t]+/gm, '$1');
}
