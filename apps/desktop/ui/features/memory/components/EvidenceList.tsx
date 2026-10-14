import { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { JumpToAnchorGlyph, QuoteGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/public.js';
import { SettingsButton } from '../../settings/public.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { MemoryMarkdown } from './MemoryMarkdown.js';
import { normalizeEpochMs } from '../model/time.js';
import type { MemoryEvidenceItem } from '../model/types.js';

export interface EvidenceListProps {
  evidence: readonly MemoryEvidenceItem[];
  onOpenTrajectory?: (trajectoryId: string) => void;
}

const COLLAPSED_CHARS = 280;
/** Excerpts shown first, and added by each "Show more". */
const EVIDENCE_PAGE = 5;

function speaker(item: MemoryEvidenceItem): string {
  if (item.role === 'user') return 'You wrote';
  if (item.tool_name) return `Tool ${item.tool_name}`;
  if (item.role === 'tool') return 'Tool output';
  return 'Agent replied';
}

function dateLabel(timestamp: number | null | undefined): string | null {
  if (!timestamp) return null;
  return new Date(normalizeEpochMs(timestamp)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function EvidenceRow({ item, index, onOpenTrajectory }: {
  item: MemoryEvidenceItem;
  index: number;
  onOpenTrajectory?: (id: string) => void;
}): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const excerpt = item.excerpt?.trim() ?? '';
  const long = excerpt.length > COLLAPSED_CHARS;
  const shown = long && !expanded ? `${excerpt.slice(0, COLLAPSED_CHARS).trimEnd()}...` : excerpt;
  const agentName = item.harness_id ? formatMemoryAgentName(item.harness_id) : null;
  const date = dateLabel(item.occurred_at);

  return (
    <article className="rounded-card border border-border bg-card/70 p-4 shadow-inset-hairline">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 items-start gap-3">
          <span aria-hidden="true" className="flex size-7 shrink-0 items-center justify-center rounded-sm bg-primary/10 type-hint font-semibold text-primary">
            {String(index + 1).padStart(2, '0')}
          </span>
          <div className="min-w-0">
            <p className="type-caption font-medium text-foreground">{speaker(item)}</p>
            {(agentName || date) && (
              <p className="mt-0.5 flex items-center gap-1.5 type-hint normal-case tracking-normal text-muted-foreground">
                {item.harness_id && <HarnessIcon harnessId={item.harness_id} label="" size="sm" />}
                {agentName && <span>{agentName}</span>}
                {agentName && date && <span aria-hidden="true">·</span>}
                {date && <span>{date}</span>}
              </p>
            )}
          </div>
        </div>
        {item.trajectory_id && onOpenTrajectory && (
          <SettingsButton label="Open session" icon={JumpToAnchorGlyph} variant="quiet" onClick={() => onOpenTrajectory(item.trajectory_id!)} />
        )}
      </div>
      <div className="mt-3 rounded-sm border border-border bg-background/50 px-3.5 py-3">
        {excerpt ? (
          <blockquote>
            <MemoryMarkdown>{shown}</MemoryMarkdown>
            {long && (
              <button
                type="button"
                onClick={() => setExpanded((value) => !value)}
                aria-expanded={expanded}
                className="mt-1 rounded-sm type-caption font-medium text-primary interactive-surface hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {expanded ? 'Show less' : 'Show more'}
              </button>
            )}
          </blockquote>
        ) : <p className="type-caption text-muted-foreground">This session text is no longer stored.</p>}
      </div>
    </article>
  );
}

/** Session excerpts that support a memory or suggestion, oldest first. */
export function EvidenceList({ evidence, onOpenTrajectory }: EvidenceListProps): React.JSX.Element | null {
  const [visible, setVisible] = useState(EVIDENCE_PAGE);
  if (evidence.length === 0) return null;
  const remaining = evidence.length - visible;
  return (
    <section aria-labelledby="memory-evidence-heading">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="flex size-7 items-center justify-center rounded-sm bg-muted text-muted-foreground">
            <Icon icon={QuoteGlyph} size="sm" color="inherit" />
          </span>
          <h2 id="memory-evidence-heading" className="type-caption font-semibold text-foreground">Evidence</h2>
        </div>
        <span className="rounded-sm bg-muted px-2 py-1 type-hint normal-case tracking-normal text-muted-foreground">
          {evidence.length} {evidence.length === 1 ? 'excerpt' : 'excerpts'}
        </span>
      </div>
      <div className="flex flex-col gap-2.5">
        {evidence.slice(0, visible).map((item, index) => <EvidenceRow key={item.id} item={item} index={index} onOpenTrajectory={onOpenTrajectory} />)}
      </div>
      {remaining > 0 && (
        <div className="flex justify-center pt-2">
          <SettingsButton
            label={`Show ${Math.min(EVIDENCE_PAGE, remaining)} more`}
            variant="quiet"
            onClick={() => setVisible((count) => count + EVIDENCE_PAGE)}
          />
        </div>
      )}
    </section>
  );
}
