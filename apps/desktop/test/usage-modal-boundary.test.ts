import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const host = read('../ui/features/usage/components/UsageModalHost.tsx');
const modal = read('../ui/features/usage/components/UsageModal.tsx');
const controls = read('../ui/features/usage/components/UsageModalControls.tsx');
const overview = read('../ui/features/usage/components/UsageModalOverview.tsx');
const breakdown = read('../ui/features/usage/components/UsageModalBreakdown.tsx');
const coverage = read('../ui/features/usage/components/UsageModalCoverage.tsx');

test('the Usage modal is final-owned', () => {
  for (const source of [modal, controls, overview, breakdown, coverage]) {
    assert.ok(source.split('\n').length < 200);
    assert.doesNotMatch(source, /console\//);
  }
  assert.match(host, /import \{ UsageModal \} from '\.\/UsageModal\.js'/);
});

test('the final Usage leaves retain controls, recovery states, and overview semantics', () => {
  assert.match(controls, /ariaLabel="Usage period"/);
  assert.match(overview, /No usage totals are shown until the local read succeeds\./);
  assert.match(overview, /Showing the last successful read\./);
  assert.match(overview, /UsageOverviewHeroSkeleton/);
  assert.match(breakdown, /ariaLabel="Daily usage metric"/);
  assert.match(breakdown, /ariaLabel="Breakdown view"/);
  assert.match(breakdown, /No AI model usage in this period\./);
  assert.match(coverage, /Agent coverage/);
  assert.match(coverage, /Show fewer agents/);
  assert.match(modal, /onToggleShowAll=\{\(\) => setShowAllCoverage\(\(current\) => !current\)\}/);
  assert.match(modal, /<SettingsButton label="View full usage" onClick=\{onViewFullUsage\} variant="secondary" \/>/);
});
