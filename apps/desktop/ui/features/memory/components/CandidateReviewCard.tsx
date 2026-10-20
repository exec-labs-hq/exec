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
import { MemoryLines } from './MemoryLines.js';
import { MemoryTitle } from './MemoryTitle.js';
import { ProjectToken } from './ProjectToken.js';

export interface CandidateReviewCardProps {
  candidate: MemoryCandidateRecord;
  onClick: () => void;
  /** Set only in a list that spans projects. */
  projectName?: string | null;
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
  projectName,
  showLevel = true,
}: CandidateReviewCardProps): React.JSX.Element {
  const { needsRewrite } = assessCandidate(candidate);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col gap-1.5 px-3.5 py-3 text-left transition-colors duration-(--duration-fast) interactive-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex min-w-0 items-center justify-between gap-3">
        <h3 className="min-w-0 truncate type-caption font-semibold text-foreground">
          <MemoryTitle>{candidate.title}</MemoryTitle>
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          {showLevel ? <ConfidenceBadge candidate={candidate} /> : null}
          {needsRewrite && <SettingsStatus label="Needs rewrite" tone="attention" />}
          <RelationBadge relation={candidate.relation} />
          <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-sm text-muted-foreground transition-colors duration-(--duration-fast) group-hover:text-foreground">
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 type-hint normal-case tracking-normal text-muted-foreground">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <span title={candidate.writer_harness_id ? formatMemoryAgentName(candidate.writer_harness_id) : 'Coding agent'}>
            <HarnessIcon harnessId={candidate.writer_harness_id ?? 'agent'} label={candidate.writer_harness_id ? formatMemoryAgentName(candidate.writer_harness_id) : 'Coding agent'} size="sm" />
          </span>
          {projectName ? <ProjectToken name={projectName} /> : null}
          <MemoryLines lines={candidate.labels.slice(0, 3)} />
        </div>
        <span className="shrink-0 tabular-nums text-muted-foreground/80">
          {formatRelativeTime(candidate.created_at)}
        </span>
      </div>
    </button>
  );
}
