/**
 * Pure list logic for the Conversations pane: page merging and update labels.
 *
 * These rules decide whether a person's history is complete and stably ordered,
 * so they live apart from the React surface and are exercised directly.
 */
import type { ConversationListItem, ConversationListPage } from '../shared/ipc.js';

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** `Updated 2m ago` near in time, `Updated Aug 11` beyond a week. */
export function updatedLabel(
  updatedAtSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): string {
  // Clock skew must read as recent, never as a time in the future.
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

/**
 * Merge a fresh page one over already loaded rows.
 *
 * Page one is authoritative for the range it covers, which is everything from
 * the newest row down to its last row. Inside that range the fresh page is the
 * whole truth: a row it omits was deleted, archived, or has moved below the
 * range, so retaining it would keep deleted conversations on screen and break
 * the `(updatedAt DESC, conversationId DESC)` contract.
 *
 * Rows beyond that range are outside what this request observed. They keep
 * their existing order so a person who has paged deep into history does not
 * lose their place, and the pagination cursor stays valid because the tail is
 * not discarded. A page one that reached the end of history covers everything,
 * so it simply replaces the list.
 */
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

/** True when `item` belongs strictly below `boundary` in list order. */
function sortsAfter(item: ConversationListItem, boundary: ConversationListItem): boolean {
  if (item.updatedAt !== boundary.updatedAt) return item.updatedAt < boundary.updatedAt;
  return item.conversationId < boundary.conversationId;
}
