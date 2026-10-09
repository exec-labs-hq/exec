import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProcessingList } from '../components/ProcessingList.js';
import type { ProcessingStatus } from '../model/processing.js';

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

describe('ProcessingList', () => {
  it('centers the empty Processing state within the Preview tab', async () => {
    await act(async () => root.render(<ProcessingList
      status={{ items: [], recent: [], counts: { running: 0, queued: 0, blocked: 0, failed: 0 } }}
      projects={[]}
      loading={false}
      onRetry={vi.fn()}
      onDismiss={vi.fn()}
      onProcess={vi.fn()}
    />));

    expect(host.querySelector('h3')?.textContent).toBe('Nothing is being processed.');
    expect(host.querySelector('h3')?.parentElement?.className).toContain('justify-center');
  });

  it('offers a retry action when the initial status read fails', async () => {
    const onRetry = vi.fn();
    const onRefresh = vi.fn();
    await act(async () => {
      root.render(
        <ProcessingList
          status={null}
          projects={[]}
          loading={false}
          error="Could not load processing status."
          onRefresh={onRefresh}
          onRetry={onRetry}
          onDismiss={vi.fn()}
          onProcess={vi.fn()}
        />,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Could not load processing status.');
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Retry');
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(onRefresh).toHaveBeenCalledOnce();
    expect(onRetry).not.toHaveBeenCalled();
  });

  it('groups work and wires queue actions to the opaque job and trajectory ids', async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const onProcess = vi.fn();
    const status: ProcessingStatus = {
      counts: { running: 1, queued: 1, blocked: 1, failed: 0 },
      backlog_remaining: 4,
      writer: { harness_id: 'claude_code', model: 'latest' },
      lessons_today: { used: 2, limit: 10 },
      recent: [{ id: 'done', title: 'Finished chat', finished_at: 1, suggested: 1, already_known: false, blocked_by_archive: false, nothing_reusable: false }],
      items: [
        { id: 'running', kind: 'chat', title: 'Build app', state: 'running', stage: 'writing' },
        { id: 'queued', trajectory_id: 'trajectory_1', kind: 'chat', title: 'Add tests', state: 'queued' },
        { id: 'blocked', kind: 'chat', title: 'Release notes', state: 'blocked', blocked_reason: 'writer_unavailable' },
      ],
    };

    await act(async () => {
      root.render(<ProcessingList status={status} projects={[]} projectId={null} loading={false} onRetry={onRetry} onDismiss={onDismiss} onProcess={onProcess} />);
    });

    expect(host.textContent).toContain('Working now');
    expect(host.textContent).toContain('Up next');
    expect(host.textContent).toContain('Needs attention');
    expect(host.textContent).toContain('Writer failed');
    expect(host.textContent).toContain('4 older chats are still being checked.');
    expect(host.textContent).toContain('Lessons are written by Claude Code (latest).');

    const process = Array.from(host.querySelectorAll('button')).find((button) => button.getAttribute('aria-label')?.includes('Process now: Add tests'));
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.getAttribute('aria-label')?.includes('Retry: Release notes'));
    const dismiss = Array.from(host.querySelectorAll('button')).find((button) => button.getAttribute('aria-label')?.includes('Dismiss: Release notes'));
    await act(async () => {
      process?.click();
      retry?.click();
      dismiss?.click();
    });
    expect(onProcess).toHaveBeenCalledWith('trajectory_1');
    expect(onRetry).toHaveBeenCalledWith('blocked');
    expect(onDismiss).toHaveBeenCalledWith('blocked');

    // Both recently finished and active/attention sections render icons
    const finishedRow = host.querySelector('section:last-of-type');
    expect(finishedRow?.querySelector('svg, img')).not.toBeNull();
  });
});
