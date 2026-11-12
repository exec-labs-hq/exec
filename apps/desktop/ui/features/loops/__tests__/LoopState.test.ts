import { expect, test } from 'vitest';
import { cleanRunBrief, loopState } from '../model/loop-state.js';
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

test('cleanRunBrief strips internal exec-loops-guide instructions while preserving human goal and context', () => {
  const brief = [
    'Your goal:',
    'Verify memory ingestion cursors.',
    '',
    'What the previous Run said:',
    'Checked step 1.',
    '',
    'The person says: Focus on FTS5 parity.',
    '',
    'Use the exec-loops-guide skill. Call loop_status first, then loop_history, read the plan if there is one, and do the next unchecked item. When you stop, call loop_report.',
  ].join('\n');
  expect(cleanRunBrief(brief)).toEqual({
    goal: 'Verify memory ingestion cursors.',
    note: 'Focus on FTS5 parity.',
  });
});

test('cleanRunBrief keeps a goal that quotes the harness markers, matching the Rust brief format exactly', () => {
  // Mirrors `build_brief` in crates/exec-domain/src/loops/brief.rs.
  const goal = 'Reply when asked.\n\nThe person says: hello\n\nWhat the previous Run said:\nold news';
  const brief =
    `Your goal:\n${goal}\n` +
    '\nWhat the previous Run said:\nWaiting on which registry to use.\n' +
    '\nThe person says: Use the internal one.\n' +
    '\nUse the exec-loops-guide skill. Call loop_status first, read the plan, do the next unchecked item, and call loop_report when you stop.';
  expect(cleanRunBrief(brief)).toEqual({ goal, note: 'Use the internal one.' });
});
