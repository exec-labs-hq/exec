import { expect, test } from 'vitest';

import { buildVoiceLoopDefinition } from '../voice-loop-schedule.js';

const base = {
  repositoryId: 'repo-1',
  harnessId: 'claude_code',
  modelId: 'claude-sonnet-4-5',
};

test('builds a recurring weekday Loop with explicit times, weekday codes, and spoken timezone alias', () => {
  const result = buildVoiceLoopDefinition({
    ...base,
    goal: 'Check flaky desktop tests and open fixes.',
    name: 'Flaky test sweep',
    times: ['9:00', '17:30'],
    weekdays: ['mon', 'tue', 'wed', 'thu', 'fri'],
    timezone: 'IST',
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.definition).toMatchObject({
    repositoryId: 'repo-1',
    name: 'Flaky test sweep',
    goal: 'Check flaky desktop tests and open fixes.',
    schedule: { times: ['09:00', '17:30'], weekdays: 0b001_1111, timezone: 'Asia/Kolkata' },
    settings: { harnessId: 'claude_code', modelId: 'claude-sonnet-4-5' },
  });
  expect(result.scheduleText).toContain('Asia/Kolkata');
});

test('auto-clamps default 2-hour time limit when spoken schedule times are 20 minutes apart', () => {
  const result = buildVoiceLoopDefinition({
    ...base,
    goal: 'Verify ingestion cursor lag.',
    times: ['09:00', '09:20'],
    timezone: 'UTC',
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.definition.timeLimitSeconds).toBe(600);
  expect(result.timeLimitMinutes).toBe(10);
});

test('reads a stated cadence and time from the goal only when the Loop is explicitly scheduled', () => {
  const result = buildVoiceLoopDefinition({
    ...base,
    goal: 'Every Monday at 9am collect every TODO in the codebase.',
    scheduled: true,
    timezone: 'UTC',
  });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.definition.schedule).toEqual({
    times: ['09:00'],
    weekdays: 0b000_0001,
    timezone: 'UTC',
  });
});

test('builds an unscheduled manual Loop when no schedule is requested, and rejects <15m slot spacing', () => {
  const manual = buildVoiceLoopDefinition({
    ...base,
    goal: 'Audit release bundle size.',
    scheduled: false,
  });
  expect(manual.ok).toBe(true);
  if (manual.ok) {
    expect(manual.definition.schedule).toBeNull();
    expect(manual.scheduleText).toBe('Manual');
  }

  const tooClose = buildVoiceLoopDefinition({
    ...base,
    goal: 'Poll CI.',
    times: ['09:00', '09:10'],
    timezone: 'UTC',
  });
  expect(tooClose.ok).toBe(false);
  if (!tooClose.ok) expect(tooClose.error).toMatch(/15 minutes/i);
});

const manualFor = (goal: string) => {
  const result = buildVoiceLoopDefinition({ ...base, goal });
  expect(result.ok).toBe(true);
  return result.ok ? result.definition.schedule : undefined;
};

test('incidental clock or part-of-day words in the goal never make a Loop recurring', () => {
  expect(manualFor("Summarize this morning's alerts")).toBeNull();
  expect(manualFor('Fix error at 10:30 in logs')).toBeNull();
});

test('a weekday without a spoken time asks what time instead of defaulting to 09:00', () => {
  const result = buildVoiceLoopDefinition({ ...base, goal: 'Triage the backlog.', weekdays: ['mon'] });
  expect(result).toEqual({ ok: false, error: 'What time of day should this Loop run?' });
  const stated = buildVoiceLoopDefinition({ ...base, goal: 'Triage the backlog.', scheduled: true, weekdays: ['mon'] });
  expect(stated.ok).toBe(false);
});

test('sorts and dedupes spoken times', () => {
  const result = buildVoiceLoopDefinition({ ...base, goal: 'Sync docs.', times: ['17:00', '09:00', '09:00'], timezone: 'UTC' });
  expect(result.ok && result.definition.schedule?.times).toEqual(['09:00', '17:00']);
});

test('canonicalizes IANA casing and rejects raw offsets', () => {
  const lower = buildVoiceLoopDefinition({ ...base, goal: 'Sync docs.', times: ['09:00'], timezone: 'asia/kolkata' });
  expect(lower.ok && lower.definition.schedule?.timezone).toBe('Asia/Kolkata');
  const york = buildVoiceLoopDefinition({ ...base, goal: 'Sync docs.', times: ['09:00'], timezone: 'america/new_york' });
  expect(york.ok && york.definition.schedule?.timezone).toBe('America/New_York');
  for (const timezone of ['+05:30', 'UTC+5', 'Not/AZone']) {
    const bad = buildVoiceLoopDefinition({ ...base, goal: 'Sync docs.', times: ['09:00'], timezone });
    expect(bad.ok, timezone).toBe(false);
  }
});

test('rejects non-positive or non-finite time limits and names an empty-title goal from its words', () => {
  for (const timeLimitMinutes of [0, -5, Number.NaN]) {
    const bad = buildVoiceLoopDefinition({ ...base, goal: 'Audit.', scheduled: false, timeLimitMinutes });
    expect(bad).toEqual({ ok: false, error: 'The time limit must be a positive number of minutes.' });
  }
  const named = buildVoiceLoopDefinition({ ...base, goal: 'Every morning', scheduled: false });
  expect(named.ok && named.definition.name).toBe('Every morning');
});
