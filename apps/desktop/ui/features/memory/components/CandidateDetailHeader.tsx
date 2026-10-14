import { Icon } from '@astryxdesign/core/Icon';
import { BackGlyph, MemoryGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import type { MemoryCandidateRecord } from '../model/types.js';
import { ConfidenceBadge } from './ConfidenceBadge.js';

export function CandidateDetailHeader({ candidate, onBack }: {
  candidate: MemoryCandidateRecord;
  onBack: () => void;
}): React.JSX.Element {
  return (
    <>
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 self-start rounded-sm type-button text-muted-foreground transition-colors duration-(--duration-fast) interactive-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon icon={BackGlyph} size="xsm" color="inherit" />
        Review
      </button>
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-sm border border-primary/20 bg-primary/10 text-primary">
            <Icon icon={MemoryGlyph} size="md" color="inherit" />
          </span>
          <div className="min-w-0">
            <h1 className="type-display text-foreground">Review suggested lesson</h1>
            <p className="mt-1 type-caption text-muted-foreground">Edit this lesson before making it available to coding agents.</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ConfidenceBadge candidate={candidate} />
          {candidate.writer_harness_id && (
            <span title={formatMemoryAgentName(candidate.writer_harness_id)} className="flex size-7 items-center justify-center rounded-sm border border-border bg-card">
              <HarnessIcon harnessId={candidate.writer_harness_id} label={formatMemoryAgentName(candidate.writer_harness_id)} size="sm" />
            </span>
          )}
        </div>
      </header>
    </>
  );
}
