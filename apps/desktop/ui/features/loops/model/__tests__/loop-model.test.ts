/**
 * Loops: the words, the derived state, and the boundaries the renderer must not
 * cross.
 *
 * Feature: `planning/features/2026-09-09-project-loops-foundation.md`.
 * Decision: `planning/decisions/2026-09-09-loop-authority-and-local-admission.md`.
 *
 * The behavioural assertions run real module code. The structural ones read
 * source, because part of what this feature guarantees is an absence - the
 * renderer never holds a path, never invents a status, and never claims work
 * happened - and the only way to prove an absence is to look.
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { formatDuration } from '../loop-time-formatters.js';
import { scheduleSummary } from '../loop-presentation.js';
import {
  draftProblem,
  emptyDraft,
  shortestIntervalSeconds,
} from '../loop-configuration.js';
import { describeLoop, nameFromSentence } from '../describe-loop.js';
import {
  LOOP_TEMPLATES,
  TEMPLATE_CATEGORIES,
  countIn,
  templateById,
} from '../loop-templates.js';
import {
  applyFrequency,
  frequencyOf,
  monthMatrix,
  nextOccurrences,
  occursOn,
  parseLocalTime,
  weekdayIndex,
} from '../schedule-preview.js';

test('daily is the full weekday mask and nothing else claims to be', () => {
  assert.equal(
    scheduleSummary({ times: ['01:00'], weekdays: 0b111_1111, timezone: 'UTC' }),
    'Daily at 01:00',
  );
  assert.equal(
    scheduleSummary({ times: ['09:30'], weekdays: 0b000_1001, timezone: 'UTC' }),
    'M T at 09:30',
  );
  // Two patterns a person names rather than spells out. "W at 17:00" is a
  // puzzle, and "M T W T F" is five initials for a word everybody has.
  assert.equal(
    scheduleSummary({ times: ['09:30'], weekdays: 0b000_1111 + 0b001_0000, timezone: 'UTC' }),
    'Weekdays at 09:30',
  );
  assert.equal(
    scheduleSummary({ times: ['17:00'], weekdays: 0b000_0100, timezone: 'UTC' }),
    'Wednesdays at 17:00',
  );
});

test('the schedule preview describes the pattern the mask actually holds', () => {
  assert.equal(frequencyOf(0b111_1111), 'daily');
  assert.equal(frequencyOf(0b001_1111), 'weekdays');
  assert.equal(frequencyOf(0b000_0101), 'custom');
  assert.equal(applyFrequency('daily', 0b000_0101), 0b111_1111);
  assert.equal(applyFrequency('weekdays', 0b000_0101), 0b001_1111);
  // Custom is a statement about the pattern, not a command to clear it.
  assert.equal(applyFrequency('custom', 0b000_0101), 0b000_0101);
});

test('the next occurrence is computed the way the store counts weekdays', () => {
  // Monday is bit 0 everywhere: the mask, the store, and the API. A preview
  // that used Sunday-first would silently show the wrong day of the week.
  const monday = new Date('2026-09-07T08:00:00.000Z');
  assert.equal(weekdayIndex(new Date(2026, 8, 7, 8, 0, 0, 0)), 0);

  const mondaysOnly = { times: ['09:00'], weekdays: 0b000_0001, timezone: 'UTC' };
  assert.equal(occursOn(mondaysOnly, monday), true);
  assert.equal(occursOn(mondaysOnly, new Date('2026-09-08T08:00:00.000Z')), false);

  const [next] = nextOccurrences(mondaysOnly, 1, monday);
  assert.equal(next?.toISOString(), '2026-09-07T09:00:00.000Z', 'later the same day, not next week');

  // Past the time, so the answer is the following Monday.
  const [after] = nextOccurrences(mondaysOnly, 1, new Date('2026-09-07T10:00:00.000Z'));
  assert.equal(after?.toISOString(), '2026-09-14T09:00:00.000Z');
  // Nothing to preview is an empty answer, never a loop that never ends.
  assert.deepEqual(nextOccurrences({ ...mondaysOnly, weekdays: 0 }, 1, monday), []);
  assert.deepEqual(nextOccurrences({ ...mondaysOnly, times: ['9am'] }, 1, monday), []);
});

test('a schedule time can only ever be HH:MM', () => {
  assert.deepEqual(parseLocalTime('09:05'), { hours: 9, minutes: 5 });
  for (const rejected of ['9:00', '0900', '24:00', '09:60', 'nine', '']) {
    assert.equal(parseLocalTime(rejected), null, `${rejected} must not parse`);
  }
});

test('the month preview is a fixed six-week grid that starts on Monday', () => {
  // Fixed height, so changing month never resizes the panel under it.
  const days = monthMatrix(new Date(2026, 8, 1));
  assert.equal(days.length, 42);
  assert.equal(weekdayIndex(days[0]!), 0);
  assert.equal(days.some((day) => day.getDate() === 1 && day.getMonth() === 8), true);
});

test('the renderer refuses a time limit that outlasts its own schedule', () => {
  // A Run holds its Loop's only place until it ends, so a limit at least as long
  // as the gap between occurrences means the next one can never start. The
  // native layer and the API both refuse this; the form has to say so first.
  const DAY = 24 * 60 * 60;
  assert.equal(shortestIntervalSeconds(0b111_1111, ['09:00']), DAY);
  assert.equal(shortestIntervalSeconds(0b000_0001, ['09:00']), 7 * DAY);
  assert.equal(shortestIntervalSeconds(0b100_0001, ['09:00']), DAY, 'Monday and Sunday are adjacent');

  const draft = {
    ...emptyDraft('repository-1', 'Watch drift.'),
    name: 'Nightly',
    schedule: { times: ['01:00'], weekdays: 0b111_1111, timezone: 'UTC' },
    timeLimitSeconds: DAY,
  };
  assert.match(draftProblem(draft) ?? '', /Shorten the time limit/);
  assert.equal(draftProblem({ ...draft, timeLimitSeconds: 7200 }), null);
});

test('the form refuses to submit an incomplete Loop', () => {
  const base = emptyDraft('repository-1');
  assert.match(draftProblem(base) ?? '', /name/);
  assert.match(draftProblem({ ...base, name: 'X' }) ?? '', /Describe/);
  assert.equal(draftProblem({ ...base, name: 'X', goal: 'Do the thing.' }), null);
});

test('durations read the way a person would say them', () => {
  assert.equal(formatDuration(7200), '2 hours');
  assert.equal(formatDuration(3600), '1 hour');
  assert.equal(formatDuration(900), '15 minutes');
  assert.equal(formatDuration(60), '1 minute');
  assert.equal(formatDuration(7176), '1 hour 59 minutes');
  assert.equal(formatDuration(125), '2 minutes');
});

test('a template is a recurring schedule definition, and never a promise of a connector', () => {
  assert.ok(LOOP_TEMPLATES.length >= 10);
  const ids = new Set(LOOP_TEMPLATES.map((template) => template.id));
  assert.equal(ids.size, LOOP_TEMPLATES.length, 'template ids are unique');

  for (const template of LOOP_TEMPLATES) {
    assert.ok(template.name.trim().length > 0);
    assert.ok(template.goal.trim().length > 40, `${template.id} needs a real goal`);
    assert.doesNotMatch(
      template.goal,
      /^(Compare|Collect|Find|Run|Report|Search|Measure|Build|Check)\b/,
      `${template.id} states an outcome, not a first step`,
    );
    assert.ok(template.timeLimitSeconds > 0);
    assert.ok(TEMPLATE_CATEGORIES.includes(template.category));
    assert.match(template.schedule.times[0] ?? '', /^([01][0-9]|2[0-3]):[0-5][0-9]$/);
    assert.ok(template.schedule.weekdays > 0);
    // Exec has no connectors. A template naming one would be an empty promise.
    for (const vendor of ['Slack', 'Sentry', 'Datadog', 'Jira', 'PagerDuty', 'Pylon']) {
      assert.equal(
        `${template.name} ${template.blurb} ${template.goal}`.includes(vendor),
        false,
        `${template.id} must not promise ${vendor}`,
      );
    }
  }

  // Every category the shelf offers has something in it.
  for (const category of TEMPLATE_CATEGORIES) {
    assert.ok(countIn(category) > 0, `${category} has no templates`);
  }
  assert.ok(templateById('dependency-drift')?.schedule);
  assert.equal(templateById('not-a-template'), null);
});

test('a described Loop keeps the words a person wrote', () => {
  const sentence =
    'Every Monday at 9am, collect every TODO in the codebase and say how old each one is';
  const read = describeLoop(sentence);
  assert.equal(read.goal, sentence, 'the goal is never rewritten');
  assert.equal(read.schedule?.weekdays, 0b000_0001);
  assert.deepEqual(read.schedule?.times, ['09:00']);
  assert.ok(read.found.length >= 2, 'what was understood is reported back');

  // No cadence stays absent from the parsed sentence. The definition form
  // supplies its visible default, rather than the parser inventing one.
  const unscheduled = describeLoop('Find the tests that fail only sometimes');
  assert.equal(unscheduled.schedule, null);
  assert.deepEqual(unscheduled.found, []);
});

test('a sentence is read for cadence the way a person says it', () => {
  assert.deepEqual(describeLoop('every morning check dependencies').schedule?.times, ['09:00']);
  assert.deepEqual(describeLoop('nightly, rebuild the docs').schedule?.times, ['01:00']);
  assert.deepEqual(describeLoop('weekdays at 17:30, sweep the logs').schedule?.times, ['17:30']);
  assert.equal(describeLoop('weekdays at 17:30, sweep the logs').schedule?.weekdays, 0b001_1111);
  assert.deepEqual(describeLoop('daily at 5pm, do the thing').schedule?.times, ['17:00']);
  assert.deepEqual(describeLoop('every day at 12am, do the thing').schedule?.times, ['00:00']);
  // Weekly with no day named lands on Monday, which the form then shows.
  assert.equal(describeLoop('weekly, prune the branches').schedule?.weekdays, 0b000_0001);

  // A sentence naming a time without a weekday word still applies that time daily.
  assert.deepEqual(describeLoop('Check CI at 5pm').schedule, { weekdays: 0b111_1111, times: ['17:00'] });
  assert.deepEqual(describeLoop('Every afternoon check flaky tests').schedule, { weekdays: 0b111_1111, times: ['14:00'] });
  assert.equal(describeLoop('Run benchmarks every weekday and Saturday at 9:30am').schedule?.weekdays, 0b011_1111);
  // The name comes out of the sentence, with the cadence words removed, and is
  // never longer than a row can show.
  assert.equal(nameFromSentence('every morning, check the dependencies'), 'Check the dependencies');
  assert.ok(nameFromSentence('a b c d e f g h i').split(' ').length <= 6);
  assert.equal(nameFromSentence(''), '');
});
