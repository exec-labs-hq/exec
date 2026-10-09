import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/public.js';
import { HarnessIcon } from '../../agents/public.js';
import type { MemoryCandidateRecord } from '../model/types.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { normalizeEpochMs } from '../model/time.js';
import { assessCandidate } from '../model/candidate-review.js';
import { ConfidenceBadge } from './ConfidenceBadge.js';
import { RelationBadge } from './RelationBadge.js';
import { MemoryTitle } from './MemoryTitle.js';

export interface CandidateReviewCardProps {
  candidate: MemoryCandidateRecord;
  onClick: () => void;
  /** Names the project when the card sits in a list that does not group by project. */
  projectLabel?: string;
  /** Turn off where the surrounding card already names the level, so it is not repeated. */
  showLevel?: boolean;
}

function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - normalizeEpochMs(timestamp)) / 1000));
  if (diffSec < 60) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.floor(diffHours / 24);
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 7) return `${diffDays}d ago`;
  return new Date(normalizeEpochMs(timestamp)).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function CandidateReviewCard({
  candidate,
  onClick,
  projectLabel,
  showLevel = true,
}: CandidateReviewCardProps): React.JSX.Element {
  const { needsRewrite } = assessCandidate(candidate);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col gap-2 px-4 py-3 text-left transition-colors duration-(--duration-fast) hover:bg-muted/40 active:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-sm font-medium text-foreground tracking-tight group-hover:text-primary transition-colors line-clamp-1">
          <MemoryTitle>{candidate.title}</MemoryTitle>
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          {showLevel ? <ConfidenceBadge candidate={candidate} /> : null}
          {needsRewrite && <SettingsStatus label="Needs rewrite" tone="attention" />}
          {candidate.labels.slice(0, 1).map((label) => <SettingsStatus key={label} label={label} tone="neutral" />)}
          <RelationBadge relation={candidate.relation} />
          <span className="text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 type-hint normal-case tracking-normal text-muted-foreground">
        <span className="flex min-w-0 items-center gap-1.5">
          <span title={candidate.writer_harness_id ? formatMemoryAgentName(candidate.writer_harness_id) : 'Coding agent'}>
            <HarnessIcon harnessId={candidate.writer_harness_id ?? 'agent'} label={candidate.writer_harness_id ? formatMemoryAgentName(candidate.writer_harness_id) : 'Coding agent'} size="sm" />
          </span>
          {projectLabel ? <span className="truncate">{projectLabel}</span> : null}
        </span>
        <span className="shrink-0 text-muted-foreground/80">
          {formatRelativeTime(candidate.created_at)}
        </span>
      </div>
    </button>
  );
}
