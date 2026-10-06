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
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { formatDuration } from '../ui/features/loops/model/loop-time-formatters.js';
import { scheduleSummary } from '../ui/features/loops/model/loop-presentation.js';
import {
  draftProblem,
  emptyDraft,
  shortestIntervalSeconds,
} from '../ui/features/loops/model/loop-configuration.js';
import { describeLoop, nameFromSentence } from '../ui/features/loops/model/describe-loop.js';
import {
  LOOP_TEMPLATES,
  TEMPLATE_CATEGORIES,
  countIn,
  templateById,
} from '../ui/features/loops/model/loop-templates.js';
import {
  applyFrequency,
  frequencyOf,
  monthMatrix,
  nextOccurrences,
  occursOn,
  parseLocalTime,
  weekdayIndex,
} from '../ui/features/loops/model/schedule-preview.js';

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
  const monday = new Date(2026, 8, 7, 8, 0, 0, 0);
  assert.equal(weekdayIndex(monday), 0);

  const mondaysOnly = { times: ['09:00'], weekdays: 0b000_0001, timezone: 'UTC' };
  assert.equal(occursOn(mondaysOnly, monday), true);
  assert.equal(occursOn(mondaysOnly, new Date(2026, 8, 8, 8, 0)), false);

  const [next] = nextOccurrences(mondaysOnly, 1, monday);
  assert.equal(next?.getHours(), 9);
  assert.equal(next?.getDate(), 7, 'later the same day, not next week');

  // Past the time, so the answer is the following Monday.
  const [after] = nextOccurrences(mondaysOnly, 1, new Date(2026, 8, 7, 10, 0));
  assert.equal(after?.getDate(), 14);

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
});

test('the renderer never handles a filesystem path or an execution decision', () => {
  // The native layer owns paths, admission, and capacity. If any of these appear
  // here, something has been moved into the renderer that cannot be trusted
  // there: React can be reloaded, replayed, and inspected, and it has no way to
  // know what is true on disk.
  const sources = [
    'ui/features/loops/screens/LoopsRoot.tsx',
    'ui/features/loops/screens/LoopsRootRoutes.tsx',
    'ui/features/loops/hooks/useLoopsRootController.ts',
    'ui/features/loops/screens/LoopsPage.tsx',
    'ui/features/loops/screens/LoopDetailPage.tsx',
    'ui/features/loops/model/loop-configuration.ts',
    'ui/features/loops/screens/LoopConfigurationPage.tsx',
    'ui/features/loops/components/LoopConfigurationForm.tsx',
    'ui/features/loops/model/loop-presentation.ts',
    'ui/features/loops/model/loop-time-formatters.ts',
  ].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

  for (const source of sources) {
    assert.equal(/worktreePath|absolutePath|reportPath|\/Users\//.test(source), false,
      'the renderer must not hold a filesystem path');
    assert.equal(/PROJECT_RUN_LIMIT|HOST_RUN_LIMIT|activationKey/.test(source), false,
      'admission and capacity are decided natively, never here');
  }
});

test('work context is called a Project, while Git objects keep their own name', () => {
  // The rename is presentation only. Internal type names, IPC fields, SQL, and
  // Git vocabulary stay `repository`, because that is what those things are.
  // What changed is what the person is told they are working in.
  const surfaces = [
    'ui/features/home/screens/HomePage.tsx',
    'ui/features/navigation/sidebar/SidebarHost.tsx',
    'ui/features/conversations/composer/components/HarnessComposer.tsx',
    'ui/features/settings/components/PrivacyDataSettingsPage.tsx',
    'ui/features/projects/components/RepositoryMenu.tsx',
  ];
  for (const path of surfaces) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    for (const quoted of source.matchAll(/(?:aria-label|title|placeholder|label)\s*=\s*"([^"]*)"/g)) {
      const text = quoted[1] ?? '';
      if (/\brepositor/i.test(text)) {
        // Only Git's own controls may still say repository: those describe the
        // Git operation, not the container a person works in.
        assert.match(
          text,
          /Repository URL|Git repository|Clone repository|Clone GitHub repository/,
          `user-facing copy in ${path} should say Project: "${text}"`,
        );
      }
    }
  }
});

