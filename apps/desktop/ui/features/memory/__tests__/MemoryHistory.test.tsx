import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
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
    expect(date?.textContent).toMatch(/^[A-Z][^A-Z]*$/);
    expect(date?.className).toContain('type-micro');
    expect(date?.className).not.toContain('type-hint');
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
