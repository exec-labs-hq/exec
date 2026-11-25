import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryHistory } from '../components/MemoryHistory.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('MemoryHistory', () => {
  it('uses the account picture and sentence-case dates for a person event', async () => {
    await act(async () => root.render(
      <MemoryHistory
        userImageUrl="https://example.test/profile.png"
        events={[{
          id: 'event-person', action: 'archived', actor: { kind: 'user' },
          via: 'ui', created_at: 1_700_000_000,
        }]}
      />,
    ));

    expect(host.querySelector('img[src="https://example.test/profile.png"]')).not.toBeNull();
    const date = host.querySelector('time');
    expect(date?.textContent).toMatch(/^[A-Z0-9]/);
    expect(date?.textContent).not.toMatch(/\b(?:AM|PM)\b/);
    expect(date?.className).toContain('type-micro');
    expect(date?.className).not.toContain('type-hint');
  });

  it('lowercases only AM/PM meridiem suffixes and preserves capitalized month names in en-US and en-GB locales', async () => {
    const spy = vi.spyOn(Date.prototype, 'toLocaleString');
    try {
      spy.mockReturnValueOnce('Nov 14, 10:13 PM').mockReturnValueOnce('14 Nov, 10:13 PM');
      await act(async () =>
        root.render(
          <MemoryHistory
            events={[
              { id: 'us', action: 'created', actor: { kind: 'user' }, via: 'ui', created_at: 1_700_000_000 },
              { id: 'gb', action: 'edited', actor: { kind: 'user' }, via: 'ui', created_at: 1_700_000_060 },
            ]}
          />,
        ),
      );
      const times = [...host.querySelectorAll('time')].map((el) => el.textContent);
      expect(times).toEqual(['Nov 14, 10:13 pm', '14 Nov, 10:13 pm']);
    } finally {
      spy.mockRestore();
    }
  });

  it('renders agent attribution for archive and blocked-add events', async () => {
    await act(async () => {
      root.render(
        <MemoryHistory
          events={[
            {
              id: 'event-1',
              action: 'archived',
              actor: { kind: 'user' },
              via: 'ui',
              created_at: 1_700_000_000,
            },
            {
              id: 'event-2',
              action: 'blocked_attempt',
              actor: { kind: 'agent', harness_id: 'codex' },
              via: 'mcp',
              created_at: 1_700_000_100,
            },
          ]}
        />,
      );
    });

    expect(host.textContent).toContain('Archived by You');
    expect(host.textContent).toContain('Codex Tried to add this again (blocked)');
  });
});
