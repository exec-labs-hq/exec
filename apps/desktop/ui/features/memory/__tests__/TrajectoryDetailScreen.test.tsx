import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrajectoryDetailScreen } from '../screens/TrajectoryDetailScreen.js';

const mocks = vi.hoisted(() => ({ getTrajectory: vi.fn() }));

vi.mock('../api/client.js', () => ({ getTrajectory: mocks.getTrajectory }));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.getTrajectory.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('TrajectoryDetailScreen', () => {
  it('shows a completed judgement and starts processing on request', async () => {
    mocks.getTrajectory.mockResolvedValue({
      trajectory: {
        id: 't1', harness_id: 'codex', native_session_id: 's1', project_id: 'p1', started_at: 1_710_000_000,
        outcome: 'success', coverage: 'complete', title: 'Fix install', visible_event_count: 1, judged_at: 1_710_000_000,
        judgement: { gate_reason: { kind: 'task_not_succeeded' }, reusable: 0.1, evidence: 0.8 },
      },
      events: [],
    });
    const onProcess = vi.fn().mockResolvedValue(undefined);

    await act(async () => {
      root.render(<TrajectoryDetailScreen trajectoryId="t1" onBack={vi.fn()} onProcess={onProcess} />);
      await Promise.resolve();
    });

    expect(host.textContent).toContain('Judged');
    expect(host.textContent).toContain("The task didn't finish.");
    const process = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Process now');
    await act(async () => process?.click());
    expect(onProcess).toHaveBeenCalledWith('t1');
    expect(host.textContent).not.toContain('Save as memory');
  });
});
