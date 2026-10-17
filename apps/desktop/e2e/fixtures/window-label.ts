/** Shared by the browser shim and Node host to avoid label drift before the first invoke. */
export function windowLabelForURL(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.pathname === '/auth' || url.pathname.startsWith('/auth/')) return 'auth';
    const browser = url.searchParams.get('browser_label');
    if (browser) return browser;
    const standalone = url.searchParams.get('standalone_canvas');
    if (standalone) {
      try {
        const parsed: unknown = JSON.parse(standalone);
        if (parsed && typeof parsed === 'object' && 'tabId' in parsed && typeof parsed.tabId === 'string') {
          return `canvas-popout-${parsed.tabId}`;
        }
      } catch { /* A malformed popout route still has its own window identity. */ }
      return 'canvas-popout';
    }
  } catch { /* about:blank has no application window route. */ }
  return 'console';
}
