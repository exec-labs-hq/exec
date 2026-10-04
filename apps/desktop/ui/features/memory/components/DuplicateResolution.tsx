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
  const choices: { relation: CandidateApprovalRelation; title: string; description: string }[] = [
    { relation: 'adds_detail', title: 'Merge details', description: `Add this lesson to “${targetTitle}”.` },
    { relation: 'replaces', title: 'Replace memory', description: `Use this lesson instead of “${targetTitle}”.` },
    { relation: 'new', title: 'Save separately', description: 'Keep both lessons as separate memories.' },
  ];
  return (
    <section aria-labelledby="duplicate-resolution-heading" className="rounded-card border border-border bg-card/70 p-4 shadow-panel">
      <div>
        <h2 id="duplicate-resolution-heading" className="type-caption font-semibold text-foreground">Choose how to save</h2>
        <p className="mt-1 type-caption text-muted-foreground">This lesson may overlap with an existing memory.</p>
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        {choices.map((choice) => (
          <button
            key={choice.relation}
            type="button"
            disabled={busy}
            onClick={() => onResolve(choice.relation)}
            className="rounded-sm border border-border bg-background/60 p-3 text-left transition-colors duration-(--duration-fast) hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <span className="block type-caption font-medium text-foreground">{choice.title}</span>
            <span className="mt-1 block type-hint normal-case tracking-normal leading-relaxed text-muted-foreground">{choice.description}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
