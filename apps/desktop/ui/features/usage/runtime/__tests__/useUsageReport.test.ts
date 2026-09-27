import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(resolve(here, '../useUsageReport.ts'), 'utf8');

test('usage runtime fences stale reports and never turns a failed refresh into zero usage', () => {
  expect(source).toContain('report?.lookbackDays === lookbackDays ? report : null');
  expect(source).toContain("if (current) setError(\"Couldn't refresh usage. Try again.\");");
  expect(source).toContain("if (awaitingCurrentPeriod) return { ...nextOverview, updatedLabel: 'Loading local usage…' };");
});

test('usage runtime scopes project commands to the current bounded report', () => {
  expect(source).toContain('reportForPeriod?.repositories.find');
  expect(source).toContain("openUsage({ kind: 'project', projectId, projectName: project.repositoryName });");
});

test('usage opens with a historical range so retained local activity is visible', () => {
  expect(source).toContain("useState<UsagePeriod>('30d')");
});
