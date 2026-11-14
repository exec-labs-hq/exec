import { describe, expect, it } from 'vitest';
import { memoryActorName } from '../components/MemoryActor.js';

describe('memoryActorName', () => {
  it('shows a human-readable coding agent name', () => {
    expect(memoryActorName({ kind: 'agent', harness_id: 'claude_code' })).toBe('Claude Code');
    expect(memoryActorName({ kind: 'agent', harness_id: 'omp' })).toBe('OMP');
    expect(memoryActorName({ kind: 'agent', harness_id: 'terminal:curated:droid' })).toBe('Droid');
  });

  it('keeps the existing user and missing-agent copy', () => {
    expect(memoryActorName({ kind: 'user' })).toBe('You');
    expect(memoryActorName({ kind: 'agent' })).toBe('an agent');
  });
});
