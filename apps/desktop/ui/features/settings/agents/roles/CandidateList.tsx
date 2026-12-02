import { useRef, useState } from 'react';

import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../../components/icons/index.js';
import { HarnessIcon } from '../../../agents/public.js';
import type { RoleCandidate } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { ModelSelect } from './ModelSelect.js';
import { isTerminalWorkerCandidate, workerAgentName, type AvailableAgent } from './model.js';

interface CandidateListProps {
  candidates: RoleCandidate[];
  agents: AvailableAgent[];
  onAdd: () => void;
  onMove: (index: number, delta: number) => void;
  onRemove: (index: number) => void;
  onPatch: (index: number, patch: Partial<RoleCandidate>) => void;
}

/** Ordered coding-agent selection for an editable worker role. */
export function CandidateList({ candidates, agents, onAdd, onMove, onRemove, onPatch }: CandidateListProps): React.JSX.Element {
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const activePointerId = useRef<number | null>(null);
  const hasLegacyOverflow = candidates.length > 2;
  const resetDrag = (): void => {
    activePointerId.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
  };
  const candidateIndexAt = (clientX: number, clientY: number): number | null => {
    const element = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>('[data-worker-candidate-index]');
    const index = Number(element?.dataset.workerCandidateIndex);
    return Number.isInteger(index) ? index : null;
  };
  const completePointerDrag = (event: React.PointerEvent<HTMLButtonElement>, source: number): void => {
    if (activePointerId.current !== event.pointerId) return;
    const target = candidateIndexAt(event.clientX, event.clientY);
    if (target !== null && target !== source) onMove(source, target - source);
    resetDrag();
  };
  return (
    <div className="grid gap-2">
      {candidates.length === 0 && (
        <p className="type-hint normal-case tracking-normal text-muted-foreground">
          {agents.length > 0 ? 'Add a coding agent so this role can be delegated.' : 'Set up a coding agent in Settings > Agents to use this role.'}
        </p>
      )}
      {hasLegacyOverflow && <p className="type-hint normal-case tracking-normal text-warning">Remove extra fallback agents before saving this role.</p>}
      <div className="grid gap-1.5">
        {candidates.map((candidate, index) => {
          const selectedAgent = agents.find((agent) => agent.harnessId === candidate.harnessId);
          const terminalCandidate = isTerminalWorkerCandidate(candidate);
          return (
            <div
              key={`${candidate.harnessId}:${candidate.position}`}
              data-worker-candidate-index={index}
              className={'flex min-w-0 items-center gap-1.5 rounded-card border px-1.5 py-1 transition-colors duration-(--duration-fast) ' + (draggingIndex === index ? 'border-border-strong bg-muted opacity-70' : dropIndex === index ? 'border-primary bg-accent' : 'border-border bg-card/40')}
            >
              <button
                type="button"
                aria-label={`Drag ${index === 0 ? 'primary' : 'fallback'} agent to reorder`}
                aria-grabbed={draggingIndex === index}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  activePointerId.current = event.pointerId;
                  setDraggingIndex(index);
                  setDropIndex(index);
                }}
                onPointerMove={(event) => {
                  if (activePointerId.current !== event.pointerId) return;
                  setDropIndex(candidateIndexAt(event.clientX, event.clientY));
                }}
                onPointerUp={(event) => completePointerDrag(event, index)}
                onPointerCancel={resetDrag}
                className="flex h-7 w-5 shrink-0 touch-none cursor-grab select-none items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground active:cursor-grabbing"
                title="Drag to reorder"
              >
                ⠿
              </button>
              <span className="type-hint normal-case tracking-normal text-muted-foreground">{index === 0 ? 'Primary' : 'Fallback'}</span>
              <div className="relative flex h-7 w-40 shrink-0 items-center gap-1 rounded-sm border border-border bg-card px-2 focus-within:border-border-strong">
                <HarnessIcon harnessId={candidate.harnessId} label="" size="sm" />
                <select
                  aria-label={`Coding agent ${index + 1}`}
                  value={candidate.harnessId}
                  onChange={(event) => {
                    const next = agents.find((agent) => agent.harnessId === event.target.value);
                    if (!next) return;
                    onPatch(index, { interfaceMode: next.interfaceMode, harnessId: next.harnessId, modelId: null, modelEffort: null });
                  }}
                  className="min-w-0 flex-1 appearance-none truncate bg-transparent pr-4 type-caption text-foreground outline-none"
                >
                  {!selectedAgent && <option value={candidate.harnessId}>{workerAgentName(candidate.harnessId, agents)} (unavailable)</option>}
                  {agents.map((agent) => <option key={agent.harnessId} value={agent.harnessId}>{agent.displayName}</option>)}
                </select>
                <span aria-hidden="true" className="pointer-events-none absolute right-2 text-muted-foreground"><Icon icon={ChevronDownGlyph} size="xsm" color="inherit" /></span>
              </div>
              <div className={'ml-auto shrink-0 ' + (terminalCandidate ? 'w-36' : 'w-52')}>
                <ModelSelect harnessId={candidate.harnessId} value={candidate.modelId} effort={candidate.modelEffort} index={index} terminalOnly={terminalCandidate} onChange={onPatch.bind(null, index)} />
              </div>
              <button type="button" aria-label={`Move agent ${index + 1} up`} onClick={() => onMove(index, -1)} disabled={index === 0} className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground disabled:opacity-40">↑</button>
              <button type="button" aria-label={`Move agent ${index + 1} down`} onClick={() => onMove(index, 1)} disabled={index === candidates.length - 1} className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground disabled:opacity-40">↓</button>
              <button
                type="button"
                aria-label={`Remove agent ${index + 1}`}
                onClick={() => onRemove(index)}
                disabled={candidates.length <= 1}
                className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-danger disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground disabled:cursor-not-allowed"
              >
                ✕
              </button>
            </div>
          );
        })}
      </div>
      {candidates.length === 0 && agents.length > 0 && <div><SettingsButton label="Add coding agent" variant="secondary" onClick={onAdd} /></div>}
      {candidates.length === 1 && <div><SettingsButton label="Add fallback" variant="secondary" disabled={agents.length === 0} onClick={onAdd} /></div>}
    </div>
  );
}
