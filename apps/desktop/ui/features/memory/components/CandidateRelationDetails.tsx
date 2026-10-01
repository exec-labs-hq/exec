import type { MemoryCandidateRecord, MemoryRecord } from '../model/types.js';
import { LineDiff } from './LineDiff.js';
import { RelationBadge } from './RelationBadge.js';

export function CandidateRelationDetails({
  candidate,
  target,
}: {
  candidate: MemoryCandidateRecord;
  target?: MemoryRecord | null;
}): React.JSX.Element | null {
  if (!candidate.relation) return null;
  const targetTitle = target?.title ?? 'the existing memory';

  return (
    <section className="flex flex-col gap-3 rounded-sm border border-border bg-card/40 p-3.5 shadow-panel">
      <div className="flex items-center justify-between gap-3">
        <h2 className="type-caption font-medium text-foreground">How this relates</h2>
        <RelationBadge relation={candidate.relation} />
      </div>
      {candidate.relation === 'new' ? <p className="type-caption text-muted-foreground">This is a new lesson.</p> : null}
      {candidate.relation === 'adds_detail' ? (
        <>
          <p className="type-caption text-muted-foreground">Adds detail to {targetTitle}.</p>
          {target ? <LineDiff current={target.body} proposed={candidate.body} /> : null}
        </>
      ) : null}
      {candidate.relation === 'replaces' ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <article><h3 className="type-hint text-muted-foreground">Current</h3><p className="mt-1 whitespace-pre-wrap type-caption text-foreground">{target?.body ?? targetTitle}</p></article>
          <article><h3 className="type-hint text-muted-foreground">Proposed</h3><p className="mt-1 whitespace-pre-wrap type-caption text-foreground">{candidate.body}</p></article>
        </div>
      ) : null}
      {candidate.relation === 'possible_duplicate' ? <p className="type-caption text-muted-foreground">This may repeat {targetTitle}. Choose whether to keep it, merge it, or dismiss it.</p> : null}
    </section>
  );
}
