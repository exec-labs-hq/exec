import { IconButton } from '@astryxdesign/core/IconButton';
import { X } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { RunView, WorkerView } from '../model/contracts.js';
import { orchestrationRunTree, type OrchestrationTreeNode } from '../model/tree.js';
import { useOptionalOrchestration } from '../runtime/useOrchestration.js';
import { ExternalRunSelector } from './ExternalRunSelector.js';
import { AgentsView } from './AgentsView.js';

const PANEL_WIDTH = 360;
const CONNECTION_LABELS: Readonly<Record<string, string>> = {
  connected: 'Connected', disconnected: 'Disconnected', needs_attention: 'Needs attention',
};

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
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const allRuns = useOptionalOrchestration()?.runs ?? [];
  const availableRuns = allRuns.filter((candidate) => candidate.threadId === run.threadId);
  const visibleRun = availableRuns.find((candidate) => candidate.runId === selectedRunId) ?? run;
  const tree = orchestrationRunTree(visibleRun);
  const panelRef = useRef<HTMLElement>(null);
  const orchestration = useOptionalOrchestration();
  const [position, setPosition] = useState<PanelPosition | null>(null);

  useLayoutEffect(() => {
    if (!anchor) {
      setPosition(null);
      return;
    }
    const place = (): void => {
      const rect = anchor.getBoundingClientRect();
      setPosition({
        left: Math.max(8, Math.min(rect.left, window.innerWidth - PANEL_WIDTH - 8)),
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
    const dismissOnEscape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      onClose();
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [anchor, onClose]);

  if (!anchor || !tree || !position) return null;
  const openNode = (node: OrchestrationTreeNode): void => {
    if (node.worker.interfaceMode === 'external') return;
    onClose();
    onOpenNode(node.worker);
  };

  return createPortal(
    <aside
      ref={panelRef}
      role="dialog"
      aria-label="Agents"
      className="fixed z-[90] flex max-h-[calc(100vh-16px)] flex-col overflow-hidden rounded-card border border-border bg-popover text-foreground shadow-panel"
      style={{ ...position, width: PANEL_WIDTH }}
    >
      <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border pl-3 pr-2">
        <h2 className="type-caption font-medium">Agents</h2>
        <IconButton
          label="Close"
          icon={<X aria-hidden="true" className="size-3.5" strokeWidth={1.5} />}
          variant="ghost"
          size="sm"
          onClick={onClose}
          className="ml-auto"
        />
      </header>
      <ExternalRunSelector runs={availableRuns} selected={visibleRun} onSelect={(runId) => { setSelectedRunId(runId); orchestration?.selectRun?.(run.threadId, runId); }} />
      {visibleRun.externalSessionId && <div className="border-b border-border px-3 py-2 type-caption text-muted-foreground">
        {visibleRun.externalClientLabel ?? 'External connection'} - {CONNECTION_LABELS[visibleRun.externalConnectionState ?? 'connected'] ?? 'Connection status unavailable'}
      </div>}
      <div className="exec-scrollable min-h-0 flex-1 overflow-y-auto">
        <AgentsView
          run={visibleRun}
          tree={tree}
          onOpenNode={openNode}
          onClose={onClose}
          onRefresh={() => void orchestration?.refresh()}
        />
      </div>
    </aside>,
    document.body,
  );
}
