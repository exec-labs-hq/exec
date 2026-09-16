import { formatUsageTokens } from '../lib/formatters.js';
import type { UsageTokenTotals } from './view.js';

export interface UsageMetricTileData {
  label: string;
  value: string;
  description?: string;
  recorded: boolean;
}

/** Stable data for the five visible token metric tiles. */
export function tokenMetricTiles(tokens: UsageTokenTotals): UsageMetricTileData[] {
  return [
    { label: 'Input', value: formatUsageTokens(tokens.inputTokens), description: 'tokens', recorded: true },
    { label: 'Output', value: formatUsageTokens(tokens.outputTokens), description: 'tokens', recorded: true },
    {
      label: 'Cache read', value: tokens.cacheReadTokens != null ? formatUsageTokens(tokens.cacheReadTokens) : '-',
      description: tokens.cacheReadTokens != null ? 'tokens' : 'unrecorded', recorded: tokens.cacheReadTokens != null,
    },
    {
      label: 'Cache write', value: tokens.cacheWriteTokens != null ? formatUsageTokens(tokens.cacheWriteTokens) : '-',
      description: tokens.cacheWriteTokens != null ? 'tokens' : 'unrecorded', recorded: tokens.cacheWriteTokens != null,
    },
    {
      label: 'Reasoning', value: tokens.reasoningTokens != null ? formatUsageTokens(tokens.reasoningTokens) : '-',
      description: tokens.reasoningTokens != null ? 'tokens' : 'unrecorded', recorded: tokens.reasoningTokens != null,
    },
  ];
}
