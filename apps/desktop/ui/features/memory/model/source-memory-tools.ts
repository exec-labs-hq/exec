import type { SettingsStatusTone } from '../../settings/public.js';
import type { SourceDescriptor, SourceMcpConfigResult } from './types.js';

export type MemoryToolsAction = 'set_up' | 'update' | 'retry' | null;

export interface MemoryToolsView {
  status: { label: string; tone: SettingsStatusTone } | null;
  description: string;
  action: MemoryToolsAction;
}

function toolList(tools: readonly string[]): string {
  return tools.join(', ');
}

/**
 * Describes the Memory tools row from the stored configuration, with the last
 * setup attempt in this view taking precedence only when it needs attention.
 */
export function memoryToolsView(
  source: Pick<SourceDescriptor, 'display_name' | 'mcp_tools'>,
  lastResult: SourceMcpConfigResult | null,
): MemoryToolsView {
  const agent = source.display_name;
  if (lastResult?.status === 'failed') {
    return {
      status: { label: 'Failed', tone: 'attention' },
      description: lastResult.error ?? 'Setup did not finish. Try again.',
      action: 'retry',
    };
  }
  if (lastResult?.status === 'needs_user_approval') {
    return {
      status: { label: 'Action needed', tone: 'attention' },
      description: lastResult.guidance ?? `Open ${agent} once, then try again.`,
      action: 'retry',
    };
  }

  const stored = source.mcp_tools;
  if (stored?.state === 'configured' || (!stored && lastResult?.status === 'configured')) {
    return {
      status: { label: 'Configured', tone: 'success' },
      description: `${agent} can search, read, and save approved memories without asking each time.`,
      action: null,
    };
  }
  if (stored?.state === 'partial') {
    const count = stored.missing_tools.length;
    return {
      status: { label: 'Update available', tone: 'attention' },
      description: `${count} ${count === 1 ? 'tool still asks' : 'tools still ask'} before each use: ${toolList(stored.missing_tools)}.`,
      action: 'update',
    };
  }
  if (stored?.state === 'outdated') {
    return {
      status: { label: 'Update available', tone: 'attention' },
      description: 'Remove old Exec memory tool permissions. The three current memory tools stay available.',
      action: 'update',
    };
  }
  if (stored?.state === 'agent_not_initialized') {
    return {
      status: { label: 'Not found', tone: 'neutral' },
      description: `Open ${agent} once to create its settings, then set up memory tools.`,
      action: 'set_up',
    };
  }
  return {
    status: null,
    description: `Let ${agent} search, read, and save approved memories without asking each time.`,
    action: 'set_up',
  };
}
