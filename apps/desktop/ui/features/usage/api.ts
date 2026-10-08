import type { CodingHarnessUsageReport } from './model/contracts.js';
import { invokeFinite } from '../../platform/tauri/client.js';
import { isBrowserPreview } from '../../platform/tauri/runtime.js';

function previewReport(lookbackDays: number): CodingHarnessUsageReport {
  const now = new Date();
  const buckets = Array.from({ length: lookbackDays }, (_, offset) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const scale = 1 + ((offset * 7) % 5);
    return [
      { harnessId: 'codex', model: 'gpt-5.2-codex', base: 40_000_000, cost: 12 },
      { harnessId: 'claude_code', model: 'claude-opus-4-5', base: 9_000_000, cost: 18 },
    ].map(({ harnessId, model, base, cost }) => ({
      day,
      harnessId,
      model,
      tokens: {
        uncachedInputTokens: Math.round(base * scale * 0.02),
        cacheReadTokens: Math.round(base * scale * 0.9),
        cacheWriteTokens: Math.round(base * scale * 0.05),
        outputTokens: Math.round(base * scale * 0.03),
        reasoningTokens: Math.round(base * scale * 0.01),
      },
      costUsd: cost * scale,
      unpricedTokens: 0,
    }));
  }).flat();
  return {
    generatedAt: Math.floor(now.getTime() / 1000),
    lookbackDays,
    pricingAsOf: '2026-10-08',
    harnesses: [
      { harnessId: 'codex', displayName: 'Codex', status: 'ok' },
      { harnessId: 'claude_code', displayName: 'Claude Code', status: 'ok' },
    ],
    buckets,
  };
}

export const getCodingHarnessUsageReport = (lookbackDays: number): Promise<CodingHarnessUsageReport> =>
  isBrowserPreview
    ? Promise.resolve(previewReport(lookbackDays))
    : invokeFinite<CodingHarnessUsageReport>('coding_harness_usage_report', { lookback_days: lookbackDays });
