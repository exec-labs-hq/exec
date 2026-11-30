import { expect, test } from 'vitest';
import { INSTRUCTIONS_MAX_BYTES, STYLE_MAX_BYTES, instructionsCopy, instructionsErrorCopy, instructionsTooLong } from '../model/instructions-copy.js';

test('the length check counts bytes, not characters', () => {
  expect(instructionsTooLong('a'.repeat(INSTRUCTIONS_MAX_BYTES))).toBe(false);
  expect(instructionsTooLong('a'.repeat(INSTRUCTIONS_MAX_BYTES + 1))).toBe(true);
  expect(instructionsTooLong('\u00e9'.repeat(INSTRUCTIONS_MAX_BYTES / 2 + 1))).toBe(true);
});

test('known native codes read as plain words and unknown errors never leak their text', () => {
  expect(instructionsErrorCopy({ code: 'exec_scaffold_conflict', message: 'raw' }, 'save')).toContain('broken Exec marker');
  expect(instructionsErrorCopy({ code: 'instructions_not_editable' }, 'load')).toContain('link');
  expect(instructionsErrorCopy(new Error('/Users/me/secret/path failed'), 'save')).toBe('The instructions could not be saved. Try again.');
  expect(instructionsErrorCopy('boom', 'load')).toBe('The instructions could not be loaded. Close this window and try again.');
});

test('a style is held to the shorter limit native enforces, and reads as a style', () => {
  expect(instructionsCopy(null)).toMatchObject({ title: 'Instructions', limit: INSTRUCTIONS_MAX_BYTES });
  expect(instructionsCopy('canvas')).toMatchObject({ title: 'Style', limit: STYLE_MAX_BYTES });
  expect(instructionsCopy('editor').help).toContain('video');
  expect(instructionsTooLong('a'.repeat(STYLE_MAX_BYTES + 1), STYLE_MAX_BYTES)).toBe(true);
  expect(instructionsErrorCopy({ code: 'style_unavailable' }, 'save')).toContain('Save this first');
});

test('conflict, read_only and local_only errors map to distinct copy and project help mentions CLAUDE.md', () => {
  const saveFallback = 'The instructions could not be saved. Try again.';
  const loadFallback = 'The instructions could not be loaded. Close this window and try again.';
  const conflict = instructionsErrorCopy({ code: 'conflict' }, 'save');
  const readOnly = instructionsErrorCopy({ code: 'read_only' }, 'save');
  const localOnly = instructionsErrorCopy({ code: 'local_only' }, 'load');
  expect(conflict).not.toBe(saveFallback);
  expect(readOnly).not.toBe(saveFallback);
  expect(localOnly).not.toBe(loadFallback);
  expect(localOnly).not.toBe(saveFallback);
  expect(new Set([conflict, readOnly, localOnly]).size).toBe(3);
  expect(instructionsCopy(null).help).toContain('CLAUDE.md');
});
