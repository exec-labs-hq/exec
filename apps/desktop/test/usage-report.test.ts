import assert from 'node:assert/strict';
import test from 'node:test';

import type { CodingHarnessUsageReport } from '../ui/features/usage/model/contracts.js';
import {
  harnessColorTokens,
  usageLookbackDays,
  usageOverviewFromReport,
} from '../ui/features/usage/model/report.js';
import { formatUsageCost } from '../ui/features/usage/lib/formatters.js';
import { tokenMetricTiles } from '../ui/features/usage/model/metric-tiles.js';

test('partial cost that rounds to zero is not presented as zero activity', () => {
  assert.equal(
    formatUsageCost({ amount: 0, currency: 'USD', state: 'partial' }),
    'Cost incomplete',
  );
});

function createMockReport(): CodingHarnessUsageReport {
  return {
    lookbackDays: 7,
    generatedAt: 1773000000,
    summary: {
      inputTokens: 1000,
      outputTokens: 500,
      cachedReadTokens: 200,
      cachedWriteTokens: 50,
      reasoningTokens: 100,
      totalTokens: 1850,
      cost: {
        currency: 'USD',
        costUsd: 12.5,
        accuracy: 'harness_reported',
      },
    },
    repositories: [
      {
        repositoryId: 'repo-alpha',
        repositoryName: 'Vox Core',
        summary: {
          inputTokens: 600,
          outputTokens: 300,
          cachedReadTokens: 100,
          cachedWriteTokens: 30,
          reasoningTokens: 50,
          totalTokens: 1080,
          cost: {
            currency: 'USD',
            costUsd: 8.0,
            accuracy: 'harness_reported',
          },
        },
        byHarness: [
          {
            harnessId: 'claude_code',
            displayName: 'Claude Code',
            sessionsWithUsage: 4,
            summary: {
              inputTokens: 400,
              outputTokens: 200,
              cachedReadTokens: 50,
              cachedWriteTokens: 20,
              reasoningTokens: 0,
              totalTokens: 670,
              cost: { currency: 'USD', costUsd: 5.5, accuracy: 'harness_reported' },
            },
            daily: [
              {
                day: '2026-03-08',
                summary: {
                  inputTokens: 400,
                  outputTokens: 200,
                  cachedReadTokens: 50,
                  cachedWriteTokens: 20,
                  reasoningTokens: 0,
                  totalTokens: 670,
                  cost: { currency: 'USD', costUsd: 5.5, accuracy: 'harness_reported' },
                },
              },
            ],
          },
          {
            harnessId: 'codex',
            displayName: 'Codex',
            sessionsWithUsage: 2,
            summary: {
              inputTokens: 200,
              outputTokens: 100,
              cachedReadTokens: 50,
              cachedWriteTokens: 10,
              reasoningTokens: 50,
              totalTokens: 410,
              cost: { currency: 'USD', costUsd: 2.5, accuracy: 'harness_reported' },
            },
            daily: [
              {
                day: '2026-03-08',
                summary: {
                  inputTokens: 200,
                  outputTokens: 100,
                  cachedReadTokens: 50,
                  cachedWriteTokens: 10,
                  reasoningTokens: 50,
                  totalTokens: 410,
                  cost: { currency: 'USD', costUsd: 2.5, accuracy: 'harness_reported' },
                },
              },
            ],
          },
        ],
        daily: [
          {
            day: '2026-03-08',
            summary: {
              inputTokens: 600,
              outputTokens: 300,
              cachedReadTokens: 100,
              cachedWriteTokens: 30,
              reasoningTokens: 50,
              totalTokens: 1080,
              cost: { currency: 'USD', costUsd: 8.0, accuracy: 'harness_reported' },
            },
          },
        ],
      },
    ],
    sources: [
      {
        harnessId: 'claude_code',
        displayName: 'Claude Code',
        status: 'available',
        recordsRead: 12,
        sessionsWithUsage: 4,
      },
      {
        harnessId: 'codex',
        displayName: 'Codex',
        status: 'available',
        recordsRead: 6,
        sessionsWithUsage: 2,
      },
    ],
    coverage: [
      {
        integrationId: 'antigravity',
        displayName: 'Antigravity',
        state: 'unsupported_history',
        recordsExamined: 0,
        recordsAdmitted: 0,
        recordsOmitted: 0,
        stale: false,
      },
      {
        integrationId: 'claude_code',
        displayName: 'Claude Code',
        state: 'ready',
        recordsExamined: 12,
        recordsAdmitted: 12,
        recordsOmitted: 0,
        stale: false,
      },
      {
        integrationId: 'codex',
        displayName: 'Codex',
        state: 'ready',
        recordsExamined: 6,
        recordsAdmitted: 6,
        recordsOmitted: 0,
        stale: false,
      },
    ],
    models: [
      {
        modelId: 'claude-3-7-sonnet',
        displayName: 'Claude 3.7 Sonnet',
        harnesses: ['Claude Code'],
        sessionsWithUsage: 4,
        summary: {
          inputTokens: 400,
          outputTokens: 200,
          cachedReadTokens: 50,
          cachedWriteTokens: 20,
          reasoningTokens: 0,
          totalTokens: 670,
          cost: { currency: 'USD', costUsd: 5.5, accuracy: 'harness_reported' },
        },
      },
    ],
  };
}

