import { describe, expect, it } from 'vitest';

import {
  canSaveAgent,
  canWriteLessons,
  createFallbackCandidate,
  DEFAULT_WRITER_HARNESS,
  hasDuplicateFallback,
  lessonWriterPatch,
  removeCandidateSafely,
  reorderCandidates,
} from '../model.js';
import type { MemoryWriterRouteCandidate } from '../../../memory/public.js';

describe('Memory settings model', () => {
  it('defaults to pi as default writer harness', () => {
    expect(DEFAULT_WRITER_HARNESS).toBe('pi');
  });

  it('detects duplicate fallback candidates correctly', () => {
    const dup: MemoryWriterRouteCandidate[] = [
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
    ];
    expect(hasDuplicateFallback(dup)).toBe(true);

    const nonDupHarness: MemoryWriterRouteCandidate[] = [
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
      { interface_mode: 'managed', harness_id: 'claude_code', model_id: null, model_effort: null },
    ];
    expect(hasDuplicateFallback(nonDupHarness)).toBe(false);

    const nonDupModel: MemoryWriterRouteCandidate[] = [
      { interface_mode: 'managed', harness_id: 'opencode', model_id: 'gpt-4o', model_effort: null },
      { interface_mode: 'managed', harness_id: 'opencode', model_id: 'claude-3-7-sonnet', model_effort: null },
    ];
    expect(hasDuplicateFallback(nonDupModel)).toBe(false);
  });

  it('creates fallback candidate with alternate agent', () => {
    const primary: MemoryWriterRouteCandidate = {
      interface_mode: 'managed',
      harness_id: 'opencode',
      model_id: null,
      model_effort: null,
    };
    const agents = [
      { harnessId: 'opencode', displayName: 'OpenCode', interfaceMode: 'managed' as const },
      { harnessId: 'claude_code', displayName: 'Claude Code', interfaceMode: 'managed' as const },
    ];
    const fallback = createFallbackCandidate(primary, agents);
    expect(fallback.harness_id).toBe('claude_code');
  });

  it('reorders and removes candidates safely', () => {
    const c1: MemoryWriterRouteCandidate = { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null };
    const c2: MemoryWriterRouteCandidate = { interface_mode: 'managed', harness_id: 'claude_code', model_id: null, model_effort: null };
    const reordered = reorderCandidates([c1, c2], 0, 1);
    expect(reordered[0]?.harness_id).toBe('claude_code');
    expect(reordered[1]?.harness_id).toBe('opencode');

    // Never remove when length is 1
    const kept = removeCandidateSafely([c1], 0);
    expect(kept.length).toBe(1);

    const removed = removeCandidateSafely([c1, c2], 1);
    expect(removed.length).toBe(1);
    expect(removed[0]?.harness_id).toBe('opencode');
  });

  it('creates fallback candidate with alternate terminal agent', () => {
    const primary: MemoryWriterRouteCandidate = {
      interface_mode: 'managed',
      harness_id: 'opencode',
      model_id: null,
      model_effort: null,
    };
    const agents = [
      { harnessId: 'opencode', displayName: 'OpenCode', interfaceMode: 'managed' as const },
      { harnessId: 'copilot', displayName: 'Copilot', interfaceMode: 'terminal' as const },
    ];
    const fallback = createFallbackCandidate(primary, agents);
    expect(fallback.harness_id).toBe('copilot');
    expect(fallback.interface_mode).toBe('terminal');
  });

  it('generates settings patch preserving terminal interface_mode', () => {
    const patch = lessonWriterPatch([
      { interface_mode: 'managed', harness_id: 'opencode', model_id: 'gpt-4o', model_effort: null },
      { interface_mode: 'terminal', harness_id: 'copilot', model_id: null, model_effort: null },
    ]);
    expect(patch).toEqual({
      writer_route: {
        candidates: [
          { interface_mode: 'managed', harness_id: 'opencode', model_id: 'gpt-4o', model_effort: null },
          { interface_mode: 'terminal', harness_id: 'copilot', model_id: null, model_effort: null },
        ],
      },
    });
  });

  it('generates settings patch for writer route candidates', () => {
    const patch = lessonWriterPatch([
      { interface_mode: 'managed', harness_id: 'opencode', model_id: 'gpt-4o', model_effort: null },
    ]);
    expect(patch).toEqual({
      writer_route: {
        candidates: [
          { interface_mode: 'managed', harness_id: 'opencode', model_id: 'gpt-4o', model_effort: null },
        ],
      },
    });
  });

  it('never picks an agent that cannot write lessons as the fallback', () => {
    const primary: MemoryWriterRouteCandidate = {
      interface_mode: 'managed',
      harness_id: 'pi',
      model_id: null,
      model_effort: null,
    };
    const agents = [
      { harnessId: 'pi', displayName: 'Pi', interfaceMode: 'managed' as const },
      { harnessId: 'terminal:curated:prime_agent', displayName: 'Prime Agent', interfaceMode: 'terminal' as const, canWriteLessons: false },
      { harnessId: 'terminal:curated:antigravity', displayName: 'Antigravity', interfaceMode: 'terminal' as const, canWriteLessons: true },
    ];
    expect(createFallbackCandidate(primary, agents).harness_id).toBe('terminal:curated:antigravity');
    expect(canWriteLessons(agents[1]!)).toBe(false);
    expect(canWriteLessons(agents[0]!)).toBe(true);
  });

  it('blocks saving a terminal agent the loaded catalog no longer lists', () => {
    const terminal: MemoryWriterRouteCandidate = {
      interface_mode: 'terminal',
      harness_id: 'terminal:curated:gone',
      model_id: null,
      model_effort: null,
    };
    const managed: MemoryWriterRouteCandidate = { ...terminal, interface_mode: 'managed', harness_id: 'pi' };
    const listed = [{ harnessId: 'terminal:curated:gone', displayName: 'Gone', interfaceMode: 'terminal' as const, canWriteLessons: false }];
    expect(canSaveAgent(terminal, [], true)).toBe(false);
    expect(canSaveAgent(terminal, [], false)).toBe(true);
    expect(canSaveAgent(terminal, listed, true)).toBe(false);
    expect(canSaveAgent(managed, [], true)).toBe(true);
  });
});
