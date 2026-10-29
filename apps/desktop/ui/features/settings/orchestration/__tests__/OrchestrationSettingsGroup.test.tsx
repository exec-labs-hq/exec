import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { OrchestrationSettingsGroup } from '../OrchestrationSettingsGroup.js';

vi.mock('../../../orchestration/public.js', () => ({
  orchestrationGetSettings: vi.fn().mockResolvedValue({
    delegationEnabled: true,
    rsiSwarmEnabled: false,
    openTabsInBackground: false,
  }),
  orchestrationUpdateSettings: vi.fn(),
}));

describe('OrchestrationSettingsGroup', () => {
  it('OrchestrationSettingsGroup_renders_only_delegationEnabled_and_rsiSwarmEnabled', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationSettingsGroup));

    expect(html).toContain('Let a chat delegate work');
    expect(html).toContain('Let workers race in isolated worktrees (RSI Swarm)');
    expect(html).toContain('aria-label="Delegation enabled"');
    expect(html).toContain('aria-label="RSI Swarm enabled"');
    for (const gone of [
      'siblingMessaging',
      'Sibling',
      'adhocWorkersEnabled',
      'adhocWritersEnabled',
      'Delivery',
      'Open worker tabs in the background',
      'type="range"',
    ]) {
      expect(html).not.toContain(gone);
    }
  });
});
