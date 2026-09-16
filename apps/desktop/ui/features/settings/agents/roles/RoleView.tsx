import { HarnessIcon } from '../../../agents/public.js';
import type { Role } from '../../../orchestration/public.js';
import { SettingsButton } from '../../primitives/public.js';
import type { AvailableAgent } from './model.js';

/** A read-only product-default worker role with a duplicate action. */
export function RoleView({
  role,
  agents,
  onDuplicate,
}: {
  role: Role;
  agents: AvailableAgent[];
  onDuplicate: () => void;
}): React.JSX.Element {
  const nameOf = (harnessId: string): string =>
    agents.find((agent) => agent.harnessId === harnessId)?.displayName ?? harnessId;
  return (
    <div className="border-t border-border bg-card/40 px-3.5 py-3">
      <div className="grid gap-3">
        {role.summary && <p className="type-caption text-foreground">{role.summary}</p>}
        <div className="flex flex-wrap gap-1.5">
          <span className="rounded-pill bg-muted px-2 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
            {role.mutationCapability === 'mutating' ? 'Changes files' : 'Reads and reviews'}
          </span>
          {role.plannerCapability && (
            <span className="rounded-pill bg-muted px-2 py-0.5 type-hint normal-case tracking-normal text-muted-foreground">
              Plans first
            </span>
          )}
        </div>
        <div className="grid gap-1.5">
          <span className="type-hint normal-case tracking-normal text-muted-foreground">Coding agents, in order</span>
          {role.candidates.map((candidate, index) => (
            <div key={index} className="flex items-center gap-1.5">
              <span className="w-4 shrink-0 text-center type-hint text-muted-foreground">{index + 1}</span>
              <HarnessIcon harnessId={candidate.harnessId} label="" size="sm" />
              <span className="type-caption text-foreground">{nameOf(candidate.harnessId)}</span>
            </div>
          ))}
        </div>
        {role.instructions && (
          <p className="whitespace-pre-wrap rounded-sm bg-muted/50 px-2.5 py-2 type-hint normal-case tracking-normal text-muted-foreground">
            {role.instructions}
          </p>
        )}
        <div className="flex justify-end">
          <SettingsButton label="Duplicate as worker role" variant="secondary" onClick={onDuplicate} />
        </div>
      </div>
    </div>
  );
}
