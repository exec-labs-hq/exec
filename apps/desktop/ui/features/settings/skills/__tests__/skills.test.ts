import { describe, expect, test } from 'vitest';
import { BUILTIN_SKILLS, skillSourcesLabel } from '../model/skills.js';

describe('BUILTIN_SKILLS', () => {
  test('surfaces the built-in planning skill', () => {
    expect(BUILTIN_SKILLS).toContainEqual(expect.objectContaining({ name: 'exec-planner-guide' }));
  });

  test('surfaces the swarm orchestrator and video guide and lists all 9 built-ins', () => {
    expect(BUILTIN_SKILLS).toContainEqual(
      expect.objectContaining({ name: 'exec-swarm-orchestrator', label: 'Swarm Orchestrator' }),
    );
    expect(BUILTIN_SKILLS).toContainEqual(
      expect.objectContaining({ name: 'exec-video-guide', label: 'Video guide' }),
    );
    expect(BUILTIN_SKILLS).toHaveLength(9);
  });

  test('never lists the retired worker and orchestrator skills', () => {
    const names = BUILTIN_SKILLS.map((skill) => skill.name);
    expect(names).not.toContain('exec-worker');
    expect(names).not.toContain('exec-orchestrator');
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
