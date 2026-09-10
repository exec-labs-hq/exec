/**
 * Shared presentation for Loops: the words and the marks.
 *
 * Every state a person can see is described in exactly one place. The reason is
 * not tidiness: a Run that reads "Workspace ready" on one screen and "Ready" on
 * another is two different things to the person reading them, and one of the two
 * is eventually wrong.
 *
 * Nothing here invents a status. Admission, capacity, and lifecycle are decided
 * by the computer that owns the Loop; this module only chooses how to say it.
 */
import { StatusDot, type StatusDotVariant } from "@astryxdesign/core/StatusDot";
import type { IconType } from "@astryxdesign/core/Icon";
import {
  EventTriggerGlyph,
  GoalTriggerGlyph,
  ScheduleTriggerGlyph,
} from "../../shared/icons.js";
import type {
  LoopDisplayState,
  LoopRun,
  LoopSchedule,
  LoopType,
  LoopView,
  RunStatus,
  TriggerKind,
} from "../../shared/loop-types.js";
import { ALL_WEEKDAYS } from "../../shared/loop-types.js";

/**
 * The three ways a Loop can start.
 *
 * This is the most important fact about a Loop and the one a person sorts by,
 * so it is named, marked, and described in exactly one place. `event` is in the
 * vocabulary even though it cannot be chosen yet: leaving it out would make a
 * Loop's trigger look like a binary choice when it is not, and there would be
 * no honest way to say the third one is coming.
 */
export type TriggerChoice = LoopType | "event";

export interface TriggerMeta {
  id: TriggerChoice;
  glyph: IconType;
  /** What the trigger is called, as a noun. */
  label: string;
  /** What it does, in one sentence. */
  description: string;
  /** True when this release cannot deliver it. */
  unavailable?: boolean;
}

export const TRIGGERS: TriggerMeta[] = [
  {
    id: "goal",
    glyph: GoalTriggerGlyph,
    label: "Goal",
    description:
      "Runs once when you create it, and again whenever you choose Run now.",
  },
  {
    id: "scheduled",
    glyph: ScheduleTriggerGlyph,
    label: "Schedule",
    description: "Runs on the days and time you choose, without being asked.",
  },
  {
    id: "event",
    glyph: EventTriggerGlyph,
    label: "Event",
    description: "Runs when something happens in a connected service.",
    unavailable: true,
  },
];

export function triggerMeta(type: TriggerChoice): TriggerMeta {
  return TRIGGERS.find((entry) => entry.id === type) ?? TRIGGERS[0]!;
}

/**
 * One Loop's cadence in words.
 *
 * Said beside the trigger name, never instead of it: "Daily at 01:00" does not
 * tell somebody the Loop is not waiting for their word, and "Schedule" does not
 * tell them when.
 */
export function triggerSummary(loop: LoopView): string {
  if (loop.type === "scheduled" && loop.schedule) {
    return scheduleSummary(loop.schedule);
  }
  return "On request";
}

/**
 * How a Run state is named and marked.
 *
 * `ready` is "Workspace ready" and never "Ready" or "Running": this release
 * prepares a workspace and stops, and the words have to say so every time they
 * appear.
 */
export function runStatusMeta(status: RunStatus): {
  variant: StatusDotVariant;
  label: string;
} {
  switch (status) {
    case "queued":
      return { variant: "neutral", label: "Queued" };
    case "preparing":
      return { variant: "accent", label: "Preparing" };
    case "ready":
      return { variant: "success", label: "Workspace ready" };
    case "blocked":
      return { variant: "warning", label: "Blocked" };
    case "failed":
      return { variant: "error", label: "Failed" };
    case "time_limit_exceeded":
      return { variant: "warning", label: "Time limit exceeded" };
    case "stopped":
      return { variant: "neutral", label: "Stopped" };
    default:
      return { variant: "neutral", label: "Queued" };
  }
}

export function loopStateMeta(state: LoopDisplayState): {
  variant: StatusDotVariant;
  label: string;
} {
  switch (state) {
    case "needs-attention":
      return { variant: "warning", label: "Needs attention" };
    case "paused":
      return { variant: "neutral", label: "Paused" };
    default:
      return { variant: "success", label: "Active" };
  }
}

