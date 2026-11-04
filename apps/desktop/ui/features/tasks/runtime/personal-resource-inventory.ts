import type { PersonalResourceList } from '../../../platform/tauri/personal-resources.js';
import type { TaskBrowserList } from '../../../platform/tauri/browser-task.js';
import type { PanelInventoryItem, PanelInventoryPage, PanelInventoryPort } from '../model/resource-panel-ports.js';

interface InventoryClient {
  list: (threadId: string, page?: { cursor?: string | null }) => Promise<PersonalResourceList>;
  browserList: (threadId: string) => Promise<TaskBrowserList>;
}

/** Catalog reads cannot reveal a panel or admit a viewer. Only native IDs travel to Open. */
export function createPersonalResourceInventory(client: InventoryClient, thread: () => string | null, conversationId: string): PanelInventoryPort {
  return { async list(): Promise<PanelInventoryPage> {
    const threadId = thread();
    if (!threadId) return { items: [], failedKinds: [] };
    const [files, browser] = await Promise.allSettled([readPages(client, threadId), client.browserList(threadId)]);
    const failedKinds: PanelInventoryItem['kind'][] = [];
    const items: PanelInventoryItem[] = [];
    if (files.status === 'fulfilled') items.push(...files.value.items);
    else failedKinds.push('file', 'document', 'artifact', 'canvas');
    if (browser.status === 'fulfilled' && browser.value.threadId === threadId && browser.value.taskId === conversationId) {
      items.push(...browser.value.resources.filter((r) => r.source.threadId === threadId && r.source.taskId === conversationId).map((r) => ({
        resourceId: r.resourceId, kind: r.kind, title: r.title, state: 'saved' as const, claim: null,
      })));
    } else failedKinds.push('browser');
    return { items, failedKinds, truncated: files.status === 'fulfilled' && files.value.truncated };
  } };
}

async function readPages(client: InventoryClient, threadId: string): Promise<{ items: PanelInventoryItem[]; truncated: boolean }> {
  const items = new Map<string, PanelInventoryItem>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  let truncated = false;
  for (let index = 0; index < 16; index += 1) {
    const page = await client.list(threadId, cursor ? { cursor } : undefined);
    if (page.threadId !== threadId) throw new Error('Wrong result owner.');
    for (const item of page.resources) items.set(`${item.kind}\0${item.resourceId}`, item);
    truncated ||= page.truncated;
    cursor = page.nextCursor;
    if (!cursor) return { items: [...items.values()], truncated };
    if (seen.has(cursor)) break;
    seen.add(cursor);
  }
  return { items: [...items.values()], truncated: true };
}
