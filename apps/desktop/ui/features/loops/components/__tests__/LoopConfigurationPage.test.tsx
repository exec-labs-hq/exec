import { expect, test } from 'vitest';

import { templatesIn } from '../../model/loop-templates.js';


test('template picker contains recurring definitions only', () => {
  const templates = templatesIn('all');

  expect(templates).not.toHaveLength(0);
  expect(templates.every((template) => template.schedule.weekdays > 0)).toBe(true);
});