test('usageOverviewFromReport aggregates coding harness breakdown and shares correctly', () => {
  const report = createMockReport();
  const overview = usageOverviewFromReport(report, '7d', { kind: 'all-projects' });

  assert.equal(overview.harnesses.length, 2);

  const claude = overview.harnesses.find((h) => h.id === 'claude_code');
  assert.ok(claude);
  assert.equal(claude.name, 'Claude Code');
  assert.equal(claude.sessionsWithUsage, 4);
  assert.equal(claude.tokens.totalTokens, 670);
  assert.equal(claude.cost.amount, 5.5);
  assert.equal(claude.sharePercentage, 36);

  const codex = overview.harnesses.find((h) => h.id === 'codex');
  assert.ok(codex);
  assert.equal(codex.name, 'Codex');
  assert.equal(codex.sessionsWithUsage, 2);
  assert.equal(codex.tokens.totalTokens, 410);
  assert.equal(codex.cost.amount, 2.5);
  assert.equal(codex.sharePercentage, 22);
});

test('usageOverviewFromReport enriches daily points with per-harness breakdown', () => {
  const report = createMockReport();
  const overview = usageOverviewFromReport(report, '7d', { kind: 'all-projects' });

  assert.equal(overview.daily.length, 7);

  const activeDay = overview.daily.find((p) => p.day === '2026-03-08');
  assert.ok(activeDay);
  assert.equal(activeDay.tokens, 1080);
  assert.equal(activeDay.harnesses.length, 2);
  const first = activeDay.harnesses[0];
  const second = activeDay.harnesses[1];
  assert.ok(first);
  assert.ok(second);
  assert.equal(first.harnessId, 'claude_code');
  assert.equal(first.tokens, 670);
  assert.equal(second.harnessId, 'codex');
  assert.equal(second.tokens, 410);
});

test('harnessColorTokens returns valid semantic token classes', () => {
  const claudeColors = harnessColorTokens('claude_code');
  assert.equal(claudeColors.bg, 'bg-chart-claude');
  assert.equal(claudeColors.dot, 'bg-chart-claude');

  const codexColors = harnessColorTokens('codex');
  assert.equal(codexColors.bg, 'bg-chart-codex');

  const piColors = harnessColorTokens('pi');
  assert.equal(piColors.bg, 'bg-chart-pi');

  const fallbackColors = harnessColorTokens('unknown_tool');
  assert.equal(fallbackColors.bg, 'bg-chart-fallback');
});