test('the schedule editor cannot express a time or a zone the store would refuse', () => {
  // The old form took both as free text, so `9am` and `Asia/Kolkatta` were only
  // caught on save. Neither control may be a text input again.
  const source = readFileSync(
    new URL('../ui/features/loops/components/LoopSchedulePicker.tsx', import.meta.url),
    'utf8',
  );
  assert.equal(source.includes('TextInput'), false, 'the time must be chosen, not typed');
  assert.equal(source.includes('TextArea'), false);
  assert.match(source, /Selector/, 'the zone must come from a list');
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

test('the template picker excludes retired manual Goal options', () => {
  for (const templateId of [
    'failing-test-triage',
    'dead-code-audit',
    'permission-surface',
    'public-api-surface',
  ]) {
    assert.equal(templateById(templateId), null, `${templateId} must remain schedule-only`);
  }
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

  // The name comes out of the sentence, with the cadence words removed, and is
  // never longer than a row can show.
  assert.equal(nameFromSentence('every morning, check the dependencies'), 'Check the dependencies');
  assert.ok(nameFromSentence('a b c d e f g h i').split(' ').length <= 6);
  assert.equal(nameFromSentence(''), '');
});

test('Loop entry and template leaves are final-owned', () => {
  const owners = [
    'ui/features/loops/components/DescribeLoopDialog.tsx',
    'ui/features/loops/screens/LoopTemplatesPage.tsx',
    'ui/features/loops/screens/LoopsIndexRoute.tsx',
    'ui/features/loops/screens/LoopsTemplatesRoute.tsx',
  ].map((path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
  for (const source of owners) assert.doesNotMatch(source, /console\//);
});

test('there is one creating control on the index, and every way in is inside it', () => {
  const startCards = readFileSync(
    new URL('../ui/features/loops/components/LoopsStartCards.tsx', import.meta.url),
    'utf8',
  );
  const startHere = readFileSync(
    new URL('../ui/features/loops/components/LoopsStartHere.tsx', import.meta.url),
    'utf8',
  );
  // One group of entry controls, rendered from one component, so the empty
  // page and the populated page cannot drift into offering different ways in.
  assert.equal(
    (startCards.match(/function LoopsStartCards/g) ?? []).length,
    1,
    'exactly one create control group',
  );
  for (const way of ['onDescribeLoop', 'onCreateLoop', 'onOpenTemplates']) {
    assert.ok(startCards.includes(way), `${way} must be reachable from the index`);
  }
  // The empty page teaches instead of announcing an absence. The phrase may
  // survive in the comment that explains why it is not rendered, so this reads
  // what the component returns rather than the whole file.
  assert.equal(startHere.includes('No Loops yet'), false);
  assert.match(startHere, /<LoopsStartCards/);
});

test('the Loops home browses the shared template categories in place', () => {
  const source = readFileSync(
    new URL('../ui/features/loops/components/LoopsStartHere.tsx', import.meta.url),
    'utf8',
  );

  assert.match(source, /<TemplateCategoryChips/);
  assert.match(source, /templatesIn\(category\)/);
  assert.equal(
    /LOOP_TEMPLATES\.slice\(0, FEATURED\)/.test(source),
    false,
    'the home shelf must follow the selected category instead of an arbitrary prefix',
  );
});

test('new Loop configuration opens as a drawer over the Loops home', () => {
  const routes = readFileSync(
    new URL('../ui/features/loops/screens/LoopsRootRoutes.tsx', import.meta.url),
    'utf8',
  );
  const newRoute = routes.slice(
    routes.indexOf("if (route.kind === 'new')"),
    routes.indexOf('\n  return (\n    <LoopsDetailRoute'),
  );
  const configurationRoute = readFileSync(
    new URL('../ui/features/loops/screens/LoopsNewRoute.tsx', import.meta.url),
    'utf8',
  );
  const configuration = readFileSync(
    new URL('../ui/features/loops/components/LoopConfigurationDrawer.tsx', import.meta.url),
    'utf8',
  );

  assert.match(newRoute, /<LoopsNewRoute/);
  assert.match(configurationRoute, /<LoopConfigurationDrawer/);
  assert.match(configurationRoute, /<LoopsPage/);
  assert.match(configurationRoute, /inert/);
  assert.match(configuration, /role="dialog"/);
  assert.match(configuration, /aria-modal="true"/);
  assert.match(configuration, /duration-\(--duration-dock\)/);
  assert.match(configuration, /prefers-reduced-motion: reduce/);
  assert.match(configuration, /event\.key === "Escape"/);
  assert.match(configuration, /event\.key !== "Tab"/);
});

test('nothing in the Loops surface assumes the person is on a Mac', () => {
  // Exec runs wherever its window opens. Copy that names one operating system
  // is wrong on every other one, and there is no honest way to fix it later
  // without finding every string again.
  for (const path of [
    'ui/features/loops/screens/LoopsPage.tsx',
    'ui/features/loops/screens/LoopDetailPage.tsx',
    'ui/features/loops/model/loop-configuration.ts',
    'ui/features/loops/screens/LoopConfigurationPage.tsx',
    'ui/features/loops/components/LoopConfigurationForm.tsx',
    'ui/features/loops/components/LoopConfigurationDrawer.tsx',
    'ui/features/loops/components/LoopSchedulePicker.tsx',
    'ui/features/loops/components/LoopScheduleCalendar.tsx',
    'ui/features/loops/components/LoopTimeControl.tsx',
    'ui/features/loops/screens/LoopsRoot.tsx',
    'ui/features/loops/screens/LoopsRootRoutes.tsx',
    'ui/features/loops/screens/LoopsNewRoute.tsx',
    'ui/features/loops/screens/LoopsDetailRoute.tsx',
    'ui/features/loops/hooks/useLoopsRootController.ts',
    'ui/features/loops/model/loop-presentation.ts',
    'ui/features/loops/model/schedule-preview.ts',
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    assert.equal(/\bMac\b|\bmacOS\b|\bWindows\b/.test(source), false, `${path} names a platform`);
  }
});

test('the sidebar carries the Loops mark once, in the rail', () => {
  // It is the identity of a destination. Repeated on every Project row and
  // every Run workspace in the tree, it stopped meaning anything, and it put a
  // third action on an already dense row.
  const sidebar = readFileSync(new URL('../ui/features/navigation/sidebar/SidebarPrimaryActions.tsx', import.meta.url), 'utf8');
  assert.equal(
    (sidebar.match(/icon={LoopGlyph}/g) ?? []).length,
    1,
    'exactly one Loops glyph, on the rail destination',
  );
  assert.equal(sidebar.includes('projectLoopsRoute'), false);
});

test('the sidebar shows a Project as closed or open, not one folder for both', () => {
  // State conveyed by more than the chevron, which is the accessibility rule and
  // also just easier to scan.
  const group = readFileSync(new URL('../ui/features/navigation/sidebar/SidebarRepositoryGroup.tsx', import.meta.url), 'utf8');
  const panel = readFileSync(new URL('../ui/features/navigation/sidebar/SidebarRepositoryPanel.tsx', import.meta.url), 'utf8');
  assert.match(group, /collapsed \? FolderGlyph : FolderOpenGlyph/);
  assert.match(panel, /Projects<\/span>/);
});
