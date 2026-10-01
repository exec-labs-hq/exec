import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/public.js';
import type { MemoryCandidateRecord } from '../model/types.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { normalizeEpochMs } from '../model/time.js';
import { assessCandidate } from '../model/candidate-review.js';
import { RelationBadge } from './RelationBadge.js';

export interface CandidateReviewCardProps {
  candidate: MemoryCandidateRecord;
  onClick: () => void;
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

function getOriginDescription(candidate: MemoryCandidateRecord): string {
  switch (candidate.origin) {
    case 'scan':
      return 'Identified from a session pattern';
    case 'legacy':
      return 'From an earlier version of Memory';
    default:
      return 'Suggested lesson';
  }
}

function getDisplayTitle(candidate: MemoryCandidateRecord): string {
  if (candidate.title !== 'User Correction Preference') return candidate.title;
  const directive = candidate.body.replace(/^Instruction:\s*/i, '').split('\n')[0]?.trim();
  if (!directive) return candidate.title;
  return directive.length > 88 ? `${directive.slice(0, 85).trimEnd()}...` : directive;
}

export function CandidateReviewCard({
  candidate,
  onClick,
}: CandidateReviewCardProps): React.JSX.Element {
  const displayTitle = getDisplayTitle(candidate);
  const { needsRewrite } = assessCandidate(candidate);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full flex-col gap-2 p-4 text-left transition-all duration-(--duration-fast) hover:bg-muted/40 active:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
    >
      <div className="flex items-start justify-between gap-3">
        <h3 className="text-sm font-medium text-foreground tracking-tight group-hover:text-primary transition-colors line-clamp-1">
          {displayTitle}
        </h3>
        <div className="flex shrink-0 items-center gap-2">
          {needsRewrite && <SettingsStatus label="Needs rewrite" tone="attention" />}
          {candidate.labels.slice(0, 1).map((label) => <SettingsStatus key={label} label={label} tone="neutral" />)}
          <RelationBadge relation={candidate.relation} />
          <span className="text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        </div>
      </div>

      <p className="type-caption text-muted-foreground/90 line-clamp-2 leading-relaxed">
        {candidate.body}
      </p>

      <div className="mt-1 flex items-center justify-between gap-2 type-hint normal-case tracking-normal text-muted-foreground">
        <span className="text-muted-foreground">
          {candidate.writer_harness_id ? `Drafted by ${formatMemoryAgentName(candidate.writer_harness_id)}` : getOriginDescription(candidate)}
        </span>
        <span className="shrink-0 text-muted-foreground/80">
          {formatRelativeTime(candidate.created_at)}
        </span>
      </div>
    </button>
  );
}
