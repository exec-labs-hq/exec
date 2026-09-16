export type NavView = { route: string; threadId: string | null };

export type NavHistory = {
  stack: NavView[];
  index: number;
};

export function createNavigationHistory(threadId: string | null): NavHistory {
  return { stack: [{ route: 'home', threadId }], index: 0 };
}

/** Adds a distinct view while discarding forward history, just like a browser. */
export function appendNavigationHistory(history: NavHistory, view: NavView): NavHistory | null {
  const current = history.stack[history.index];
  if (current && current.route === view.route && current.threadId === view.threadId) return null;
  const stack = history.stack.slice(0, history.index + 1);
  stack.push(view);
  return { stack, index: stack.length - 1 };
}

export function previousNavigationHistory(history: NavHistory): { history: NavHistory; view: NavView } | null {
  if (history.index <= 0) return null;
  const index = history.index - 1;
  const view = history.stack[index];
  return view ? { history: { ...history, index }, view } : null;
}

export function nextNavigationHistory(history: NavHistory): { history: NavHistory; view: NavView } | null {
  if (history.index >= history.stack.length - 1) return null;
  const index = history.index + 1;
  const view = history.stack[index];
  return view ? { history: { ...history, index }, view } : null;
}

export function canGoBack(history: NavHistory): boolean {
  return history.index > 0;
}

export function canGoForward(history: NavHistory): boolean {
  return history.index < history.stack.length - 1;
}
