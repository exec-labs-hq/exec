import React, { useState } from 'react';
import { Icon } from '@astryxdesign/core/Icon';
import { ChevronRightGlyph } from '../../../components/icons/index.js';
import { SettingsStatus } from '../../settings/public.js';
import type { TrajectoryEventRecord } from '../model/types.js';
import { formatTimeOnly } from '../model/time.js';
import { TrajectoryEventInspector } from './TrajectoryEventInspector.js';

export interface TrajectoryEventContentProps {
  event: TrajectoryEventRecord;
  isSelectMode: boolean;
  isSelected: boolean;
  onToggleSelect: () => void;
  expanded?: boolean;
  onToggleExpand?: () => void;
  headerAddon?: React.ReactNode;
}

interface ParsedPayload {
  kind: 'tool_call' | 'tool_result' | 'user' | 'assistant' | 'developer' | 'outcome' | 'event';
  badgeLabel: string;
  toolName: string | null;
  previewText: string;
  rawPayload: string;
  parsedJson: Record<string, unknown> | null;
}

/** Who spoke, so the list reads Developer, then You, then Assistant, with tool work set apart. */
const ROLE_TONE: Readonly<Record<ParsedPayload['kind'], string>> = {
  developer: 'text-muted-foreground',
  user: 'font-medium text-foreground',
  assistant: 'font-medium text-primary',
  tool_call: 'text-muted-foreground',
  tool_result: 'text-muted-foreground/70',
  outcome: 'font-medium text-foreground',
  event: 'text-muted-foreground/70',
};

function parseEventPayload(event: TrajectoryEventRecord): ParsedPayload {
  const rawPayload = event.content_redacted || event.result_summary || '';
  let parsedJson: Record<string, unknown> | null = null;
  const trimmed = rawPayload.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsedJson = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      parsedJson = null;
    }
  }

  // A result also carries its tool's name, so it must be decided first or every
  // result would read as a second call.
  const isToolResult = event.event_kind === 'tool_result';
  const isToolCall =
    !isToolResult &&
    (event.event_kind === 'tool_use' ||
      event.event_kind === 'tool_call' ||
      Boolean(event.tool_name));
  const isUser = event.role === 'user' || event.event_kind === 'user_message';
  const isAssistant = event.role === 'assistant' || event.event_kind === 'assistant_message';
  const isDeveloper = event.role === 'developer' || event.role === 'system' || event.event_kind === 'system_message';
  const isOutcome = event.event_kind === 'outcome';

  let kind: ParsedPayload['kind'] = 'event';
  let badgeLabel = 'Event';
  let previewText = '';

  if (isToolCall) {
    kind = 'tool_call';
    badgeLabel = 'Tool call';
    if (parsedJson && typeof parsedJson === 'object') {
      const p = parsedJson;
      const cmd = p.CommandLine ?? p.command ?? p.cmd;
      const file = p.TargetFile ?? p.AbsolutePath ?? p.path;
      if (typeof cmd === 'string') previewText = `$ ${cmd}`;
      else if (typeof file === 'string') previewText = file;
      else if (typeof p.query === 'string') previewText = `"${p.query}"`;
      else if (typeof p.Instruction === 'string') previewText = p.Instruction;
      else if (typeof p.prompt === 'string') previewText = p.prompt;
    }
    if (!previewText && event.result_summary) previewText = event.result_summary;
    if (!previewText && rawPayload) previewText = rawPayload.split('\n')[0]?.trim() || '';
    if (!previewText) previewText = 'Tool call dispatched';
  } else if (isToolResult) {
    kind = 'tool_result';
    badgeLabel = 'Tool result';
    if (event.result_summary) {
      previewText = event.result_summary;
    } else if (rawPayload) {
      const lines = rawPayload.split('\n').filter((l) => l.trim().length > 0);
      previewText = lines.length > 1 ? `${lines[0]} (+${lines.length - 1} more lines)` : lines[0] || 'Result received';
    } else {
      previewText = 'Completed successfully';
    }
  } else if (isUser) {
    kind = 'user';
    badgeLabel = 'You';
    previewText = (rawPayload || event.result_summary || 'User prompt').split('\n')[0]?.trim() || '';
  } else if (isDeveloper) {
    kind = 'developer';
    badgeLabel = 'Developer';
    previewText = (rawPayload || event.result_summary || 'Instructions were not recorded').split('\n')[0]?.trim() || '';
  } else if (isAssistant) {
    kind = 'assistant';
    badgeLabel = 'Assistant';
    previewText = (rawPayload || event.result_summary || 'Response generated').split('\n')[0]?.trim() || '';
  } else if (isOutcome) {
    kind = 'outcome';
    badgeLabel = 'Outcome';
    previewText = event.outcome || event.result_summary || 'Outcome recorded';
  } else {
    badgeLabel = 'Activity';
    previewText = (rawPayload || event.result_summary || 'Activity recorded').split('\n')[0]?.trim() || '';
  }

  if (previewText.length > 95) {
    previewText = `${previewText.slice(0, 92).trimEnd()}...`;
  }

  return {
    kind,
    badgeLabel,
    toolName: isToolCall || isToolResult ? event.tool_name || null : null,
    previewText,
    rawPayload,
    parsedJson,
  };
}

