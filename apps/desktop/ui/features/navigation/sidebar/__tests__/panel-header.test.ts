import { expect, test } from 'vitest';

import { PANEL_HEADER } from '../model.js';

test('Projects and Tasks headings have no hover highlight and retain keyboard focus', () => {
  const classes = PANEL_HEADER.split(/\s+/u);

  expect(classes).not.toContain('interactive-surface');
  expect(classes).not.toContain('interactive-card');
  expect(classes.some((name) => name.startsWith('hover:'))).toBe(false);
  expect(classes).toContain('focus-visible:ring-2');
  expect(classes).toContain('focus-visible:ring-ring/70');
});
