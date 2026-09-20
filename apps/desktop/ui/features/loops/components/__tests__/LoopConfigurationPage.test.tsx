import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

import { templatesIn } from '../../model/loop-templates.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

test('template picker contains recurring definitions only', () => {
  const templates = templatesIn('all');

  expect(templates).not.toHaveLength(0);
  expect(templates.every((template) => template.schedule.weekdays > 0)).toBe(true);
});

test('final configuration owners are facade-free', () => {
  for (const path of [
    '../../model/loop-configuration.ts',
    '../LoopConfigurationDefinition.tsx',
    '../LoopConfigurationForm.tsx',
    '../LoopConfigurationPolicy.tsx',
    '../LoopScheduleCalendar.tsx',
    '../LoopSchedulePicker.tsx',
    '../LoopTimeControl.tsx',
    '../LoopConfigurationDrawer.tsx',
    '../../screens/LoopConfigurationPage.tsx',
  ]) {
    const source = read(path);
    expect(source).not.toContain('console/');
  }
});