export function TrajectoryEventContent({
  event,
  isSelectMode,
  isSelected,
  onToggleSelect,
  expanded: expandedProp,
  onToggleExpand: onToggleExpandProp,
  headerAddon,
}: TrajectoryEventContentProps): React.JSX.Element {
  const [internalExpanded, setInternalExpanded] = useState(false);
  const isExpanded = expandedProp !== undefined ? expandedProp : internalExpanded;
  const handleToggle = onToggleExpandProp ?? (() => setInternalExpanded((c) => !c));

  const time = formatTimeOnly(event.occurred_at);
  const { kind, badgeLabel, toolName, previewText, rawPayload, parsedJson } = parseEventPayload(event);

  const toolOutcome = event.outcome?.toLowerCase();
  const statusTone =
    toolOutcome === 'failed' || toolOutcome === 'failure'
      ? 'danger'
      : toolOutcome === 'passed' || toolOutcome === 'success'
        ? 'success'
        : 'neutral';

  return (
    <div
      className={
        'flex flex-col p-3 transition-colors border-b border-border/40 last:border-b-0 ' +
        (isSelected ? 'bg-accent/20' : 'interactive-surface')
      }
    >
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input')) {
            return;
          }
          handleToggle();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleToggle();
          }
        }}
        className="flex items-center justify-between gap-3 cursor-pointer select-none"
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {isSelectMode && (
            <input
              type="checkbox"
              checked={isSelected}
              onChange={(e) => {
                e.stopPropagation();
                onToggleSelect();
              }}
              onClick={(e) => e.stopPropagation()}
              aria-label={`Select event at ${time}`}
              className="rounded-compact-control border-border text-primary focus:ring-ring shrink-0"
            />
          )}

          <span
            className={`shrink-0 text-muted-foreground transition-transform duration-(--duration-fast) ${
              isExpanded ? 'rotate-90 text-foreground' : ''
            }`}
          >
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>

          <span className="type-hint shrink-0 normal-case tracking-normal text-muted-foreground/80 tabular-nums">
            {time}
          </span>

          {headerAddon}

          <span className={`w-24 shrink-0 type-hint normal-case tracking-normal ${ROLE_TONE[kind]}`}>
            {badgeLabel}
          </span>

          {toolName ? (
            <code
              title={kind === 'tool_call' ? `Tool: ${toolName}` : `Result of ${toolName}`}
              className="max-w-36 shrink-0 truncate rounded-sm border border-border/50 bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
            >
              {toolName}
            </code>
          ) : null}

          <p className="min-w-0 flex-1 truncate type-caption text-foreground/90 font-mono text-[11.5px]">
            {previewText}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {event.outcome && (
            <SettingsStatus label={event.outcome} tone={statusTone} />
          )}
        </div>
      </div>

      {isExpanded ? <TrajectoryEventInspector kind={kind} rawPayload={rawPayload} parsedJson={parsedJson} resultSummary={event.result_summary} /> : null}
      {isExpanded && event.truncated ? (
        <p className="mt-1.5 type-hint normal-case tracking-normal text-muted-foreground">This event is long. Only the first part is shown.</p>
      ) : null}
    </div>
  );
}
