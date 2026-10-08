import { expect, test } from 'vitest';

import { usageNotices } from '../notices.js';
import { summarizeUsage } from '../summarize.js';
import { bucket, report } from './fixtures.js';

test('a clean read has nothing to say', () => {
  expect(usageNotices(summarizeUsage(report()))).toEqual([]);
});

test('each caveat is one plain sentence', () => {
  const summary = summarizeUsage(report({
    harnesses: [
      { harnessId: 'a', displayName: 'Claude Code', status: 'failed' },
      { harnessId: 'b', displayName: 'Pi', status: 'partial' },
      { harnessId: 'c', displayName: 'Codex', status: 'partial' },
    ],
    buckets: [bucket({ day: '2026-10-08', harnessId: 'b', model: 'm', unpricedTokens: 2_500_000 })],
  }));
  expect(usageNotices(summary)).toEqual([
    "Usage from Claude Code couldn't be read.",
    'Usage from Pi and Codex was only partly read, so it may be low.',
    "2.5M tokens are from models without a known price and aren't in the cost.",
  ]);
});
