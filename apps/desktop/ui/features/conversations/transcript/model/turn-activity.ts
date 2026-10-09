import type { TurnProgress } from './agent-turn.js';

export interface TurnActivity {
  id: string;
  label: string;
  detail?: string;
  status: NonNullable<TurnProgress['status']>;
  revision?: number;
}
export interface TurnActivityLog {
  /** The most recent steps, in the order they began. */
  items: readonly TurnActivity[];
  /** How many earlier steps were dropped to keep the log bounded. */
  omitted: number;
  /** Identities of dropped steps, so a late event cannot bring one back as a new row. */
  evicted: readonly string[];
}
export const EMPTY_TURN_ACTIVITY: TurnActivityLog = { items: [], omitted: 0, evicted: [] };
const MAX_ITEMS = 128;
const MAX_EVICTED = 1_024;

const isSettled = (item: TurnActivity): boolean => item.status !== 'working' && item.status !== 'unknown';

/** Admit a new step. When full, the oldest finished step makes room, so live work stays visible. */
function admit(log: TurnActivityLog, item: TurnActivity): TurnActivityLog {
  if (log.items.length < MAX_ITEMS) return { ...log, items: [...log.items, item] };
  const finished = log.items.findIndex(isSettled);
  const drop = finished >= 0 ? finished : 0;
  return {
    items: [...log.items.slice(0, drop), ...log.items.slice(drop + 1), item],
    omitted: log.omitted + 1,
    evicted: [...log.evicted, log.items[drop]!.id].slice(-MAX_EVICTED),
  };
}

/** Revisions update their original row; repeats and late starts never add rows. */
export function appendTurnActivity(log: TurnActivityLog, progress: TurnProgress): TurnActivityLog {
  if (!progress.itemId || !progress.status || log.evicted.includes(progress.itemId)) return log;
  const index = log.items.findIndex((item) => item.id === progress.itemId);
  const previous = log.items[index];
  if (previous && ((previous.revision !== undefined && progress.revision !== undefined
    && previous.revision >= progress.revision)
    || (isSettled(previous) && progress.status === 'working'))) return log;
  const item: TurnActivity = {
    id: progress.itemId, label: progress.label.slice(0, 2_000),
    detail: progress.detail?.slice(0, 500) ?? previous?.detail,
    status: progress.status, revision: progress.revision,
  };
  if (index >= 0) return { ...log, items: log.items.map((row, at) => at === index ? item : row) };
  return admit(log, item);
}

/** A missing tool outcome cannot be claimed successful because the turn ended. */
export function settleTurnActivity(log: TurnActivityLog, stopped: boolean): TurnActivityLog {
  return { ...log, items: log.items.map((item) => item.status === 'working'
    ? { ...item, status: stopped ? 'cancelled' : 'unknown' } : item) };
}
