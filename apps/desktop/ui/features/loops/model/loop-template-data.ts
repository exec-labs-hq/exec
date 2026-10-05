/**
 * Loop templates: a starting point, not a capability.
 *
 * Each goal is deliberately written as an outcome a coding agent could
 * pursue inside one bounded Run of a repository it already has on disk.
 */
import { ALL_WEEKDAYS } from './contracts.js';
import { WEEKDAYS_MASK, type LoopTemplate } from './loop-template-types.js';

const HOUR = 3600;

export const LOOP_TEMPLATES: LoopTemplate[] = [
  {
    id: 'dependency-drift',
    name: 'Dependency drift',
    category: 'Maintenance',
    blurb: 'Daily check for dependencies that have moved on without you.',
    goal:
      'Every direct dependency in this Project is on its latest release, or has a recorded reason it is not, and every breaking change or security fix in the release notes is called out.',
    schedule: { localTime: '07:00', weekdays: ALL_WEEKDAYS },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'flaky-test-sweep',
    name: 'Flaky test sweep',
    category: 'Quality',
    blurb: 'Run the suite repeatedly and name the tests that disagree with themselves.',
    goal:
      "Every test that gave different results across three clean runs of this Project's suite is named with its file, its failure output, and a likely cause.",
    schedule: { localTime: '02:00', weekdays: WEEKDAYS_MASK },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'type-and-lint-debt',
    name: 'Type and lint debt',
    category: 'Quality',
    blurb: 'Weekly count of suppressions, escapes, and ignored rules.',
    goal:
      'Every type escape and lint suppression in this Project is listed with its location and the rule it avoids, grouped by rule and ranked by how much code depends on its file.',
    schedule: { localTime: '09:00', weekdays: 0b000_0001 },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'todo-sweep',
    name: 'TODO and FIXME sweep',
    category: 'Maintenance',
    blurb: 'Collect the notes everybody left for later.',
    goal:
      'Every TODO, FIXME, HACK, and XXX in this Project is listed with its file, its age from Git history, and whether the thing it describes still exists.',
    schedule: { localTime: '09:00', weekdays: 0b000_0001 },
    timeLimitSeconds: 1 * HOUR,
  },
  {
    id: 'dependency-vulnerabilities',
    name: 'Dependency vulnerability scan',
    category: 'Security',
    blurb: 'Daily scan for known advisories in what this Project installs.',
    goal:
      "Every known advisory that affects this Project's lockfiles is listed with its severity, fixed version, and whether this Project calls the vulnerable code path.",
    schedule: { localTime: '06:00', weekdays: ALL_WEEKDAYS },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'secret-sweep',
    name: 'Committed secret sweep',
    category: 'Security',
    blurb: 'Look for credentials that reached the repository.',
    goal:
      "Every credential, token, private key, and connection string in this Project's working tree and Git history is located with the commit that introduced it, and no secret value appears in the report.",
    schedule: { localTime: '03:00', weekdays: 0b000_0001 },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'doc-freshness',
    name: 'Documentation freshness',
    category: 'Documentation',
    blurb: 'Find the docs the code has outgrown.',
    goal:
      "Every statement in this Project's README, setup instructions, and architecture notes that the code no longer supports is listed with the file that disproves it.",
    schedule: { localTime: '10:00', weekdays: 0b001_0000 },
    timeLimitSeconds: 1 * HOUR,
  },
  {
    id: 'release-notes-draft',
    name: 'Release notes draft',
    category: 'Release',
    blurb: 'Weekly draft of what changed since the last tag.',
    goal:
      "A release notes draft exists for the commits since this Project's last tag: what changed for a user, what changed for a developer, and any migration step.",
    schedule: { localTime: '17:00', weekdays: 0b001_0000 },
    timeLimitSeconds: 1 * HOUR,
  },
  {
    id: 'build-health',
    name: 'Build and startup health',
    category: 'Release',
    blurb: 'Prove a clean checkout still builds and starts.',
    goal:
      'A clean build and start of this Project is proven, with the time of each stage, every build warning, and anything that failed without failing the build.',
    schedule: { localTime: '05:00', weekdays: WEEKDAYS_MASK },
    timeLimitSeconds: 2 * HOUR,
  },
  {
    id: 'bundle-weight',
    name: 'Bundle weight report',
    category: 'Release',
    blurb: 'Watch what the shipped artifact costs.',
    goal:
      "This Project's production build size is measured, with the ten largest contributors and the change since the previous report in `.exec/loops`.",
    schedule: { localTime: '08:00', weekdays: 0b000_1000 },
    timeLimitSeconds: 1 * HOUR,
  },
];
