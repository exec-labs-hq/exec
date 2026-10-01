import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useProcessing } from '../runtime/useProcessing.js';
import type { ProcessingStatus } from '../model/processing.js';

const mocks = vi.hoisted(() => ({
  getProcessingStatus: vi.fn(),
  retryProcessing: vi.fn(),
  dismissProcessing: vi.fn(),
  processTrajectory: vi.fn(),
}));

vi.mock('../api/client.js', () => mocks);

let host: HTMLDivElement;
let root: Root;

const active: ProcessingStatus = {
  items: [],
  recent: [],
  counts: { running: 0, queued: 1, blocked: 0, failed: 0 },
  backlog_remaining: 0,
  writer: null,
  lessons_today: null,
};

const idle: ProcessingStatus = {
  ...active,
  counts: { running: 0, queued: 0, blocked: 0, failed: 0 },
};

function Probe({ isOpen, enabled }: { isOpen: boolean; enabled: boolean }): React.JSX.Element {
  const processing = useProcessing({ projectId: 'project_a', isOpen, enabled });
  return <output>{processing.status?.counts.queued ?? 0}</output>;
}

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.getProcessingStatus.mockReset().mockResolvedValue(active);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe('useProcessing', () => {
  it('does not overlap polls when a processing-status request is slow', async () => {
    let resolveSlow: (status: ProcessingStatus) => void = () => {};
    const slow = new Promise<ProcessingStatus>((resolve) => { resolveSlow = resolve; });
    mocks.getProcessingStatus.mockReset()
      .mockResolvedValueOnce(active)
      .mockReturnValueOnce(slow)
      .mockResolvedValue(active);

    await act(async () => {
      root.render(<Probe enabled isOpen />);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(2);

    await act(async () => { resolveSlow(active); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(3);
  });

  it('discovers new work after an idle status without reopening the page', async () => {
    mocks.getProcessingStatus.mockReset()
      .mockResolvedValueOnce(idle)
      .mockResolvedValue(active);

    await act(async () => {
      root.render(<Probe enabled isOpen={false} />);
      await Promise.resolve();
    });
    expect(host.textContent).toBe('0');
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(2);
    expect(host.textContent).toBe('1');
  });

  it('polls every 10 seconds with work, then every 2 seconds when Processing is open', async () => {
    await act(async () => {
      root.render(<Probe enabled isOpen={false} />);
      await Promise.resolve();
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(2);

    await act(async () => {
      root.render(<Probe enabled isOpen />);
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(mocks.getProcessingStatus).toHaveBeenCalledTimes(3);
  });

  it('does not query or poll while no Processing surface is mounted', async () => {
    await act(async () => {
      root.render(<Probe enabled={false} isOpen={false} />);
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(mocks.getProcessingStatus).not.toHaveBeenCalled();
  });
});
