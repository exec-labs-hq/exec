import React from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { HarnessIcon } from '../../agents/HarnessIcon.js';
import { SettingsStatus, type SettingsStatusTone } from '../../settings/public.js';
import { formatCount } from '../model/format.js';
import type { SourceDescriptor } from '../model/types.js';

export interface SourceStatusCardProps {
  source: SourceDescriptor;
  onClick: () => void;
}

function sessionsLabel(source: SourceDescriptor): string | null {
  const count = source.discovered_count;
  if (count === null || count === undefined) return null;
  return `${formatCount(count)} ${count === 1 ? 'session' : 'sessions'}`;
}

function resolveSyncFact(source: SourceDescriptor): {
  label: string;
  badge?: { label: string; tone: SettingsStatusTone };
} {
  if (!source.enabled) {
    return {
      label: 'Collection disabled',
      badge: { label: 'Off', tone: 'neutral' },
    };
  }

  switch (source.status) {
    case 'unavailable':
      return {
        label: 'Not detected on this Mac',
        badge: { label: 'Not found', tone: 'neutral' },
      };
    case 'degraded':
      return {
        label: source.diagnostic_code ? `Error: ${source.diagnostic_code}` : 'Needs attention',
        badge: { label: 'Needs attention', tone: 'attention' },
      };
    case 'scanning':
      return {
        label: sessionsLabel(source) ?? 'Syncing',
        badge: { label: 'Syncing', tone: 'attention' },
      };
    case 'healthy':
    case 'idle':
    default:
      return { label: sessionsLabel(source) ?? 'Up to date' };
  }
}

export function SourceStatusCard({
  source,
  onClick,
}: SourceStatusCardProps): React.JSX.Element {
  const { label, badge } = resolveSyncFact(source);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center justify-between gap-3.5 p-4 text-left transition-all duration-(--duration-fast) hover:bg-muted/40 active:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none"
    >
      <div className="flex min-w-0 items-center gap-3.5">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-sm bg-muted/50 border border-border/50 shadow-panel">
          <HarnessIcon
            harnessId={source.harness_id}
            label={source.display_name}
            size="md"
          />
        </div>
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-foreground tracking-tight group-hover:text-primary transition-colors">
            {source.display_name}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground/80">
            {label}
          </p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2.5">
        {badge && <SettingsStatus label={badge.label} tone={badge.tone} />}
        <span className="text-muted-foreground/60 transition-transform duration-(--duration-fast) group-hover:translate-x-0.5 group-hover:text-foreground">
          <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
        </span>
      </div>
    </button>
  );
}
