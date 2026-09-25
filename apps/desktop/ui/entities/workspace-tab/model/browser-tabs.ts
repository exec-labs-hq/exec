import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { BrowserWorkspaceTab } from './types.js';

/** The label a fresh, un-navigated browser tab carries in the strip. */
export const NEW_BROWSER_TAB_TITLE = 'New tab';

/** Where a browser tab the person opens themselves starts, instead of a blank page. */
export const NEW_BROWSER_TAB_URL = 'https://www.google.com';

/**
 * The native webview label bound to a browser tab.
 *
 * Derived once from the tab id so the two identities never drift, and sanitised
 * to the character set a Tauri webview label allows. One tab, one webview, one
 * label - for the whole life of the tab.
 */
export function browserWebviewLabel(tabId: string): string {
  return tabId.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/**
 * Build a fresh, blank browser tab.
 *
 * Minting the tab is separate from placing it so a caller can learn the new
 * tab's id before committing it to state - the browser opens as a right split,
 * and the split has to target the tab by id outside the state updater, which
 * must stay pure. A tab the person opens starts on NEW_BROWSER_TAB_URL, like a
 * new tab everywhere else. A tab an agent opens (it carries an MCP request)
 * stays blank until the agent navigates it, so the agent never reads a page it
 * did not ask for.
 */
export function newBrowserTab(mcpOpenRequestId?: string, initialUrl?: string): BrowserWorkspaceTab {
  const id = createWorkspaceTabId('browser');
  return {
    id,
    kind: 'browser',
    title: initialUrl || NEW_BROWSER_TAB_TITLE,
    webviewLabel: browserWebviewLabel(id),
    url: initialUrl || (mcpOpenRequestId ? '' : NEW_BROWSER_TAB_URL),
    ...(mcpOpenRequestId ? { mcpOpenRequestId } : {}),
  };
}

/** Open a fresh built-in browser tab and make it active. */
export function openBrowserTab(state: WorkspaceTabsState): WorkspaceTabsState {
  const tab = newBrowserTab();
  return { tabs: [...state.tabs, tab], activeId: tab.id };
}

/** What a browser tab shows in the strip and reopens at. */
export interface BrowserTabPage {
  url: string;
  title: string;
}

/**
 * Record the page a browser tab is on, so the strip shows its title and a
 * restored tab reopens where it was. Returns the same state when nothing
 * changed, so live page updates never cause needless renders.
 */
export function updateBrowserTabPage(
  state: WorkspaceTabsState,
  tabId: string,
  page: BrowserTabPage,
): WorkspaceTabsState {
  if (!page.url) return state;
  const title = page.title.trim() || page.url;
  let changed = false;
  const tabs = state.tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'browser' || (tab.url === page.url && tab.title === title)) return tab;
    changed = true;
    return { ...tab, url: page.url, title };
  });
  return changed ? { ...state, tabs } : state;
}
