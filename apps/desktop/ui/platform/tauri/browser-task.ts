import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';
import { parseAgentBrowserOwner, type AgentBrowserOwner } from './browser.js';

/** A Browser resource of one Personal Task. `live` has a page now, `saved` only an address. */
export interface TaskBrowserResource {
  resourceId: string;
  kind: 'browser';
  title: string;
  state: 'live' | 'saved';
  url: string;
  /** The execution that opened the page originally. History only, never authority. */
  source: AgentBrowserOwner;
}

export interface TaskBrowserList {
  threadId: string;
  taskId: string;
  resources: TaskBrowserResource[];
}

/** The tab to add, shaped like `BrowserWorkspaceTab`. The pane creates the page when shown. */
export interface BrowserTabAdmission {
  id: string;
  kind: 'browser';
  title: string;
  webviewLabel: string;
  url: string;
  agentOwned: boolean;
}

export type TaskBrowserOpen =
  | { type: 'opened'; resource: TaskBrowserResource; tab: BrowserTabAdmission }
  /** The page is gone. `reopenUrl` is a safe saved address, offered only as an explicit reopen. */
  | { type: 'unavailable'; resourceId: string; message: string; reopenUrl: string | null };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object';

function parseResource(raw: unknown): TaskBrowserResource | null {
  if (!isObject(raw)) return null;
  const source = parseAgentBrowserOwner(raw.source);
  const { resourceId, kind, title, state, url } = raw;
  if (
    typeof resourceId !== 'string' || !resourceId.startsWith('browser:') || kind !== 'browser'
    || typeof title !== 'string' || (state !== 'live' && state !== 'saved') || typeof url !== 'string' || !source
  ) return null;
  return { resourceId, kind, title, state, url, source };
}

function parseTab(raw: unknown): BrowserTabAdmission | null {
  if (!isObject(raw)) return null;
  const { id, kind, title, webviewLabel, url, agentOwned } = raw;
  if (
    typeof id !== 'string' || !id.startsWith('browser:') || kind !== 'browser' || typeof title !== 'string'
    || typeof webviewLabel !== 'string' || typeof url !== 'string' || typeof agentOwned !== 'boolean'
    // The label always derives from the id; anything else is refused rather than bound to a wrong page.
    || webviewLabel !== id.replace(/[^a-zA-Z0-9_-]/g, '-')
  ) return null;
  return { id, kind, title, webviewLabel, url, agentOwned };
}

export function parseTaskBrowserList(raw: unknown): TaskBrowserList | null {
  if (!isObject(raw) || typeof raw.threadId !== 'string' || typeof raw.taskId !== 'string' || !Array.isArray(raw.resources)) return null;
  const resources = raw.resources.flatMap((item) => parseResource(item) ?? []);
  return { threadId: raw.threadId, taskId: raw.taskId, resources };
}

export function parseTaskBrowserOpen(raw: unknown): TaskBrowserOpen | null {
  if (!isObject(raw)) return null;
  if (raw.type === 'opened') {
    const resource = parseResource(raw.resource);
    const tab = parseTab(raw.tab);
    return resource && tab ? { type: 'opened', resource, tab } : null;
  }
  if (raw.type === 'unavailable' && typeof raw.resourceId === 'string' && typeof raw.message === 'string') {
    const reopenUrl = typeof raw.reopenUrl === 'string' ? raw.reopenUrl : null;
    return { type: 'unavailable', resourceId: raw.resourceId, message: raw.message, reopenUrl };
  }
  return null;
}

/** Reserves a blank, person-owned Browser tab. Native creates its webview on first navigation. */
export async function createTaskBrowser(threadId: string): Promise<{ resourceId: string; tab: BrowserTabAdmission }> {
  if (isBrowserPreview) throw new Error('Browser pages need the desktop app.');
  const raw = await invokeFinite<unknown>('browser_task_create', { threadId });
  if (isObject(raw) && raw.threadId === threadId) {
    const tab = parseTab(raw.tab);
    if (tab && !tab.agentOwned && !tab.url && raw.resourceId === tab.id) return { resourceId: tab.id, tab };
  }
  throw new Error('That browser tab could not be created.');
}

/**
 * Browser resources of one Personal Task, verified natively for the signed-in account.
 * Native command: `browser_task_list` (registered by the root). The thread id is only a lookup key.
 */
export async function browserTaskList(threadId: string): Promise<TaskBrowserList> {
  if (isBrowserPreview) return { threadId, taskId: '', resources: [] };
  const list = parseTaskBrowserList(await invokeFinite<unknown>('browser_task_list', { threadId }));
  if (!list) throw new Error('That Task could not be read.');
  return list;
}

/**
 * Open one Browser resource. `reopen` is the person's explicit choice to reopen a saved address in
 * a fresh page after the original closed. It never restores agent control, and nothing here
 * creates a page by itself. Native command: `browser_task_open` (registered by the root).
 */
export async function browserTaskOpen(threadId: string, resourceId: string, reopen = false): Promise<TaskBrowserOpen> {
  if (isBrowserPreview) return { type: 'unavailable', resourceId, message: 'Browser pages need the desktop app.', reopenUrl: null };
  const opened = parseTaskBrowserOpen(
    await invokeFinite<unknown>('browser_task_open', { threadId, resourceId, reopen }),
  );
  if (!opened) throw new Error('That page could not be opened.');
  return opened;
}
