import { expect, it } from 'vitest';
import { PlaywrightTauriHost } from '../host/tauri-host.js';

it('clears browsing history while preserving the separately owned saved passwords', async () => {
  const host = new PlaywrightTauriHost();
  try {
    const saved = structuredClone(await host.invoke('console', 'browser_passwords_list', {}));
    expect(saved).toHaveLength(1);
    expect(await host.invoke('console', 'browser_history_list', {})).not.toHaveLength(0);
    await host.invoke('console', 'browser_clear_data', {});
    expect(await host.invoke('console', 'browser_history_list', {})).toEqual([]);
    expect(await host.invoke('console', 'browser_passwords_list', {})).toEqual(saved);
  } finally { await host.dispose(); }
});
