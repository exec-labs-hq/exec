import { SettingsButton } from '../../settings/public.js';
import type { CandidateApprovalRelation } from '../model/types.js';

export interface DuplicateResolutionProps {
  targetTitle: string;
  busy: boolean;
  onResolve: (relation: CandidateApprovalRelation) => void;
}

export function DuplicateResolution({
  targetTitle,
  busy,
  onResolve,
}: DuplicateResolutionProps): React.JSX.Element {
  return (
    <section className="flex flex-col gap-3 rounded-sm border border-border bg-card/40 p-3.5 shadow-panel">
      <div>
        <h2 className="type-caption font-medium text-foreground">How should this be saved?</h2>
        <p className="mt-1 type-hint normal-case tracking-normal text-muted-foreground">
          Choose how this suggestion relates to the existing memory.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <SettingsButton label={`Merge into “${targetTitle}”`} variant="secondary" onClick={() => onResolve('adds_detail')} disabled={busy} />
        <SettingsButton label={`Replace “${targetTitle}”`} variant="secondary" onClick={() => onResolve('replaces')} disabled={busy} />
        <SettingsButton label="Add as new memory" variant="secondary" onClick={() => onResolve('new')} disabled={busy} />
      </div>
    </section>
  );
}
