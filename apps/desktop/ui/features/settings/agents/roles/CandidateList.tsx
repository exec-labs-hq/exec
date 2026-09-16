import { HarnessIcon } from '../../../agents/public.js';
import type { RoleCandidate } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import { ModelSelect } from './ModelSelect.js';
import type { AvailableAgent } from './model.js';

interface CandidateListProps {
  candidates: RoleCandidate[];
  agents: AvailableAgent[];
  onAdd: () => void;
  onMove: (index: number, delta: number) => void;
  onRemove: (index: number) => void;
  onPatch: (index: number, patch: Partial<RoleCandidate>) => void;
}

/** Ordered managed-agent fallback selection for an editable worker role. */
export function CandidateList({ candidates, agents, onAdd, onMove, onRemove, onPatch }: CandidateListProps): React.JSX.Element {
  return (
    <div className="grid gap-1.5">
      <span className="type-hint normal-case tracking-normal text-muted-foreground">Coding agents, in order</span>
      {candidates.length === 0 && (
        <p className="type-hint normal-case tracking-normal text-muted-foreground">
          Add a coding agent so this role can be delegated.
        </p>
      )}
      {candidates.map((candidate, index) => (
        <div key={index} className="flex items-center gap-1.5">
          <span className="w-4 shrink-0 text-center type-hint text-muted-foreground">{index + 1}</span>
          <HarnessIcon harnessId={candidate.harnessId} label="" size="sm" />
          <select
            aria-label={`Coding agent ${index + 1}`}
            value={candidate.harnessId}
            onChange={(event) => onPatch(index, { harnessId: event.target.value })}
            className="h-7 min-w-0 flex-1 rounded-sm border border-border bg-card px-2 type-caption text-foreground outline-none focus:border-border-strong"
          >
            {agents.length === 0 && <option value={candidate.harnessId}>{candidate.harnessId}</option>}
            {agents.map((agent) => (
              <option key={agent.harnessId} value={agent.harnessId}>{agent.displayName}</option>
            ))}
          </select>
          <ModelSelect
            harnessId={candidate.harnessId}
            value={candidate.modelId ?? null}
            index={index}
            onChange={(modelId) => onPatch(index, { modelId })}
          />
          <button type="button" aria-label={`Move agent ${index + 1} up`} onClick={() => onMove(index, -1)} disabled={index === 0} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted disabled:opacity-40">↑</button>
          <button type="button" aria-label={`Move agent ${index + 1} down`} onClick={() => onMove(index, 1)} disabled={index === candidates.length - 1} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted disabled:opacity-40">↓</button>
          <button type="button" aria-label={`Remove agent ${index + 1}`} onClick={() => onRemove(index)} className="flex h-7 w-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted">✕</button>
        </div>
      ))}
      <div><SettingsButton label="Add coding agent" variant="secondary" onClick={onAdd} /></div>
    </div>
  );
}
