import { useState } from 'react';
import { SettingsButton, SettingsGroup } from '../../settings/public.js';
import { formatMemoryAgentName } from '../model/agent-name.js';
import { normalizeEpochMs } from '../model/time.js';
import type { MemoryEvidenceItem } from '../model/types.js';

export interface EvidenceListProps {
  evidence: readonly MemoryEvidenceItem[];
  onOpenTrajectory?: (trajectoryId: string) => void;
}

const COLLAPSED_CHARS = 280;

function speaker(item: MemoryEvidenceItem): string {
  if (item.role === 'user') return 'You wrote';
  if (item.tool_name) return `Tool ${item.tool_name}`;
  if (item.role === 'tool') return 'Tool output';
  return 'Agent replied';
}

function sourceLine(item: MemoryEvidenceItem): string {
  const parts = [item.harness_id ? formatMemoryAgentName(item.harness_id) : null];
  if (item.occurred_at) {
    parts.push(new Date(normalizeEpochMs(item.occurred_at)).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));
  }
  return parts.filter(Boolean).join(' · ');
}

function EvidenceRow({ item, onOpenTrajectory }: { item: MemoryEvidenceItem; onOpenTrajectory?: (id: string) => void }): React.JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const excerpt = item.excerpt?.trim() ?? '';
  const long = excerpt.length > COLLAPSED_CHARS;
  const shown = long && !expanded ? `${excerpt.slice(0, COLLAPSED_CHARS).trimEnd()}...` : excerpt;
  const source = sourceLine(item);

  return (
    <div className="flex flex-col gap-2 px-3.5 py-3">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate type-hint normal-case tracking-normal text-muted-foreground">
          <span className="font-medium text-foreground">{speaker(item)}</span>
          {source && <span>{` · ${source}`}</span>}
        </p>
        {item.trajectory_id && onOpenTrajectory && (
          <SettingsButton label="Open session" variant="quiet" onClick={() => onOpenTrajectory(item.trajectory_id!)} />
        )}
      </div>
      {excerpt ? (
        <blockquote className="whitespace-pre-wrap break-words border-l-2 border-border-strong pl-3 type-caption leading-relaxed text-foreground">
          {shown}
          {long && (
            <button
              type="button"
              onClick={() => setExpanded((value) => !value)}
              className="ml-1.5 rounded-sm type-caption font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {expanded ? 'Show less' : 'Show more'}
            </button>
          )}
        </blockquote>
      ) : (
        <p className="type-caption text-muted-foreground">This session text is no longer stored.</p>
      )}
    </div>
  );
}

/** Session excerpts that support a memory or suggestion, oldest first. */
export function EvidenceList({ evidence, onOpenTrajectory }: EvidenceListProps): React.JSX.Element | null {
  if (evidence.length === 0) return null;
  return (
    <SettingsGroup title="Evidence" note={`${evidence.length} ${evidence.length === 1 ? 'excerpt' : 'excerpts'}`}>
      {evidence.map((item) => <EvidenceRow key={item.id} item={item} onOpenTrajectory={onOpenTrajectory} />)}
    </SettingsGroup>
  );
}
