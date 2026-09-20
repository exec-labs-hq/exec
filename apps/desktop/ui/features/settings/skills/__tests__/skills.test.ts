import { describe, expect, test } from 'vitest';
import { skillSourcesLabel } from '../model/skills.js';

describe('skillSourcesLabel', () => {
  test('formats single sources', () => {
    expect(skillSourcesLabel(['agents'])).toBe('Agents');
    expect(skillSourcesLabel(['claude'])).toBe('Claude');
  });

  test('formats combined sources for multi-root skills', () => {
    expect(skillSourcesLabel(['agents', 'claude'])).toBe('Agents & Claude');
    expect(skillSourcesLabel(['claude', 'agents'])).toBe('Agents & Claude');
  });

  test('falls back gracefully when no sources are attached', () => {
    expect(skillSourcesLabel([])).toBe('Available');
  });
});
