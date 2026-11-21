import { listen, type UnlistenFn } from '@tauri-apps/api/event';

import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';
import { parseAgentToolCapacity, type AgentToolCapacity } from './agent-tool-capacity.js';

export type { AgentToolCapacity } from './agent-tool-capacity.js';

export interface BrowserRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserSurfaceState {
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

export interface BrowserImportRequest {
  profilePath: string;
  cookies: boolean;
  passwords: boolean;
  history: boolean;
}

export interface BrowserImportResult {
  cookiesImported: number;
  passwordsImported: number;
  historyImported: number;
}

export interface BrowserImportProfile {
  id: string;
  name: string;
  email: string | null;
  /** A `data:` URL of the account picture, when the browser has one. */
  picture: string | null;
  path: string;
  cookieCount: number;
}

export interface BrowserImportSource {
  id: string;
  name: string;
  available: boolean;
  reason: string | null;
  profiles: BrowserImportProfile[];
}

export interface BrowserMcpStatus {
  available: boolean;
  terminalCursorAvailable: boolean;
}

/** Aggregate, privacy-safe browser-tab capacity for the local Console. */
export function browserAgentCapacity(): Promise<AgentToolCapacity | null> {
  if (isBrowserPreview) return Promise.resolve(null);
  return invokeFinite<unknown>('browser_agent_capacity').then(parseAgentToolCapacity);
}

/** Create the tab's webview in the calling window, or re-place it if it lives here. `task` only adopts a Task page native still holds, or creates one native just admitted. */
export function browserCreate(
  label: string,
  url: string,
  rect: BrowserRect,
  options?: { task?: boolean },
): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  // A Task page is adopted when native still has it. Native refuses to recreate one that closed.
  return invokeFinite('browser_create', options?.task ? { label, url, rect, task: true } : { label, url, rect });
}

export function browserNavigate(label: string, url: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_navigate', { label, url });
}

export function browserBack(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_back', { label });
}

export function browserForward(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_forward', { label });
}

export function browserReload(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_reload', { label });
}

export function browserSetBounds(label: string, rect: BrowserRect): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_set_bounds', { label, rect });
}

export function browserSetVisible(label: string, visible: boolean): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_set_visible', { label, visible });
}

/** Capture the page as an image data URL, for showing while app UI covers it. */
export function browserSnapshot(label: string): Promise<string> {
  if (isBrowserPreview) return Promise.resolve('');
  return invokeFinite('browser_snapshot', { label });
}

/** Hide (frozen) or restore the native page without changing the active tab. */
export function browserSetFrozen(label: string, frozen: boolean): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_set_frozen', { label, frozen });
}

export function browserClose(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_close', { label });
}

/** Release a pane's page only while this window still hosts it. */
export function browserRelease(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_release', { label });
}

/** Read only endpoint state used for truthful browser-control status. */
export function browserMcpStatus(): Promise<BrowserMcpStatus> {
  if (isBrowserPreview) return Promise.resolve({ available: false, terminalCursorAvailable: false });
  return invokeFinite('browser_mcp_status');
}

/**
 * The Personal Task a page belongs to, verified and captured by native when the
 * agent opened it. Identifiers only. Never derive this from the visible chat.
 */
export interface AgentBrowserOwner {
  threadId: string;
  taskId: string;
  sourceConversationId: string;
  runId: string | null;
  workerId: string | null;
  generation: number | null;
}

/** A tab an agent opened for its chat: hidden until the person shows it. */
export interface AgentBrowserTab {
  tabId: string;
  label: string;
  url: string;
  /** Present only for Personal work. Such a page is never placed in project tabs or revealed on its own. */
  owner?: AgentBrowserOwner;
}

const optionalString = (value: unknown): string | null | undefined =>
  value === null || value === undefined ? null : typeof value === 'string' ? value : undefined;

/** A malformed owner is dropped as absent, so it can never pass as a project page. */
export function parseAgentBrowserOwner(raw: unknown): AgentBrowserOwner | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { threadId, taskId, sourceConversationId, runId, workerId, generation } = raw as Record<string, unknown>;
  const run = optionalString(runId);
  const worker = optionalString(workerId);
  if (
    typeof threadId !== 'string' || typeof taskId !== 'string' || typeof sourceConversationId !== 'string'
    || run === undefined || worker === undefined
    || (generation !== null && generation !== undefined && typeof generation !== 'number')
  ) return undefined;
  return { threadId, taskId, sourceConversationId, runId: run, workerId: worker, generation: generation ?? null };
}

function parseAgentBrowserTab(raw: Partial<Record<keyof AgentBrowserTab, unknown>> | null | undefined): AgentBrowserTab | null {
  const { tabId, label, url, owner } = raw ?? {};
  if (typeof tabId !== 'string' || typeof label !== 'string' || typeof url !== 'string') return null;
  const parsed = parseAgentBrowserOwner(owner);
  // An owner field that exists but cannot be read must not fall back to a project page.
  if (owner && !parsed) return null;
  return parsed ? { tabId, label, url, owner: parsed } : { tabId, label, url };
}