export function StateMark({
  variant,
  label,
}: {
  variant: StatusDotVariant;
  label: string;
}): React.JSX.Element {
  // Icon and words together, never colour alone: the state has to survive being
  // read by somebody who cannot tell the dots apart.
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {/* The dot is decorative here because the same words follow it. Leaving it
          announceable would read every state twice. */}
      <span aria-hidden="true" className="inline-flex">
        <StatusDot variant={variant} label={label} />
      </span>
      <span className="truncate">{label}</span>
    </span>
  );
}

/**
 * Every reason a Run can be waiting or unhappy, in words a person can act on.
 *
 * The native layer sends finite codes precisely so this table exists. An unknown
 * code falls back to something honest rather than showing the code itself, which
 * would leak an internal name into the interface.
 */
const REASONS: Record<string, string> = {
  loop_paused: "This Loop is paused",
  project_unavailable: "This Project is not available on this computer",
  run_still_active: "Waiting for the current Run of this Loop",
  run_already_queued: "Waiting for the current Run of this Loop",
  project_at_capacity: "Waiting for Project capacity",
  host_at_capacity: "Waiting for capacity on this computer",
  project_queue_full: "Too many Runs are already waiting for this Project",
  host_queue_full: "Too many Runs are already waiting on this computer",
  workspace_busy: "Waiting for the workspace to be free",
  // The Loop's Runs share one workspace, so starting the next one would
  // overwrite whatever the last one left there. Nothing is touched until a
  // person says what should happen to it.
  workspace_has_unsaved_work: "The last Run left unsaved changes in this Loop's workspace",
  insufficient_disk_space: "There is not enough free disk space to prepare a workspace",
  workspace_status_failed: "The workspace could not be checked",
  workspace_reset_failed: "The workspace could not be prepared for this Run",
  nonexistent_local_time: "That local time did not exist on this date",
  // Deliberately not "Exec was not running". The evidence is a gap in Exec's
  // own record of doing background work, which is equally consistent with the
  // computer being asleep, Exec being closed, and the machine being suspended.
  // Naming one of them would be a guess a person could act on and be wrong
  // about.
  exec_unavailable: "Exec was unavailable at that time",
  exec_not_running: "Exec was unavailable at that time",
  already_admitted: "Already running",
  admitted: "Started",
  loop_deleted: "The Loop was deleted",
  stopped_by_person: "Canceled",
  time_limit_reached: "Reached its time limit",
  setup_attempts_exhausted: "The workspace could not be prepared",
  workspace_creation_failed: "The workspace could not be prepared",
  workspace_repair_required: "The workspace folder needs attention",
  filesystem_permission_required: "Exec needs permission to write here",
  storage_folder_unavailable: "Exec could not reach its storage folder",
  claim_lost: "Preparation restarted",
  report_write_failed: "The report could not be written",
};

export function reasonText(code: string | null | undefined): string | null {
  if (!code) return null;
  return REASONS[code] ?? "This Run needs a look";
}

/** What a Run row or section should offer to do about its state. */
export function runRecovery(run: LoopRun): {
  headline: string;
  detail: string;
} | null {
  switch (run.status) {
    case "blocked":
      return {
        headline: reasonText(run.reasonCode) ?? "This Run needs a look",
        detail: "Its workspace and report are kept. Retry once it is resolved.",
      };
    case "failed":
      return {
        headline: "Could not start",
        detail:
          reasonText(run.reasonCode) ??
          "This Run could not prepare its workspace.",
      };
    case "time_limit_exceeded":
      return {
        headline: "Time limit exceeded",
        detail: `This Run reached its ${formatDuration(
          run.maxRunSeconds,
        )} limit. Its workspace and report are still available.`,
      };
    default:
      return null;
  }
}

export function triggerLabel(trigger: TriggerKind): string {
  switch (trigger) {
    case "goal_initial":
      return "Goal";
    case "schedule":
      return "Schedule";
    default:
      return "Run now";
  }
}

const WEEKDAY_LABELS = ["M", "T", "W", "T", "F", "S", "S"];
const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

export function weekdayLabel(index: number): string {
  return WEEKDAY_LABELS[index] ?? "";
}

