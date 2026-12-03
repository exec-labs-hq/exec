import type { VoiceHistoryEntry, VoiceHistoryKind, VoiceHistoryQuery } from '../../../platform/tauri/voice-history.js';

export const HISTORY_DATES = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
] as const;

export type HistoryDate = typeof HISTORY_DATES[number]['value'];

export interface VoiceHistoryFilters {
  search: string;
  kind: VoiceHistoryKind | 'all';
  date: HistoryDate;
  appName: string;
}

export const INITIAL_HISTORY_FILTERS: VoiceHistoryFilters = { search: '', kind: 'all', date: 'any', appName: '' };
export const HISTORY_KIND_LABELS: Record<VoiceHistoryKind, string> = { dictation: 'Dictation', voice: 'Voice' };

const DAYS_BACK = { today: 0, week: 6, month: 29 } as const;
const dayLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const timeLabel = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const fullDateLabel = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

const dayStart = (now: Date, daysBack: number): number =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack).getTime();

export function boundHistorySearch(search: string): string {
  if (search.length <= 256) return search;
  let points = 0;
  let offset = 0;
  for (const character of search) {
    if (points === 256) break;
    points += 1;
    offset += character.length;
  }
  return search.slice(0, offset);
}

export function filtersToQuery(filters: VoiceHistoryFilters, now = new Date()): VoiceHistoryQuery {
  const search = boundHistorySearch(filters.search.trim());
  return {
    ...(search && { search }),
    ...(filters.kind !== 'all' && { kind: filters.kind }),
    ...(filters.date !== 'any' && { since: dayStart(now, DAYS_BACK[filters.date]) }),
    ...(filters.appName && { appName: filters.appName }),
  };
}

export function groupVoiceHistory(entries: VoiceHistoryEntry[], now = new Date()): Array<{
  day: number;
  label: string;
  entries: VoiceHistoryEntry[];
}> {
  const today = dayStart(now, 0);
  const yesterday = dayStart(now, 1);
  const groups = new Map<number, VoiceHistoryEntry[]>();
  for (const entry of entries) {
    const day = dayStart(new Date(entry.createdAt), 0);
    const items = groups.get(day);
    if (items) items.push(entry);
    else groups.set(day, [entry]);
  }
  return [...groups].map(([day, items]) => ({
    day,
    label: day === today ? 'Today' : day === yesterday ? 'Yesterday' : dayLabel.format(day),
    entries: items,
  }));
}

export const formatHistoryTime = (createdAt: number): string => timeLabel.format(createdAt);
export const formatHistoryDateTime = (createdAt: number): string => fullDateLabel.format(createdAt);
