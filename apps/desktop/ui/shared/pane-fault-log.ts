export function logPaneFault(scope: 'center' | 'right', error: Error): void {
  try {
    console.error('[pane-fault]', { scope, reasonCode: error.name || 'unknown' });
  } catch {
    // Diagnostics must never affect rendering or recovery.
  }
}
