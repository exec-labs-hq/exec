import { createWorkspaceTabId } from './id.js';
import type { WorkspaceTabsState } from './state.js';
import type { BrowserWorkspaceTab } from './types.js';

/** The label a fresh, un-navigated browser tab carries in the strip. */
export const NEW_BROWSER_TAB_TITLE = 'New tab';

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
 * Build a fresh browser tab.
 *
 * Minting the tab is separate from placing it so a caller can learn the new
 * tab's id before committing it to state - the browser opens as a right split,
 * and the split has to target the tab by id outside the state updater, which
 * must stay pure. A tab with no address shows the start page until the person
 * goes somewhere.
 */
export function newBrowserTab(initialUrl?: string): BrowserWorkspaceTab {
  return browserTab(createWorkspaceTabId('browser'), initialUrl);
}

/**
 * The tab for a page an agent already opened. Its id was minted natively in the
 * same format, so its label still derives from its id; a payload that breaks
 * that is refused rather than bound to the wrong page.
 */
export function agentBrowserTab(tabId: string, label: string, url: string): BrowserWorkspaceTab | null {
  if (!tabId.startsWith('browser:') || browserWebviewLabel(tabId) !== label) return null;
  return { ...browserTab(tabId, url), agentOwned: true };
}

function browserTab(id: string, initialUrl?: string): BrowserWorkspaceTab {
  return {
    id,
    kind: 'browser',
    title: initialUrl || NEW_BROWSER_TAB_TITLE,
    webviewLabel: browserWebviewLabel(id),
    url: initialUrl || '',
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
