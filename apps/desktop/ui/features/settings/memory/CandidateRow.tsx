import { Icon } from '@astryxdesign/core/Icon';
import { ChevronDownGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import type { MemoryWriterRouteCandidate } from '../../memory/public.js';
import { canWriteLessons } from './model.js';
import { ModelSelect, isTerminalWorkerCandidate, workerAgentName, type AvailableAgent } from '../agents/public.js';

interface CandidateRowProps {
  candidate: MemoryWriterRouteCandidate;
  index: number;
  totalCandidates: number;
  agents: AvailableAgent[];
  dragging: boolean;
  dropTarget: boolean;
  onPointerDragStart: (event: React.PointerEvent<HTMLButtonElement>, index: number) => void;
  onMove: (index: number, delta: number) => void;
  onRemove: (index: number) => void;
  onPatch: (index: number, patch: Partial<MemoryWriterRouteCandidate>) => void;
}

export function CandidateRow({
  candidate,
  index,
  totalCandidates,
  agents,
  dragging,
  dropTarget,
  onPointerDragStart,
  onMove,
  onRemove,
  onPatch,
}: CandidateRowProps): React.JSX.Element {
  const terminalCandidate = isTerminalWorkerCandidate({
    interfaceMode: candidate.interface_mode,
    harnessId: candidate.harness_id,
  });

  return (
    <div
      data-candidate-index={index}
      className={
        'flex min-w-0 items-center gap-1.5 rounded-card border px-1.5 py-1 transition-colors duration-(--duration-fast) ' +
        (dragging
          ? 'border-border-strong bg-muted opacity-70'
          : dropTarget
            ? 'border-primary bg-accent'
            : 'border-border bg-card/40')
      }
    >
      <button
        type="button"
        aria-label={`Drag ${index === 0 ? 'primary' : 'fallback'} agent to reorder`}
        aria-grabbed={dragging}
        onPointerDown={(event) => onPointerDragStart(event, index)}
        className="flex h-7 w-5 shrink-0 touch-none cursor-grab select-none items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground active:cursor-grabbing"
        title="Drag to reorder"
      >
        ⠿
      </button>

      <span className="type-hint normal-case tracking-normal text-muted-foreground">
        {index === 0 ? 'Primary' : 'Fallback'}
      </span>

      {/* Coding agent selector */}
      <div className="relative flex h-7 w-40 shrink-0 items-center gap-1 rounded-sm border border-border bg-card px-2 focus-within:border-border-strong">
        <HarnessIcon harnessId={candidate.harness_id} label="" size="sm" />
        <select
          aria-label={`Coding agent ${index + 1}`}
          value={candidate.harness_id}
          onChange={(event) => {
            const next = agents.find((agent) => agent.harnessId === event.target.value);
            if (!next) return;
            onPatch(index, {
              interface_mode: next.interfaceMode,
              harness_id: next.harnessId,
              model_id: null,
              model_effort: null,
            });
          }}
          className="min-w-0 flex-1 appearance-none truncate bg-transparent pr-4 type-caption text-foreground outline-none cursor-pointer"
        >
          {!agents.some((agent) => agent.harnessId === candidate.harness_id) && (
            <option value={candidate.harness_id}>{workerAgentName(candidate.harness_id, agents)} (unavailable)</option>
          )}
          {agents.map((agent) => (
            <option key={agent.harnessId} value={agent.harnessId} disabled={!canWriteLessons(agent)}>
              {canWriteLessons(agent) ? agent.displayName : `${agent.displayName} (not supported)`}
            </option>
          ))}
        </select>
        <span aria-hidden="true" className="pointer-events-none absolute right-2 text-muted-foreground">
          <Icon icon={ChevronDownGlyph} size="xsm" color="inherit" />
        </span>
      </div>

      {/* Model & effort selector matching orchestration candidate layout */}
      <div className={'ml-auto shrink-0 ' + (terminalCandidate ? 'w-36' : 'w-52')}>
        <ModelSelect
          harnessId={candidate.harness_id}
          value={candidate.model_id}
          effort={candidate.model_effort}
          index={index}
          terminalOnly={terminalCandidate}
          onChange={(selection) => {
            onPatch(index, {
              model_id: selection.modelId,
              model_effort: selection.modelEffort,
            });
          }}
        />
      </div>

      {/* Reorder and remove controls */}
      <button
        type="button"
        aria-label={`Move agent ${index + 1}`}
        onClick={() => onMove(index, -1)}
        disabled={index === 0}
        className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground disabled:opacity-40"
      >
        ↑
      </button>
      <button
        type="button"
        aria-label={`Move agent ${index + 1} down`}
        onClick={() => onMove(index, 1)}
        disabled={index === totalCandidates - 1}
        className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-foreground disabled:opacity-40"
      >
        ↓
      </button>
      <button
        type="button"
        aria-label={`Remove agent ${index + 1}`}
        onClick={() => onRemove(index)}
        disabled={totalCandidates <= 1}
        className="flex h-7 w-5 items-center justify-center rounded-sm text-muted-foreground interactive-surface hover:text-danger disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted-foreground disabled:cursor-not-allowed"
      >
        ✕
      </button>
    </div>
  );
}
