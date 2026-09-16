import type { SyntaxNode } from '@lezer/common';
import type { ReactNode } from 'react';

export interface MarkdownListRenderer {
  listItem: (item: SyntaxNode, task: SyntaxNode | null) => ReactNode;
  text: (from: number, to: number) => string;
}

/** Renders ordered, unordered, and task lists while preserving source order. */
export function renderMarkdownList(
  node: SyntaxNode,
  key: string,
  renderer: MarkdownListRenderer,
): ReactNode {
  const items: ReactNode[] = [];
  let tasks = false;
  for (let item = node.firstChild; item; item = item.nextSibling) {
    if (item.name !== 'ListItem') continue;
    const task = item.getChild('Task');
    if (task) tasks = true;
    items.push(renderer.listItem(item, task));
  }
  if (node.name === 'OrderedList') {
    const start = Number.parseInt(renderer.text(node.from, node.to), 10);
    return <ol key={key} start={Number.isFinite(start) && start !== 1 ? start : undefined}>{items}</ol>;
  }
  return <ul key={key} className={tasks ? 'exec-doc-tasks' : undefined}>{items}</ul>;
}