export function weekdayName(index: number): string {
  return WEEKDAY_NAMES[index] ?? "";
}

export function hasWeekday(mask: number, index: number): boolean {
  return (mask & (1 << index)) !== 0;
}

export function toggleWeekday(mask: number, index: number): number {
  return mask ^ (1 << index);
}

/**
 * "Daily" is the full mask and nothing else. Saying so here, rather than storing
 * a second field that claims it, is what keeps the label and the schedule from
 * ever disagreeing.
 */
export function scheduleSummary(schedule: LoopSchedule): string {
  if (schedule.weekdays === ALL_WEEKDAYS) {
    return `Daily at ${schedule.localTime}`;
  }
  // Monday to Friday, said the way a person says it rather than as five
  // initials they have to decode.
  if (schedule.weekdays === 0b001_1111) {
    return `Weekdays at ${schedule.localTime}`;
  }
  const chosen = [0, 1, 2, 3, 4, 5, 6].filter((index) =>
    hasWeekday(schedule.weekdays, index),
  );
  // One day a week is a name, not an initial: "W at 17:00" is a puzzle.
  if (chosen.length === 1) {
    return `${WEEKDAY_NAMES[chosen[0] ?? 0]}s at ${schedule.localTime}`;
  }
  const days = chosen.map((index) => WEEKDAY_LABELS[index]).join(" ");
  return `${days} at ${schedule.localTime}`;
}

export function formatDuration(seconds: number): string {
  if (seconds % 3600 === 0 && seconds >= 3600) {
    const hours = seconds / 3600;
    return hours === 1 ? "1 hour" : `${hours} hours`;
  }
  if (seconds % 60 === 0) {
    const minutes = seconds / 60;
    return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  }
  return `${seconds} seconds`;
}

/**
 * Absolute dates, with a relative day name only where it removes work for the
 * reader. "Tomorrow, 01:00" is what somebody wants to know about a schedule;
 * "in 14 hours" makes them do arithmetic to find out when to expect it.
 */
export function formatMoment(ms: number | null | undefined): string {
  if (!ms) return "—";
  const at = new Date(ms);
  const now = new Date();
  const time = at.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  const days = calendarDaysBetween(now, at);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Tomorrow, ${time}`;
  if (days === -1) return `Yesterday, ${time}`;
  const date = at.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${date}, ${time}`;
}

function calendarDaysBetween(from: Date, to: Date): number {
  const startOfDay = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  return Math.round((startOfDay(to) - startOfDay(from)) / 86_400_000);
}

/** How long a Run took, or has been going. */
export function formatElapsed(run: LoopRun): string {
  const start = run.startedAtMs ?? run.createdAtMs;
  const end = run.terminalAtMs ?? Date.now();
  const seconds = Math.max(0, Math.round((end - start) / 1000));
  if (run.status === "queued") return "—";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${Math.round((seconds / 3600) * 10) / 10} hr`;
}

/**
 * The one line the index shows in its rightmost column.
 *
 * A Loop that is waiting says what it is waiting for. Without that, a person
 * looking at an idle Loop with capacity held elsewhere has no way to tell the
 * difference between "nothing is due" and "something is stuck".
 */
/**
 * When this Loop last did anything, for the column that says so.
 *
 * Deliberately a time and not a state: the state of the latest Run is already
 * on the row, in the mark beside the name, and saying it twice in one row is
 * how a table starts to read as noise.
 */
export function latestRunLine(loop: LoopView): string {
  const run = loop.latestRun;
  if (!run) return "Never";
  return formatMoment(run.startedAtMs ?? run.createdAtMs);
}

export function nextOrLatest(loop: LoopView): string {
  const run = loop.latestRun;
  if (run && (run.status === "queued" || run.status === "preparing")) {
    const reason = reasonText(run.reasonCode);
    if (run.status === "queued" && reason) return reason;
    return runStatusMeta(run.status).label;
  }
  if (loop.state === "paused") return "Paused";
  if (loop.nextDueAtMs) return formatMoment(loop.nextDueAtMs);
  if (run) return formatMoment(run.updatedAtMs);
  return "Not scheduled";
}