test('usageOverviewFromReport aggregates model breakdown correctly', () => {
  const report = createMockReport();
  const overview = usageOverviewFromReport(report, '7d', { kind: 'all-projects' });

  assert.ok(overview.models);
  assert.equal(overview.models.length, 1);
  const sonnet = overview.models[0];
  assert.ok(sonnet);
  assert.equal(sonnet.id, 'claude-3-7-sonnet');
  assert.equal(sonnet.name, 'Claude 3.7 Sonnet');
  assert.equal(sonnet.sessionsWithUsage, 4);
  assert.equal(sonnet.tokens.totalTokens, 670);
  assert.equal(sonnet.cost.amount, 5.5);
  assert.equal(sonnet.sharePercentage, 36);
});

test('tokenMetricTiles returns stable 5-card Apple metrics contract with valid token formatting', () => {
  const tiles = tokenMetricTiles({
    totalTokens: 1850,
    inputTokens: 1000,
    outputTokens: 500,
    cacheReadTokens: 200,
    cacheWriteTokens: 50,
    reasoningTokens: 100,
  });

  assert.equal(tiles.length, 5);

  const [input, output, cacheRead, cacheWrite, reasoning] = tiles;
  assert.ok(input);
  assert.ok(output);
  assert.ok(cacheRead);
  assert.ok(cacheWrite);
  assert.ok(reasoning);

  assert.equal(input.label, 'Input');
  assert.equal(input.value, '1K');
  assert.equal(input.description, 'tokens');
  assert.equal(input.recorded, true);

  assert.equal(output.label, 'Output');
  assert.equal(output.value, '500');
  assert.equal(output.description, 'tokens');
  assert.equal(output.recorded, true);

  assert.equal(cacheRead.label, 'Cache read');
  assert.equal(cacheRead.value, '200');
  assert.equal(cacheRead.description, 'tokens');
  assert.equal(cacheRead.recorded, true);

  assert.equal(cacheWrite.label, 'Cache write');
  assert.equal(cacheWrite.value, '50');
  assert.equal(cacheWrite.description, 'tokens');
  assert.equal(cacheWrite.recorded, true);

  assert.equal(reasoning.label, 'Reasoning');
  assert.equal(reasoning.value, '100');
  assert.equal(reasoning.description, 'tokens');
  assert.equal(reasoning.recorded, true);
});

test('tokenMetricTiles gracefully handles unrecorded optional fields with plain dash', () => {
  const tiles = tokenMetricTiles({
    totalTokens: 1500,
    inputTokens: 1000,
    outputTokens: 500,
  });

  assert.equal(tiles.length, 5);

  const [, , cacheRead, cacheWrite, reasoning] = tiles;
  assert.ok(cacheRead);
  assert.ok(cacheWrite);
  assert.ok(reasoning);

  assert.equal(cacheRead.value, '-');
  assert.equal(cacheRead.description, 'unrecorded');
  assert.equal(cacheRead.recorded, false);

  assert.equal(cacheWrite.value, '-');
  assert.equal(cacheWrite.description, 'unrecorded');
  assert.equal(cacheWrite.recorded, false);

  assert.equal(reasoning.value, '-');
  assert.equal(reasoning.description, 'unrecorded');
  assert.equal(reasoning.recorded, false);

  // Assert no forbidden em dash characters exist in tile values or descriptions
  for (const tile of tiles) {
    assert.doesNotMatch(tile.value, /[\u2014\u2013]/);
    if (tile.description) {
      assert.doesNotMatch(tile.description, /[\u2014\u2013]/);
    }
  }
});

test('usageLookbackDays supports today with 1 day lookback', () => {
  assert.equal(usageLookbackDays('today'), 1);
});

test('usageOverviewFromReport supports today period with single-day point and today date label', () => {
  const report = createMockReport();
  report.lookbackDays = 1;
  const overview = usageOverviewFromReport(report, 'today', { kind: 'all-projects' });
  assert.equal(overview.daily.length, 1);
  assert.match(overview.dateRangeLabel, /^Today · /);
});
