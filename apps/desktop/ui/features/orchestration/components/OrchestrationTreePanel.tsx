import { Icon } from '@astryxdesign/core/Icon';
import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { EndGlyph } from '../../../components/icons/index.js';
import type { RunView, WorkerView } from '../model/contracts.js';
import { orchestrationRunTree, type OrchestrationTreeNode } from '../model/tree.js';
import { TreeRow } from './TreeRow.js';

interface PanelPosition {
  left: number;
  top: number;
}

export interface OrchestrationTreePanelProps {
  run: RunView;
  anchor: HTMLElement | null;
  onClose: () => void;
  onOpenNode: (worker: WorkerView) => void;
}

/** Anchored, keyboard-navigable durable-tree view for one managed execution tree. */
export function OrchestrationTreePanel({ run, anchor, onClose, onOpenNode }: OrchestrationTreePanelProps): React.JSX.Element | null {
  const tree = orchestrationRunTree(run);
  const panelRef = useRef<HTMLElement>(null);
  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [position, setPosition] = useState<PanelPosition | null>(null);

  useLayoutEffect(() => {
    if (!anchor) {
      setPosition(null);
      return;
    }
    const place = (): void => {
      const rect = anchor.getBoundingClientRect();
      const width = 320;
      setPosition({
        left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 328)),
      });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [anchor]);

  useEffect(() => {
    if (!anchor) return;
    const dismissOutside = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target) || anchor.contains(target)) return;
      onClose();
    };
    document.addEventListener('pointerdown', dismissOutside);
    return () => document.removeEventListener('pointerdown', dismissOutside);
  }, [anchor, onClose]);

  if (!anchor || !tree || !position) return null;
  const workers = [...tree.nodesByWorkerId.values()].filter((node) => node !== tree.root);
  const needsAttention = workers.filter((node) => node.worker.liveness === 'needs_parent').length;

  const toggle = (workerId: string): void => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(workerId)) next.delete(workerId);
      else next.add(workerId);
      return next;
    });
  };
  const openNode = (node: OrchestrationTreeNode): void => {
    onClose();
    onOpenNode(node.worker);
  };
  const onTreeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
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
  const renderNodes = (nodes: readonly OrchestrationTreeNode[]): React.ReactNode => nodes.map((node) => {
    const expanded = expandedIds.has(node.worker.id);
    const hasChildren = node.children.length > 0;
    return (
      <div key={node.worker.id}>
        <TreeRow node={node} expanded={expanded} hasChildren={hasChildren} onToggle={() => toggle(node.worker.id)} onOpen={() => openNode(node)} />
        {hasChildren && expanded && renderNodes(node.children)}
      </div>
    );
  });

  return createPortal(
    <aside
      ref={panelRef}
      role="dialog"
      aria-label={`${tree.root.worker.title} orchestration tree`}
      className="fixed z-[90] max-h-[calc(100vh-16px)] w-80 overflow-y-auto rounded-card border border-border bg-card/60 text-foreground shadow-inset-hairline shadow-panel"
      style={position}
    >
      <header className="flex items-center gap-3 border-b border-border px-3.5 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate type-display">{tree.root.worker.title}</h2>
          <p className="type-hint normal-case tracking-normal text-muted-foreground">
            {workers.length} {workers.length === 1 ? 'worker' : 'workers'} · {needsAttention > 0 ? `${needsAttention} needs you` : 'calm'}
          </p>
        </div>
        <button type="button" aria-label="Close orchestration tree" onClick={onClose} className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-icon-secondary transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70">
          <Icon icon={EndGlyph} size="xsm" color="inherit" />
        </button>
      </header>
      <div role="tree" aria-label={`${tree.root.worker.title} workers`} onKeyDown={onTreeKeyDown} className="divide-y divide-border">
        {renderNodes(tree.root.children)}
      </div>
    </aside>,
    document.body,
  );
}
