import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SourceDetailScreen } from '../screens/SourceDetailScreen.js';
import type { SourceDescriptor, SourceMcpConfigResult } from '../model/types.js';

const mockBaseSource: SourceDescriptor = {
  id: 'src_antigravity',
  harness_id: 'antigravity',
  display_name: 'Antigravity',
  enabled: true,
  content_level: 'tools_and_output',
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
  discovered_count: 10,
  imported_count: 5,
  stored_bytes: 1024,
  last_checked_at: Math.floor(Date.now() / 1000) - 300,
};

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

describe('SourceDetailScreen MCP configuration', () => {
  it('does not offer MCP setup when can_configure_mcp is false', async () => {
    const source: SourceDescriptor = {
      ...mockBaseSource,
      capabilities: { ...mockBaseSource.capabilities, can_configure_mcp: false },
    };
    await act(async () => {
      root.render(
        <SourceDetailScreen
          source={source}
          onBack={vi.fn()}
          onToggleEnabled={vi.fn()}
          onContentLevelChange={vi.fn()}
          onSyncSource={vi.fn()}
          onPurgeData={vi.fn()}
          onSetupMcp={vi.fn()}
        />
      );
    });

    expect(host.textContent).not.toContain('Connection to agents');
    expect(host.textContent).not.toContain('Memory tools');
  });

  it('offers MCP setup and updates to configured when confirmed', async () => {
    const setupMcp = vi.fn().mockResolvedValue({
      status: 'configured',
      source_id: 'src_antigravity',
      details: 'Configured least-privilege permissions for 3 Exec memory tool(s)',
    } as SourceMcpConfigResult);

    await act(async () => {
      root.render(
        <SourceDetailScreen
          source={mockBaseSource}
          onBack={vi.fn()}
          onToggleEnabled={vi.fn()}
          onContentLevelChange={vi.fn()}
          onSyncSource={vi.fn()}
          onPurgeData={vi.fn()}
          onSetupMcp={setupMcp}
        />
      );
    });

    expect(host.textContent).toContain('Connection to agents');
    expect(host.textContent).toContain('Memory tools');

    // Click "Set up"
    const setupButton = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Set up'
    );
    expect(setupButton).toBeDefined();

    await act(async () => {
      setupButton!.click();
    });

    expect(document.body.textContent).toContain('Set up memory tools for Antigravity');
    expect(document.body.textContent).toContain('No other tools or permissions change.');
    expect(document.body.textContent).toContain('memory_overview, memory_retrieve, and memory_remember');
    for (const retired of ['memory_search', 'memory_get', 'memory_feedback', 'trajectory_outcome']) {
      expect(document.body.textContent).not.toContain(retired);
    }

    // Click "Configure tools"
    const confirmButton = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Configure tools'
    );
    expect(confirmButton).toBeDefined();

    await act(async () => {
      confirmButton!.click();
    });

    expect(setupMcp).toHaveBeenCalledWith('src_antigravity');
    expect(host.textContent).toContain('Configured');
    expect(host.textContent).toContain('without asking each time');
  });

  it('displays guidance when approval is needed', async () => {
    const setupMcp = vi.fn().mockResolvedValue({
      status: 'needs_user_approval',
      source_id: 'src_antigravity',
      guidance: 'Run agy interactively to approve permissions.',
    } as SourceMcpConfigResult);

    await act(async () => {
      root.render(
        <SourceDetailScreen
          source={mockBaseSource}
          onBack={vi.fn()}
          onToggleEnabled={vi.fn()}
          onContentLevelChange={vi.fn()}
          onSyncSource={vi.fn()}
          onPurgeData={vi.fn()}
          onSetupMcp={setupMcp}
        />
      );
    });

    const setupButton = Array.from(host.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Set up'
    );
    await act(async () => {
      setupButton!.click();
    });

    const confirmButton = Array.from(document.body.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Configure tools'
    );
    await act(async () => {
      confirmButton!.click();
    });

    expect(host.textContent).toContain('Action needed');
    expect(host.textContent).toContain('Run agy interactively to approve permissions.');
  });

  it('shows Configured on open when tools are already approved, without a Setup click', async () => {
    const setupMcp = vi.fn();
    renderSource({ ...mockBaseSource, mcp_tools: { state: 'configured' } }, setupMcp);

    expect(host.textContent).toContain('Configured');
    expect(buttonWithText('Set up')).toBeUndefined();
    expect(setupMcp).not.toHaveBeenCalled();
  });

  it('offers an update when only some tools are approved', async () => {
    renderSource({ ...mockBaseSource, mcp_tools: { state: 'partial', missing_tools: ['memory_remember'] } }, vi.fn());

    expect(host.textContent).toContain('Update available');
    expect(host.textContent).toContain('memory_remember');
    expect(buttonWithText('Update')).toBeDefined();
  });

  it('offers cleanup when retired tool permissions remain', async () => {
    renderSource({ ...mockBaseSource, mcp_tools: { state: 'outdated' } }, vi.fn());
    expect(host.textContent).toContain('Update available');
    expect(host.textContent).toContain('Remove old Exec memory tool permissions');
    expect(host.textContent).not.toContain('0 tools');
    expect(buttonWithText('Update')).toBeDefined();
  });

  it('keeps Set up when no tools are approved', async () => {
    renderSource({ ...mockBaseSource, mcp_tools: { state: 'not_configured' } }, vi.fn());
    expect(buttonWithText('Set up')).toBeDefined();
    expect(host.textContent).not.toContain('Configured');
  });

  it('styles setup as a positive action and data removal as destructive', async () => {
    renderSource({ ...mockBaseSource, mcp_tools: { state: 'not_configured' } }, vi.fn());
    await act(async () => buttonWithText('Set up')!.click());
    const configure = buttonWithText('Configure tools')!;
    expect(configure.className).toContain('bg-primary');
    expect(configure.className).not.toContain('text-danger');
    await act(async () => buttonWithText('Cancel')!.click());

    await act(async () => buttonWithText('Remove')!.click());
    const remove = buttonWithText('Remove data')!;
    expect(remove.className).toContain('text-danger');
  });

  it('labels session and event counts separately', async () => {
    renderSource({ ...mockBaseSource, discovered_count: 240, imported_count: 170212 }, vi.fn());
    expect(host.textContent).toContain('Sessions found');
    expect(host.textContent).toContain('240');
    expect(host.textContent).toContain(`${(170212).toLocaleString()} events`);
    expect(host.textContent).not.toContain('Previous sessions');
  });
});

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((button) => button.textContent?.trim() === text);
}

function renderSource(source: SourceDescriptor, onSetupMcp: (sourceId: string) => Promise<SourceMcpConfigResult | void>): void {
  act(() => {
    root.render(
      <SourceDetailScreen
        source={source}
        onBack={vi.fn()}
        onToggleEnabled={vi.fn()}
        onContentLevelChange={vi.fn()}
        onSyncSource={vi.fn()}
        onPurgeData={vi.fn()}
        onSetupMcp={onSetupMcp}
      />,
    );
  });
}