/** Terminal outcome of the bounded native close recovery for one browser page. */
export interface BrowserCloseRetryOutcome {
  label: string;
  owner: 'tab-close' | 'page-release' | 'reload' | 'console-reload';
  state: 'released' | 'failed' | 'retained';
  attempt: number;
  error?: string;
}

/** Authoritative native agent pages, used to reconcile events missed at startup. */
export function browserAgentTabs(): Promise<AgentBrowserTab[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite<unknown[]>('browser_agent_tabs').then((tabs) =>
    tabs.flatMap((tab) => parseAgentBrowserTab(tab as Partial<Record<keyof AgentBrowserTab, unknown>>) ?? []));
}

/** Listen for tabs agents open. Malformed payloads are ignored. */
export function onAgentBrowserTabOpened(handler: (tab: AgentBrowserTab) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<Partial<Record<keyof AgentBrowserTab, unknown>>>('browser://agent-tab-opened', (event) => {
    const tab = parseAgentBrowserTab(event.payload);
    if (tab) handler(tab);
  });
}

/** Listen for agent tabs an agent closed; the page is already gone. */
export function onAgentBrowserTabClosed(handler: (label: string) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<{ label?: unknown }>('browser://agent-tab-closed', (event) => {
    if (typeof event.payload?.label === 'string') handler(event.payload.label);
  });
}

/** Listen for agent pages whose session ended while leaving the page open for the person. */
export function onAgentBrowserTabReleased(handler: (label: string) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<{ label?: unknown }>('browser://agent-tab-released', (event) => {
    if (typeof event.payload?.label === 'string') handler(event.payload.label);
  });
}

/** Listen for bounded native close recovery. A terminal tab close removes only its matching UI tab. */
export function onBrowserCloseRetry(handler: (outcome: BrowserCloseRetryOutcome) => void): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<Partial<Record<keyof BrowserCloseRetryOutcome, unknown>>>('browser://close-retry', (event) => {
    const { attempt, error, label, owner, state } = event.payload ?? {};
    if (
      typeof label === 'string'
      && (owner === 'tab-close' || owner === 'page-release' || owner === 'reload' || owner === 'console-reload')
      && (state === 'released' || state === 'failed' || state === 'retained')
      && typeof attempt === 'number'
      && (error === undefined || typeof error === 'string')
    ) {
      handler({ label, owner, state, attempt, ...(typeof error === 'string' ? { error } : {}) });
    }
  });
}

export function onBrowserState(
  label: string,
  handler: (state: BrowserSurfaceState) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  return listen<BrowserSurfaceState>(`browser://${label}/state`, (event) => handler(event.payload));
}

export function browserImportSources(): Promise<BrowserImportSource[]> {
  if (isBrowserPreview) return Promise.resolve([]);
  return invokeFinite('browser_import_sources');
}

export function browserImport(request: BrowserImportRequest): Promise<BrowserImportResult> {
  if (isBrowserPreview) return Promise.resolve({ cookiesImported: 0, passwordsImported: 0, historyImported: 0 });
  return invokeFinite('browser_import', { request });
}

export function browserClearData(): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_clear_data');
}

export function browserEval(label: string, script: string): Promise<string> {
  if (isBrowserPreview) return Promise.resolve('ok');
  return invokeFinite('browser_eval', { label, script });
}

export function browserOpenDevTools(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_open_devtools', { label });
}

/** Move the tab's page into its own window; with no page on screen, `url` is what the window opens. */
export function browserDetach(label: string, url?: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_detach', { label, url: url ?? null });
}

/** Move a popped-out page back into its workspace pane and close its window. */
export function browserReattach(label: string): Promise<void> {
  if (isBrowserPreview) return Promise.resolve();
  return invokeFinite('browser_reattach', { label });
}

/** Subscribe to a tab's page leaving for (`detached`) or returning from its own window. */
export function onBrowserWindowChange(
  handler: (label: string, detached: boolean, page?: { url: string; title: string }) => void,
): Promise<UnlistenFn> {
  if (isBrowserPreview) return Promise.resolve(() => {});
  const subscribe = (event: string, detached: boolean): Promise<UnlistenFn> =>
    listen<{ label?: unknown; url?: unknown; title?: unknown }>(event, ({ payload: p }) => {
      if (typeof p?.label !== 'string' || !p.label) return;
      const url = typeof p.url === 'string' && p.url ? p.url : undefined;
      handler(p.label, detached, url ? { url, title: typeof p.title === 'string' && p.title ? p.title : url } : undefined);
    });
  return Promise.all([subscribe('browser://detached', true), subscribe('browser://reattach', false)])
    .then((stops) => () => stops.forEach((stop) => stop()));
}
