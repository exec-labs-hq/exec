import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { OrchestrationSettingsGroup } from '../OrchestrationSettingsGroup.js';

vi.mock('../../../orchestration/public.js', () => ({
  orchestrationGetSettings: vi.fn().mockResolvedValue({
    delegationEnabled: true,
    openTabsInBackground: false,
  }),
  orchestrationUpdateSettings: vi.fn(),
}));

describe('OrchestrationSettingsGroup', () => {
  it('renders delegation toggle and excludes open worker tabs in background', () => {
    const html = renderToStaticMarkup(createElement(OrchestrationSettingsGroup));

    expect(html).toContain('Let a chat delegate work');
    expect(html).not.toContain('Open worker tabs in the background');
    expect(html).not.toContain('A new worker tab opens without stealing focus from the chat you are in');
  });
});
