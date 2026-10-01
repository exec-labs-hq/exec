import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { MemorySettingsPage } from '../MemorySettingsPage.js';

vi.mock('../runtime/useMemorySettings.js', () => ({
  useMemorySettings: () => ({
    settings: {
      version: 1,
      agent_session_write_cap: 10,
      lessons_per_day: 10,
      writer_route: { candidates: [] },
    },
    error: null,
    save: async () => {},
  }),
}));

describe('MemorySettingsPage', () => {
  it('renders the lesson writer and does not render limit rows', () => {
    const html = renderToStaticMarkup(createElement(MemorySettingsPage));

    expect(html).toContain('Memory');
    expect(html).toContain('Lesson writer');
    expect(html).not.toContain('Agent writes');
    expect(html).not.toContain('Saves per chat');
    expect(html).not.toContain('Lessons per day');
    expect(html).not.toContain('Today');
  });
});
