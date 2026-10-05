import { expect, test } from 'vitest';
import { showsStartupDialog } from '../terminal-delivery.js';

test('recognizes first-run folder trust dialogs', () => {
  expect(showsStartupDialog('Do you trust the files in this folder?\n1. Yes, proceed')).toBe(true);
  expect(showsStartupDialog('Trust this folder to continue')).toBe(true);
});

test('does not flag an ordinary agent prompt', () => {
  expect(showsStartupDialog('> Ask anything\n  ? for shortcuts')).toBe(false);
});
