/**
 * The places the pill offers for spoken work, and how a pick becomes a destination again.
 *
 * Why: the pill is a separate window that only draws what it is sent, so the Console decides what
 * is offered and turns the answer back into a destination. Offered: Tasks first, then the projects
 * voice can reach (the open one, or one with a worktree to receive work), most recent first, and
 * always the place work goes now, so the pill never shows a current place that is not in its list.
 * Pure data in and out so every rule is tested without a screen.
 */

import type { CompanionChoice } from '../../../platform/tauri/companion.js';
import { TASKS_DESTINATION, type ProjectOption, type VoiceDestination } from './destination.js';

/** The shell accepts at most this many places (`companion::choices::MAX_CHOICES`). */
export const MAX_PLACES = 32;
export const MAX_TEXT_CHARS = 80;
const TASKS_ID = 'tasks';
const PROJECT_PREFIX = 'project:';
const UNNAMED = 'Untitled project';

export interface Place extends CompanionChoice {
  destination: VoiceDestination;
}

export const placeId = (destination: VoiceDestination): string =>
  destination.kind === 'tasks' ? TASKS_ID : `${PROJECT_PREFIX}${destination.repositoryId}`;

/** Text the shell will accept: no control characters, trimmed, at most 80 characters. Null when nothing is left. */
export function plain(text: string): string | null {
  const clean = text.replace(/\p{Cc}/gu, '').trim();
  if (clean === '') return null;
  const points = [...clean];
  return points.length <= MAX_TEXT_CHARS ? clean : `${points.slice(0, MAX_TEXT_CHARS - 1).join('').trimEnd()}\u2026`;
}

export function placeChoices(
  projects: readonly ProjectOption[],
  open: { repositoryId: string } | null,
  destination: VoiceDestination,
): Place[] {
  const current = destination.kind === 'project' ? destination.repositoryId : null;
  const reachable = projects.filter((project) =>
    project.threadId !== null || project.repositoryId === open?.repositoryId || project.repositoryId === current);
  const seen = new Set<string>([TASKS_ID]);
  const places: Place[] = [{ id: TASKS_ID, name: 'Tasks', destination: TASKS_DESTINATION }];
  const room = MAX_PLACES - 1;
  const ordered = reachable.slice(0, room);
  const missing = reachable.find((project) => project.repositoryId === current);
  // The current place is never cut by the limit: it takes the last seat if it would have been left out.
  if (missing && !ordered.includes(missing)) ordered[room - 1] = missing;
  for (const project of ordered) {
    const next: VoiceDestination = { kind: 'project', repositoryId: project.repositoryId, repositoryName: project.repositoryName };
    const id = placeId(next);
    const name = plain(project.repositoryName) ?? UNNAMED;
    if ([...id].length > MAX_TEXT_CHARS || /\p{Cc}/u.test(id) || seen.has(id)) continue;
    seen.add(id);
    places.push({ id, name, destination: next });
  }
  return places;
}

/** The id to mark as current, or `undefined` when the current place cannot be offered. */
export const selectedPlaceId = (places: readonly Place[], destination: VoiceDestination): string | undefined => {
  const id = placeId(destination);
  return places.some((place) => place.id === id) ? id : undefined;
};
