import type { IconType } from '@astryxdesign/core/Icon';
import type { StatusDotVariant } from '@astryxdesign/core/StatusDot';

import {
  EventTriggerGlyph,
  GoalTriggerGlyph,
  ScheduleTriggerGlyph,
} from '../../../components/icons/index.js';
import type { LoopDisplayState } from './loop-activity.js';
import type { LoopSchedule, LoopType, LoopView, RunStatus, TriggerKind } from './contracts.js';

export type TriggerChoice = LoopType | 'event';

export interface TriggerMeta {
  id: TriggerChoice;
  glyph: IconType;
  label: string;
  description: string;
  unavailable?: boolean;
}

export const TRIGGERS: TriggerMeta[] = [
  {
    id: 'goal',
    glyph: GoalTriggerGlyph,
    label: 'Goal',
    description: 'Runs once when you create it, and again whenever you choose Run now.',
  },
  {
    id: 'scheduled',
    glyph: ScheduleTriggerGlyph,
    label: 'Schedule',
    description: 'Runs on the days and time you choose, without being asked.',
  },
  {
    id: 'event',
    glyph: EventTriggerGlyph,
    label: 'Event',
    description: 'Runs when something happens in a connected service.',
    unavailable: true,
  },
];

export function triggerMeta(type: TriggerChoice): TriggerMeta {
  return TRIGGERS.find((entry) => entry.id === type) ?? TRIGGERS[0]!;
}

export function triggerSummary(loop: LoopView): string {
  return loop.type === 'scheduled' && loop.schedule ? scheduleSummary(loop.schedule) : 'On request';
}

export function runStatusMeta(status: RunStatus): { variant: StatusDotVariant; label: string } {
  switch (status) {
    case 'queued': return { variant: 'neutral', label: 'Queued' };
    case 'preparing': return { variant: 'accent', label: 'Preparing' };
    case 'ready': return { variant: 'success', label: 'Workspace ready' };
    case 'blocked': return { variant: 'warning', label: 'Blocked' };
    case 'failed': return { variant: 'error', label: 'Failed' };
    case 'time_limit_exceeded': return { variant: 'warning', label: 'Time limit exceeded' };
    case 'stopped': return { variant: 'neutral', label: 'Stopped' };
    default: return { variant: 'neutral', label: 'Queued' };
  }
}

export function loopStateMeta(state: LoopDisplayState): { variant: StatusDotVariant; label: string } {
  switch (state) {
    case 'needs-attention': return { variant: 'warning', label: 'Needs attention' };
    case 'paused': return { variant: 'neutral', label: 'Paused' };
    default: return { variant: 'success', label: 'Active' };
  }
}

export function triggerLabel(trigger: TriggerKind): string {
  switch (trigger) {
    case 'goal_initial': return 'Goal';
    case 'schedule': return 'Schedule';
    default: return 'Run now';
  }
}

export function scheduleSummary(schedule: LoopSchedule): string {
  if (schedule.weekdays === 0b111_1111) return `Daily at ${schedule.localTime}`;
  if (schedule.weekdays === 0b001_1111) return `Weekdays at ${schedule.localTime}`;
  const labels = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
  const names = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const chosen = [0, 1, 2, 3, 4, 5, 6].filter((index) => (schedule.weekdays & (1 << index)) !== 0);
  if (chosen.length === 1) return `${names[chosen[0] ?? 0]}s at ${schedule.localTime}`;
  return `${chosen.map((index) => labels[index]).join(' ')} at ${schedule.localTime}`;
}

const WEEKDAY_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export function weekdayLabel(index: number): string {
  return WEEKDAY_LABELS[index] ?? '';
}

export function weekdayName(index: number): string {
  return WEEKDAY_NAMES[index] ?? '';
}

export function hasWeekday(mask: number, index: number): boolean {
  return (mask & (1 << index)) !== 0;
}

export function toggleWeekday(mask: number, index: number): number {
  return mask ^ (1 << index);
}
