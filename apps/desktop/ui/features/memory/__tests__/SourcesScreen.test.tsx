import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourcesScreen } from '../screens/SourcesScreen.js';

const mocks = vi.hoisted(() => ({
  listSources: vi.fn(),
}));

vi.mock('../api/client.js', () => ({
  listSources: mocks.listSources,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listSources.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('SourcesScreen', () => {
  it('renders summary, managed agents, and terminal agents', async () => {
    mocks.listSources.mockResolvedValueOnce([
      {
        id: 's1',
        harness_id: 'claude_code',
        display_name: 'Claude Code',
        enabled: true,
        content_level: 'visible_content',
        status: 'healthy',
        coverage: 'complete',
        capabilities: {
          can_capture_future: true,
          can_import_history: true,
          can_choose_content_level: true,
          can_refresh: true,
          can_remove_imported_data: true,
          can_configure_mcp: true,
        },
        discovered_count: 50,
        imported_count: 50,
        stored_bytes: 1048576,
        last_checked_at: Date.now(),
      },
      {
        id: 's2',
        harness_id: 'antigravity',
        display_name: 'Antigravity',
        enabled: true,
        content_level: 'visible_content',
        status: 'partial',
        coverage: 'partial',
        capabilities: {
          can_capture_future: true,
          can_import_history: true,
          can_choose_content_level: true,
          can_refresh: true,
          can_remove_imported_data: true,
          can_configure_mcp: true,
        },
        discovered_count: 155,
        imported_count: 148,
        stored_bytes: 2097152,
        last_checked_at: Date.now(),
      },
      {
        id: 's3',
        harness_id: 'prime_agent',
        display_name: 'Prime Agent',
        enabled: false,
        content_level: 'visible_content',
        status: 'healthy',
        coverage: 'complete',
        capabilities: {
          can_capture_future: true,
          can_import_history: true,
          can_choose_content_level: true,
          can_refresh: true,
          can_remove_imported_data: true,
          can_configure_mcp: false,
        },
        discovered_count: 12,
        imported_count: 12,
        stored_bytes: 262144,
        last_checked_at: Date.now(),
      },
    ]);
    const onOpen = vi.fn();

    await act(async () => {
      root.render(
        <SourcesScreen
          onBack={vi.fn()}
          onOpenSource={onOpen}
        />,
      );
    });

    // Let state settle
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(host.textContent).toContain('Sync all now');
    expect(host.textContent).toContain('Managed agents');
    expect(host.textContent).toContain('Terminal agents');
    expect(host.textContent).toContain('Claude Code');
    expect(host.textContent).toContain('Antigravity');
    expect(host.textContent).toContain('Prime Agent');
    expect(host.textContent).not.toContain('On this Mac');

    // Click Antigravity row
    const buttons = host.querySelectorAll('button');
    const agyButton = Array.from(buttons).find((b) => b.textContent?.includes('Antigravity'));
    await act(async () => {
      agyButton?.click();
    });
    expect(onOpen).toHaveBeenCalledWith('s2');
  });

  it('renders visible retryable error state when sources loading fails', async () => {
    mocks.listSources.mockRejectedValueOnce(new Error('Daemon unreachable'));

    await act(async () => {
      root.render(
        <SourcesScreen
          onBack={vi.fn()}
          onOpenSource={vi.fn()}
        />,
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(document.body.textContent).toContain('Could not load memory sources');
    expect(document.body.textContent).toContain('Memory sources are unavailable right now. Try again.');
    expect(document.body.textContent).not.toContain('Daemon unreachable');
    expect(host.textContent).toContain('Memory sources unavailable');
    expect(host.textContent).not.toContain('No memory sources found');

    const retryButton = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.includes('Try again'),
    );
    expect(retryButton).toBeDefined();

    mocks.listSources.mockResolvedValueOnce([]);
    await act(async () => {
      retryButton?.click();
    });
    expect(mocks.listSources).toHaveBeenCalledTimes(2);
  });

  it('renders deliberate empty state when zero sources are found', async () => {
    mocks.listSources.mockResolvedValueOnce([]);

    await act(async () => {
      root.render(
        <SourcesScreen
          onBack={vi.fn()}
          onOpenSource={vi.fn()}
        />,
      );
    });

    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });

    expect(host.textContent).toContain('No memory sources found');
    expect(host.textContent).toContain('No supported coding agents were detected on this Mac.');
    expect(host.textContent).not.toContain('Could not load memory sources');
  });
});

