import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { formatCost, formatDay, formatTokens } from '../lib/format.js';
import { bucket, report } from '../model/__tests__/fixtures.js';
import { summarizeUsage } from '../model/summarize.js';
import { UsageChart } from '../components/UsageChart.js';

describe('UsageChart', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  test('separates active day and metric with flex gap and space rather than a minus-like hyphen', async () => {
    const summary = summarizeUsage(
      report({
        lookbackDays: 7,
        buckets: [
          bucket({
            day: '2026-10-07',
            harnessId: 'codex',
            model: 'gpt-5.2-codex',
            tokens: { uncachedInputTokens: 200, cacheReadTokens: 20, cacheWriteTokens: 10, outputTokens: 20, reasoningTokens: 0 },
            costUsd: 3.25,
          }),
          bucket({
            day: '2026-10-08',
            harnessId: 'codex',
            model: 'gpt-5.2-codex',
            tokens: { uncachedInputTokens: 800, cacheReadTokens: 20, cacheWriteTokens: 10, outputTokens: 12, reasoningTokens: 0 },
            costUsd: 12.4,
          }),
        ],
      }),
    );

    await act(async () => {
      root.render(<UsageChart summary={summary} metric="cost" onMetricChange={vi.fn()} />);
    });

    const live = host.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(live.className).toContain('flex');
    expect(live.className).toContain('gap-2');
    expect(live.textContent).not.toContain(' - ');
    expect(live.textContent).not.toMatch(/-\s*\$|-\s*\d/);
    expect(live.textContent).toBe(`${formatDay('2026-10-08')} ${formatCost(12.4, false)}`);

    const dayBars = [...host.querySelectorAll<SVGRectElement>('svg rect[role="img"]')];
    const oct7Index = summary.days.findIndex((day) => day.day === '2026-10-07');
    await act(async () => {
      dayBars[oct7Index]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    });
    expect(live.textContent).toBe(`${formatDay('2026-10-07')} ${formatCost(3.25, false)}`);

    await act(async () => {
      root.render(<UsageChart summary={summary} metric="tokens" onMetricChange={vi.fn()} />);
    });
    const tokensLive = host.querySelector<HTMLElement>('[aria-live="polite"]')!;
    expect(tokensLive.textContent).not.toContain(' - ');
    expect(tokensLive.textContent).toBe(`${formatDay('2026-10-07')} ${formatTokens(250)}`);
  });
});
