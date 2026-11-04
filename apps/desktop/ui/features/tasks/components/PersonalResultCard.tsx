import { SemanticToken } from '../../../components/SemanticToken.js';
import { personalResultKind, personalResultState } from '../model/personal-serialize.js';
import type { PersonalResourceOpenPort, PersonalResult } from '../model/personal-types.js';

export const OPEN_UNAVAILABLE = 'Opening results is not available yet.';

/** A compact result descriptor. Open goes through the typed host port, never a path or URL. */
export function PersonalResultCard({ result, conversationId, onOpenResource }: {
  result: PersonalResult;
  conversationId: string;
  onOpenResource?: PersonalResourceOpenPort;
}): React.JSX.Element {
  const draft = result.resource.state === 'draft';
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-card border border-border bg-card px-3 py-2" data-result-id={result.resource.resourceId}>
      <div className="min-w-0 flex-1">
        <p className="truncate type-caption text-foreground" title={result.resource.title}>{result.resource.title}</p>
        <p className="type-hint normal-case tracking-normal text-muted-foreground">{personalResultKind(result)} - {personalResultState(result)}</p>
      </div>
      {draft && <SemanticToken label="Draft" tone="warning" />}
      <button type="button" disabled={!onOpenResource} title={onOpenResource ? undefined : OPEN_UNAVAILABLE}
        aria-label={`${draft ? 'Open draft' : 'Open'} ${result.resource.title}`}
        className="rounded-sm px-2 py-1 type-caption interactive-surface focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => onOpenResource?.({ conversationId, workerId: result.workerId, generation: result.generation,
          reportRevision: result.reportRevision, resource: result.resource })}>
        {draft ? 'Open draft' : 'Open'}
      </button>
    </div>
  );
}
