import { useState } from 'react';

import type { RunView, WorkerView } from '../model/contracts.js';
import type { OrchestrationRunTree, OrchestrationTreeNode } from '../model/tree.js';
import { useOpenQuestions } from '../runtime/useOpenQuestions.js';
import { AgentQuestions } from './AgentQuestions.js';
import { DigestSection } from './DigestSection.js';
import { SaveAsRoleDialog } from './SaveAsRoleDialog.js';
import { nameInsetPx, TreeRow } from './TreeRow.js';

export interface AgentsViewProps {
  run: RunView;
  tree: OrchestrationRunTree;
  onOpenNode: (node: OrchestrationTreeNode) => void;
  onClose: () => void;
  onRefresh: () => void;
}

/** The durable tree of one run, with a digest of its children when there are many. */
export function AgentsView({ run, tree, onOpenNode, onClose, onRefresh }: AgentsViewProps): React.JSX.Element {
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [saving, setSaving] = useState<WorkerView | null>(null);
  const questions = useOpenQuestions(run);

  const toggle = (workerId: string): void => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(workerId)) next.delete(workerId);
      else next.add(workerId);
      return next;
    });
  };
  const onTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    // Typing an answer must keep Home, End and the arrows for the text field.
    if ((event.target as HTMLElement).closest('input, textarea')) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End', 'Escape'].includes(event.key)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLDivElement>('[role="treeitem"]'));
    if (items.length === 0) return;
    event.preventDefault();
    if (event.key === 'Home') items[0]?.focus();
    else if (event.key === 'End') items.at(-1)?.focus();
    else {
      const currentIndex = items.indexOf(document.activeElement as HTMLDivElement);
      const offset = event.key === 'ArrowDown' ? 1 : -1;
      items[(currentIndex + offset + items.length) % items.length]?.focus();
    }
  };
  const renderNodes = (nodes: readonly OrchestrationTreeNode[]): React.ReactNode =>
    nodes.map((node) => {
      const expanded = expandedIds.has(node.worker.id);
      const hasChildren = node.children.length > 0;
      const asked = questions.byWorkerId.get(node.worker.id);
      return (
        <div key={node.worker.id}>
          <TreeRow
            node={node}
            expanded={expanded}
            hasChildren={hasChildren}
            onToggle={() => toggle(node.worker.id)}
            onOpen={() => onOpenNode(node)}
            onSaveAsRole={() => setSaving(node.worker)}
          />
          {asked && (
            <AgentQuestions
              questions={asked}
              insetPx={nameInsetPx(node.depth, hasChildren)}
              onAnswer={questions.answer}
            />
          )}
          {hasChildren && expanded && renderNodes(node.children)}
        </div>
      );
    });

  return (
    <>
      <div role="tree" aria-label="Agents" onKeyDown={onTreeKeyDown} className="py-1">
        {renderNodes(tree.root.children)}
      </div>
      <DigestSection runId={run.runId} version={run} onBudgetRaised={onRefresh} />
      <SaveAsRoleDialog worker={saving} onClose={() => setSaving(null)} onSaved={onRefresh} />
    </>
  );
}
