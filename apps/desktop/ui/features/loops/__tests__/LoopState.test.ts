import { expect, test } from 'vitest';
import { loopState } from '../model/loop-state.js';
import type { LoopView } from '../model/contracts.js';

const base: LoopView = {
  id: 'loop',
  name: 'CI',
  projectId: 'repo',
  projectName: 'Exec',
  goal: 'Verify',
  state: 'enabled',
  schedule: null,
  timeLimitSeconds: 7200,
  nextDueAtMs: null,
  version: 1,
};

test('native system pause is Needs you and explicit user pause wins', () => {
  expect(loopState({ ...base, state: 'paused', pause: { source: 'system', reason: 'blocked', pursuitId: 'p' }, latestRunPhase: 'settled', latestRunNeedsHuman: true })).toMatchObject({ label: 'Needs you', tone: 'warning' });
  expect(loopState({ ...base, state: 'paused', pause: { source: 'user', reason: null, pursuitId: null }, latestRunNeedsHuman: true })).toMatchObject({ label: 'Paused', tone: 'neutral' });
});

test('the five visible states map to canonical SemanticToken tones', () => {
  expect(loopState(base)).toMatchObject({ label: 'Waiting', tone: 'neutral' });
  expect(loopState({ ...base, latestRunVerdict: 'achieved' })).toMatchObject({ label: 'Achieved', tone: 'success' });
  expect(loopState({ ...base, latestRunPhase: 'running', latestRunVerdict: 'achieved' })).toMatchObject({ label: 'Working', tone: 'active' });
  expect(loopState({ ...base, latestRunPhase: 'needs_human' })).toMatchObject({ label: 'Needs you', tone: 'warning' });
});
