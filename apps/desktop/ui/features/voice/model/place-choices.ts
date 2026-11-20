/** Bounded presentation choices. Identity and admission remain native-authorized. */
import type { PersonalAppearanceId } from '../../../entities/harness/model/personal-appearance.js';
import type { CompanionDestination } from '../../../platform/tauri/companion.js';
import { TASKS_DESTINATION, type ProjectOption, type VoiceDestination } from './destination.js';

export const MAX_PLACES = 48;
export const MAX_PROJECT_PLACES = 31;
export const MAX_BOT_PLACES = 16;
export const MAX_TEXT_CHARS = 80;

export interface PersonalPlace {
  conversationId: string;
  title: string;
  appearance: { preset: PersonalAppearanceId; isDefault: boolean };
}
export interface Place extends CompanionDestination { destination: VoiceDestination }

export const placeId = (destination: VoiceDestination): string => destination.kind === 'tasks'
  ? destination.conversationId ? `personal:${destination.conversationId}` : 'tasks'
  : `project:${destination.repositoryId}`;

/** The same code-point and control-character bounds as the native companion validator. */
export function plain(text: string): string | null {
  const clean = text.replace(/\p{Cc}/gu, '').trim();
  if (clean === '') return null;
  const points = [...clean];
  return points.length <= MAX_TEXT_CHARS ? clean : `${points.slice(0, MAX_TEXT_CHARS - 1).join('').trimEnd()}\u2026`;
}

function includeSelected<T>(items: readonly T[], max: number, isSelected: (item: T) => boolean): T[] {
  const selected = items.find(isSelected);
  const page = items.slice(0, max);
  if (selected && !page.includes(selected)) page[max - 1] = selected;
  return page;
}

export function placeChoices(
  projects: readonly ProjectOption[],
  open: { repositoryId: string } | null,
  destination: VoiceDestination,
  personal: readonly PersonalPlace[] = [],
): Place[] {
  const seen = new Set<string>(['tasks']);
  const places: Place[] = [{ id: 'tasks', name: 'New bot', kind: 'new_bot', destination: TASKS_DESTINATION }];
  const add = (place: Place): void => {
    if ([...place.id].length > MAX_TEXT_CHARS || /\p{Cc}/u.test(place.id) || seen.has(place.id)) return;
    seen.add(place.id);
    places.push(place);
  };
  const personalId = destination.kind === 'tasks' ? destination.conversationId : null;
  for (const bot of includeSelected(personal, MAX_BOT_PLACES, bot => bot.conversationId === personalId)) {
    add({
      id: `personal:${bot.conversationId}`, name: plain(bot.title) ?? 'Untitled bot',
      kind: 'bot', appearance: bot.appearance.preset,
      destination: { kind: 'tasks', conversationId: bot.conversationId },
    });
  }
  const current = destination.kind === 'project' ? destination.repositoryId : null;
  const reachable = projects.filter(project => project.threadId !== null
    || project.repositoryId === open?.repositoryId || project.repositoryId === current);
  for (const project of includeSelected(reachable, MAX_PROJECT_PLACES, project => project.repositoryId === current)) {
    add({
      id: `project:${project.repositoryId}`, name: plain(project.repositoryName) ?? 'Untitled project', kind: 'project',
      destination: { kind: 'project', repositoryId: project.repositoryId, repositoryName: project.repositoryName },
    });
  }
  return places;
}

export const selectedPlaceId = (places: readonly Place[], destination: VoiceDestination): string | undefined => {
  const id = placeId(destination);
  return places.some(place => place.id === id) ? id : undefined;
};
