/** Pi usage: each completed assistant response carries a turn-scoped delta. */

import type { HarnessEvent } from '../../protocol.js';
import type { PiAssistantMessage } from './protocol.js';

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Pi attaches usage to each completed assistant response, including responses
 * before and after tool calls. Each is therefore a turn-scoped delta, never a
 * session snapshot. Pi documents `cost` as a calculation from model pricing,
 * so it is retained as a harness estimate, not presented as billed USD.
 */
export function piUsageEvent(message: PiAssistantMessage): Extract<HarnessEvent, { kind: 'usage' }> | null {
  const usage = asObject(message.usage);
  if (!usage) return null;
  const inputTokens = nonNegativeInteger(usage.input);
  const outputTokens = nonNegativeInteger(usage.output);
  const cachedReadTokens = nonNegativeInteger(usage.cacheRead);
  const cachedWriteTokens = nonNegativeInteger(usage.cacheWrite);
  const reasoningOutputTokens = nonNegativeInteger(usage.reasoning);
  const totalTokens = nonNegativeInteger(usage.totalTokens);
  const cost = asObject(usage.cost);
  const inputCostUsdMicros = usdMicros(cost?.input);
  const outputCostUsdMicros = usdMicros(cost?.output);
  const cachedReadCostUsdMicros = usdMicros(cost?.cacheRead);
  const cachedWriteCostUsdMicros = usdMicros(cost?.cacheWrite);
  const totalCostUsdMicros = usdMicros(cost?.total);
  const hasTokens = inputTokens !== undefined
    || outputTokens !== undefined
    || cachedReadTokens !== undefined
    || cachedWriteTokens !== undefined
    || reasoningOutputTokens !== undefined
    || totalTokens !== undefined;
  const hasCost = inputCostUsdMicros !== undefined
    || outputCostUsdMicros !== undefined
    || cachedReadCostUsdMicros !== undefined
    || cachedWriteCostUsdMicros !== undefined
    || totalCostUsdMicros !== undefined;
  if (!hasTokens && !hasCost) return null;
  return {
    kind: 'usage',
    scope: 'turn',
    aggregation: 'incremental',
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedReadTokens !== undefined ? { cachedReadTokens } : {}),
    ...(cachedWriteTokens !== undefined ? { cachedWriteTokens } : {}),
    ...(reasoningOutputTokens !== undefined ? { reasoningOutputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(hasCost ? {
      costSource: 'harness_estimated' as const,
      ...(inputCostUsdMicros !== undefined ? { inputCostUsdMicros } : {}),
      ...(outputCostUsdMicros !== undefined ? { outputCostUsdMicros } : {}),
      ...(cachedReadCostUsdMicros !== undefined ? { cachedReadCostUsdMicros } : {}),
      ...(cachedWriteCostUsdMicros !== undefined ? { cachedWriteCostUsdMicros } : {}),
      ...(totalCostUsdMicros !== undefined ? { totalCostUsdMicros } : {}),
    } : {}),
  };
}

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function usdMicros(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return undefined;
  const micros = Math.round(value * 1_000_000);
  return Number.isSafeInteger(micros) ? micros : undefined;
}
