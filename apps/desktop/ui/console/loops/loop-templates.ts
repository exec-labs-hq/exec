/**
 * Loop templates: a starting point, not a capability.
 *
 * Every template here is a name, an objective, a cadence, and a time limit -
 * the four things the Loop form asks for. Choosing one fills the form in and
 * leaves the person in control of it. Nothing here connects to a service,
 * because Exec has no connectors, and a template that promised Slack or Sentry
 * would be a lie told by an empty form.
 *
 * The objectives are deliberately written as outcomes a coding agent could
 * pursue inside one bounded Run of a repository it already has on disk. A
 * template that needs the network, a paid API, or a human decision does not
 * belong in this list.
 */
import { ALL_WEEKDAYS, type LoopSchedule, type LoopType } from "../../shared/loop-types.js";

export const WEEKDAYS_MASK = 0b001_1111;

export interface LoopTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  /** One line, shown on the card. */
  blurb: string;
  objective: string;
  type: LoopType;
  /** Absent for a Goal template. Time is local to the reader. */
  schedule?: Omit<LoopSchedule, "timezone">;
  maxRunSeconds: number;
}

export type TemplateCategory =
  | "Maintenance"
  | "Quality"
  | "Security"
  | "Documentation"
  | "Release";

export const TEMPLATE_CATEGORIES: TemplateCategory[] = [
  "Maintenance",
  "Quality",
  "Security",
  "Documentation",
  "Release",
];

const HOUR = 3600;

