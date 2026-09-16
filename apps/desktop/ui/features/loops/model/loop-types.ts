/**
 * Renderer models for Loops.
 *
 * These mirror what the native layer returns and nothing more. There is no
 * client-side derivation of state here on purpose: admission, capacity, status,
 * and the next run time are decided by the computer that owns the Loop, and a second
 * opinion computed in React would eventually disagree with the first.
 */

import type {
  ReportRead,
  LoopWorkspaceEntry,
} from './contracts.js';
export {
  loopDisplayState,
  runNeedsAttention,
  type LoopDisplayState,
} from './loop-activity.js';

export type {
  LoopAdmissionDecision,
  LoopDefinitionInput,
  LoopDiagnostics,
  LoopRun,
  LoopSchedule,
  LoopState,
  LoopSubsystemHealth,
  LoopSyncState,
  LoopType,
  LoopView,
  LoopWorkspaceEntry,
  ReportRead,
  RunLocation,
  RunStatus,
  StartRunOutcome,
  TriggerKind,
} from './contracts.js';

/** Whether a report anybody else can read. */
export function reportIsShared(read: ReportRead): boolean {
  return read.state === 'available' && read.source === 'project';
}

export const ALL_WEEKDAYS = 0b111_1111;

/** The objective bound the native layer enforces, stated once for both sides. */
export const MAX_OBJECTIVE_BYTES = 16 * 1024;

/**
 * Fold pasted text into a Loop objective.
 *
 * A Loop has no conversation and no attachment store: its objective is the
 * whole of what every Run is asked to do. Text somebody pasted into the Home
 * composer before choosing Loop is part of what they meant, and carrying only
 * the typed line - which is what happened before - silently dropped the rest.
 *
 * Anything that would not fit within the bound is left out rather than cut in
 * half, and the caller says so: a truncated instruction is worse than an
 * absent one, because nothing on screen shows where it stopped.
 */
export function composeLoopObjective(
  typed: string,
  pasted: readonly { text: string }[],
): { objective: string; droppedPastedText: boolean } {
  const bodies = pasted.map((item) => item.text.trim()).filter((text) => text.length > 0);
  if (bodies.length === 0) return { objective: typed, droppedPastedText: false };
  const combined = [typed.trim(), ...bodies].filter(Boolean).join('\n\n');
  if (new TextEncoder().encode(combined).length <= MAX_OBJECTIVE_BYTES) {
    return { objective: combined, droppedPastedText: false };
  }
  return { objective: typed, droppedPastedText: true };
}

/** The Loop's name, which is what a person recognises in a tree of workspaces.
 *
 *  Deliberately not "<name> - Run abc123" any more. The directory belongs to
 *  the Loop and every Run of it works there, so naming one Run would name the
 *  wrong thing the moment the next Run starts. */
export function loopWorkspaceTitle(entry: LoopWorkspaceEntry): string {
  return entry.loopName;
}
