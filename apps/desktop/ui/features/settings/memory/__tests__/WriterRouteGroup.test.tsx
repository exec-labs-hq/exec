import { createElement } from 'react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WriterRouteGroup } from '../WriterRouteGroup.js';
import type { MemorySettings } from '../../../memory/public.js';

const mockSettings: MemorySettings = {
  version: 1,
  agent_session_write_cap: 10,
  lessons_per_day: 10,
  writer_route: {
    candidates: [
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
    ],
  },
};

const duplicateRoute: MemorySettings = {
  version: 1,
  agent_session_write_cap: 10,
  lessons_per_day: 10,
  writer_route: {
    candidates: [
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
      { interface_mode: 'managed', harness_id: 'opencode', model_id: null, model_effort: null },
    ],
  },
};

describe('WriterRouteGroup', () => {
  it('renders Lesson writer title and summary at the top without worker roles or built-in badges', () => {
    const html = renderToStaticMarkup(
      createElement(WriterRouteGroup, { settings: mockSettings, onSave: async () => {} }),
    );

    // Title and top description
    expect(html).toContain('Lesson writer');
    expect(html).toContain('Writes reusable lessons from finished chats.');

    // No worker role or built-in copy
    expect(html).not.toContain('Worker roles');
    expect(html).not.toContain('What this worker does');
    expect(html).not.toContain('Built-in');
    expect(html.toLowerCase()).not.toContain('worker candidate');
  });

  it('offers all coding agents and renders the model selector', () => {
    const html = renderToStaticMarkup(
      createElement(WriterRouteGroup, { settings: mockSettings, onSave: async () => {} }),
    );

    // Coding agent options
    expect(html).toContain('value="opencode"');
    expect(html).toContain('value="claude_code"');
    expect(html).toContain('value="codex"');
    expect(html).toContain('value="pi"');

    // Populated model selector matching orchestration styling
    expect(html).toContain('Default model');
    expect(html).toContain('aria-label="Model for agent 1"');
  });

  it('keeps a saved Claude Code writer instead of switching it to the default', () => {
    const claude: MemorySettings = {
      ...mockSettings,
      writer_route: {
        candidates: [{ interface_mode: 'managed', harness_id: 'claude_code', model_id: null, model_effort: null }],
      },
    };
    const html = renderToStaticMarkup(
      createElement(WriterRouteGroup, { settings: claude, onSave: async () => {} }),
    );
    expect(html).toMatch(/<option[^>]*value="claude_code"[^>]*selected|<option[^>]*selected[^>]*value="claude_code"/);
  });

  it('keeps a duplicate fallback visibly invalid and unsaveable', () => {
    const html = renderToStaticMarkup(
      createElement(WriterRouteGroup, { settings: duplicateRoute, onSave: async () => {} }),
    );

    expect(html).toContain('Choose a different coding agent or model for the fallback.');
    expect(html).toContain('Save</button>');
    expect(html).toContain('disabled=""');
  });

  it('keeps implementation details and jargon out of user-facing local settings copy', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../WriterRouteGroup.tsx'), 'utf8');
    expect(source.toLowerCase()).not.toContain('classifier');
    expect(source.toLowerCase()).not.toContain('smart matching');
    expect(source.toLowerCase()).not.toContain('worker role');
  });
});
