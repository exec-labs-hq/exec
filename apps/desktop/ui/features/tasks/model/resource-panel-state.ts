import type { PanelEntry, ResourcePanelAction, ResourcePanelState } from './resource-panel-types.js';
import { MAX_RESOURCE_TABS, resourceKey } from './resource-panel-types.js';
import { clampPreferredWidth } from './resource-panel-geometry.js';

export { MAX_RESOURCE_TABS, initialPanelState, resourceKey } from './resource-panel-types.js';
export { isDirtyTab } from './resource-panel-dirty.js';

function mapEntry(state: ResourcePanelState, key: string, update: (entry: PanelEntry) => PanelEntry): ResourcePanelState {
  let changed = false;
  const entries = state.entries.map((entry) => {
    if (entry.key !== key) return entry;
    const next = update(entry);
    changed ||= next !== entry;
    return next;
  });
  return changed ? { ...state, entries } : state;
}

function openEntry(state: ResourcePanelState, action: Extract<ResourcePanelAction, { type: 'open' }>): ResourcePanelState {
  const key = resourceKey(action.ref);
  if (state.entries.some((entry) => entry.key === key)) {
    // The same resource from any worker or the Task inventory selects its one tab. An unavailable
    // tab takes the claim of this explicit Open; a live one keeps the claim it opened with.
    return {
      ...mapEntry(state, key, (entry) => entry.status === 'unavailable'
        ? { ...entry, status: 'checking', tab: null, claim: action.claim } : entry),
      open: true, activeKey: key, notice: null,
    };
  }
  let entries = state.entries;
  if (entries.length >= MAX_RESOURCE_TABS) {
    const victim = entries.find((entry) => entry.key !== state.activeKey && !action.isProtected(entry.key));
    if (!victim) return { ...state, open: true, notice: 'limit' };
    entries = entries.filter((entry) => entry.key !== victim.key);
  }
  const entry: PanelEntry = { ...action.ref, key, title: action.title, status: 'checking', claim: action.claim, tab: null,
    ...(action.sessionOnly ? { sessionOnly: true } : {}) };
  return { ...state, open: true, activeKey: key, entries: [...entries, entry], notice: null };
}

export function resourcePanelReducer(state: ResourcePanelState, action: ResourcePanelAction): ResourcePanelState {
  switch (action.type) {
    case 'open': return openEntry(state, action);
    case 'show': return state.open ? state : { ...state, open: true };
    case 'hide': return state.open ? { ...state, open: false } : state;
    case 'select':
      return state.entries.some((entry) => entry.key === action.key) ? { ...state, open: true, activeKey: action.key } : state;
    case 'overview': return state.activeKey === null ? state : { ...state, activeKey: null };
    case 'close': {
      const index = state.entries.findIndex((entry) => entry.key === action.key);
      if (index < 0) return state;
      const entries = state.entries.filter((entry) => entry.key !== action.key);
      if (action.returnToChat && state.activeKey === action.key) {
        return { ...state, entries, activeKey: null, open: action.returnToChat === 'overview' };
      }
      const activeKey = state.activeKey !== action.key ? state.activeKey : (entries[Math.min(index, entries.length - 1)]?.key ?? null);
      return { ...state, entries, activeKey };
    }
    case 'resolved':
      return mapEntry(state, action.key, (entry) => ({ ...entry, status: action.status, tab: action.tab,
        title: action.title ?? entry.title, reason: action.reason, canReopen: action.canReopen, reopenIntent: false }));
    case 'reopenBrowser':
      return mapEntry(state, action.key, (entry) => entry.kind === 'browser' && entry.status === 'unavailable' && entry.canReopen
        ? { ...entry, status: 'checking', tab: null, reopenIntent: true } : entry);
    case 'metadata':
      return mapEntry(state, action.key, (entry) => entry.tab?.kind === 'canvas' || entry.title === action.title ? entry : { ...entry, title: action.title });
    case 'patchTab':
      return mapEntry(state, action.key, (entry) => {
        if (!entry.tab) return entry;
        const tab = action.patch(entry.tab);
        return { ...entry, tab, title: tab.title || entry.title };
      });
    case 'width': {
      const preferredWidth = clampPreferredWidth(action.width);
      return preferredWidth === state.preferredWidth ? state : { ...state, preferredWidth };
    }
    case 'restore': return action.state;
  }
}
