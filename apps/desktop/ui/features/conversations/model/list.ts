import type {
  ConversationListItem,
  ConversationListPage,
} from '../../../entities/harness/model/conversation.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `Updated 2m ago` near in time, `Updated Aug 11` beyond a week. */
export function updatedLabel(
  updatedAtSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  const elapsed = Math.max(0, nowSeconds - updatedAtSeconds);
  if (elapsed < MINUTE) return 'Updated just now';
  if (elapsed < HOUR) return `Updated ${Math.floor(elapsed / MINUTE)}m ago`;
  if (elapsed < DAY) return `Updated ${Math.floor(elapsed / HOUR)}h ago`;
  if (elapsed < 7 * DAY) return `Updated ${Math.floor(elapsed / DAY)}d ago`;
  const updated = new Date(updatedAtSeconds * 1000);
  const sameYear = updated.getFullYear() === new Date(nowSeconds * 1000).getFullYear();
  return `Updated ${updated.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  })}`;
}

/** Append a page, dropping ids an invalidation refresh already merged in. */
export function mergeAppend(
  current: ConversationListItem[],
  page: ConversationListItem[],
): ConversationListItem[] {
  const known = new Set(current.map((item) => item.conversationId));
  const additions = page.filter((item) => !known.has(item.conversationId));
  return additions.length === 0 ? current : [...current, ...additions];
}

/** Merge a fresh first page without discarding rows beyond its cursor boundary. */
export function mergeRefresh(
  current: ConversationListItem[],
  page: ConversationListPage,
): ConversationListItem[] {
  if (page.nextCursor === null) return page.items;
  const boundary = page.items.at(-1);
  if (!boundary) return page.items;
  const fresh = new Set(page.items.map((item) => item.conversationId));
  const tail = current.filter(
    (item) => !fresh.has(item.conversationId) && sortsAfter(item, boundary),
  );
  return [...page.items, ...tail];
}

function sortsAfter(item: ConversationListItem, boundary: ConversationListItem): boolean {
  if (item.updatedAt !== boundary.updatedAt) return item.updatedAt < boundary.updatedAt;
  return item.conversationId < boundary.conversationId;
}
