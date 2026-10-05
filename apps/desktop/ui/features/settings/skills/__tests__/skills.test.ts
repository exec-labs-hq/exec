import { describe, expect, test } from 'vitest';
import { BUILTIN_SKILLS, skillSourcesLabel } from '../model/skills.js';

describe('BUILTIN_SKILLS', () => {
  test('surfaces the built-in planning skill', () => {
    expect(BUILTIN_SKILLS).toContainEqual(expect.objectContaining({ name: 'exec-planner-guide' }));
  });

  test('does not publish an MCP tool manual', () => {
    expect(BUILTIN_SKILLS).not.toContainEqual(expect.objectContaining({ name: 'exec-mcp-tools' }));
  });
});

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