export const LOOP_TEMPLATES: LoopTemplate[] = [
  {
    id: "dependency-drift",
    name: "Dependency drift",
    category: "Maintenance",
    blurb: "Daily check for dependencies that have moved on without you.",
    objective:
      "Compare every direct dependency in this Project against its latest published release. Report what is behind, how far behind it is, and call out anything whose notes mention a breaking change or a security fix.",
    type: "scheduled",
    schedule: { localTime: "07:00", weekdays: ALL_WEEKDAYS },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "flaky-test-sweep",
    name: "Flaky test sweep",
    category: "Quality",
    blurb: "Run the suite repeatedly and name the tests that disagree with themselves.",
    objective:
      "Run this Project's test suite three times from a clean state. Report every test that did not produce the same result each time, with its file, its name, and the failure output.",
    type: "scheduled",
    schedule: { localTime: "02:00", weekdays: WEEKDAYS_MASK },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "failing-test-triage",
    name: "Failing test triage",
    category: "Quality",
    blurb: "Group the current failures by cause instead of by file.",
    objective:
      "Run this Project's test suite once and group every failure by the cause it shares with the others. For each group, state the likely origin and the smallest change that would address it.",
    type: "goal",
    maxRunSeconds: 1 * HOUR,
  },
  {
    id: "type-and-lint-debt",
    name: "Type and lint debt",
    category: "Quality",
    blurb: "Weekly count of suppressions, escapes, and ignored rules.",
    objective:
      "Find every type escape and lint suppression in this Project - any-typed values, ignore comments, disabled rules, skipped tests. Report where they are, group them by the rule they avoid, and rank them by how much of the codebase depends on the file they sit in.",
    type: "scheduled",
    schedule: { localTime: "09:00", weekdays: 0b000_0001 },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "dead-code-audit",
    name: "Dead code audit",
    category: "Maintenance",
    blurb: "Find what nothing imports and nothing runs.",
    objective:
      "Identify exports, files, and assets in this Project that nothing references. Separate what is genuinely unused from what is reached dynamically, and say how you decided for each one.",
    type: "goal",
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "todo-sweep",
    name: "TODO and FIXME sweep",
    category: "Maintenance",
    blurb: "Collect the notes everybody left for later.",
    objective:
      "Collect every TODO, FIXME, HACK, and XXX comment in this Project. Report each with its file, its age from Git history, and whether the thing it describes still exists in the code.",
    type: "scheduled",
    schedule: { localTime: "09:00", weekdays: 0b000_0001 },
    maxRunSeconds: 1 * HOUR,
  },
  {
    id: "dependency-vulnerabilities",
    name: "Dependency vulnerability scan",
    category: "Security",
    blurb: "Daily scan for known advisories in what this Project installs.",
    objective:
      "Check this Project's dependency lockfiles against known advisories. Report every affected package, the severity, the fixed version, and whether the vulnerable code path is one this Project actually calls.",
    type: "scheduled",
    schedule: { localTime: "06:00", weekdays: ALL_WEEKDAYS },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "secret-sweep",
    name: "Committed secret sweep",
    category: "Security",
    blurb: "Look for credentials that reached the repository.",
    objective:
      "Search this Project's working tree and its Git history for credentials, tokens, private keys, and connection strings. Report each finding with its location and the commit that introduced it. Never copy a secret value into the report.",
    type: "scheduled",
    schedule: { localTime: "03:00", weekdays: 0b000_0001 },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "permission-surface",
    name: "Permission surface review",
    category: "Security",
    blurb: "Re-read what the app is allowed to do.",
    objective:
      "Review everything this Project declares it may do - filesystem scopes, network destinations, entitlements, IPC commands exposed to the renderer. Report anything broader than the code needs.",
    type: "goal",
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "doc-freshness",
    name: "Documentation freshness",
    category: "Documentation",
    blurb: "Find the docs the code has outgrown.",
    objective:
      "Compare this Project's README, setup instructions, and architecture notes against the code as it is now. Report every statement that is no longer true, with the file that disproves it.",
    type: "scheduled",
    schedule: { localTime: "10:00", weekdays: 0b001_0000 },
    maxRunSeconds: 1 * HOUR,
  },
  {
    id: "public-api-surface",
    name: "Public API surface",
    category: "Documentation",
    blurb: "Keep an inventory of what this Project promises other code.",
    objective:
      "Inventory everything this Project exposes to callers outside it - exported modules, HTTP routes, IPC commands, CLI flags. Report anything exported without documentation, and anything documented that no longer exists.",
    type: "goal",
    maxRunSeconds: 1 * HOUR,
  },
  {
    id: "release-notes-draft",
    name: "Release notes draft",
    category: "Release",
    blurb: "Weekly draft of what changed since the last tag.",
    objective:
      "Collect the commits merged since this Project's last release tag and draft release notes from them: what changed for a user, what changed for a developer, and anything that needs a migration step.",
    type: "scheduled",
    schedule: { localTime: "17:00", weekdays: 0b001_0000 },
    maxRunSeconds: 1 * HOUR,
  },
  {
    id: "build-health",
    name: "Build and startup health",
    category: "Release",
    blurb: "Prove a clean checkout still builds and starts.",
    objective:
      "Build this Project from a clean state and start it. Report how long each stage took, every warning the build produced, and anything that failed without failing the build.",
    type: "scheduled",
    schedule: { localTime: "05:00", weekdays: WEEKDAYS_MASK },
    maxRunSeconds: 2 * HOUR,
  },
  {
    id: "bundle-weight",
    name: "Bundle weight report",
    category: "Release",
    blurb: "Watch what the shipped artifact costs.",
    objective:
      "Measure this Project's production build output. Report total size, the ten largest contributors, and anything that grew since the previous report in .exec/loops.",
    type: "scheduled",
    schedule: { localTime: "08:00", weekdays: 0b000_1000 },
    maxRunSeconds: 1 * HOUR,
  },
];

export function templatesIn(category: TemplateCategory | "all"): LoopTemplate[] {
  return category === "all"
    ? LOOP_TEMPLATES
    : LOOP_TEMPLATES.filter((template) => template.category === category);
}

export function templateById(id: string): LoopTemplate | null {
  return LOOP_TEMPLATES.find((template) => template.id === id) ?? null;
}

export function countIn(category: TemplateCategory | "all"): number {
  return templatesIn(category).length;
}
