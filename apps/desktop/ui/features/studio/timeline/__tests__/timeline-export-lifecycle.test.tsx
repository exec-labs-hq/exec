import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ipc = vi.hoisted(() => ({
  events: new Map<string, Set<(ev: unknown) => void>>(),
  estimate: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
  status: vi.fn(),
  reveal: vi.fn(),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (event: string, cb: (ev: unknown) => void) => {
    const subs = ipc.events.get(event) ?? new Set();
    subs.add(cb);
    ipc.events.set(event, subs);
    return () => { subs.delete(cb); };
  }),
}));

vi.mock('../../../../platform/tauri/studio/export.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../platform/tauri/studio/export.js')>();
  return {
    ...actual,
    studioExportEstimate: ipc.estimate,
    studioExportStart: ipc.start,
    studioExportCancel: ipc.cancel,
    studioExportStatus: ipc.status,
    studioExportReveal: ipc.reveal,
  };
});

class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
vi.stubGlobal('ResizeObserver', FakeResizeObserver);

import { CanvasChrome } from '../../components/chrome/CanvasChrome.js';
import { createWorkspaceOwner } from '../../runtime/workspace-owner.js';
import { resetExportActivityForTests, trackProjectExportStart } from '../../runtime/useExportActivity.js';
import ExportPanel from '../components/export/ExportPanel.js';
import { createChromeFixture, fakeSession, tab as baseTab, workspace, type ChromeFixture } from '../../__tests__/support/chrome-fixture.js';

const PROJECT_ID = 'cp_11111111-2222-3333-4444-555555555555';
const HANDLE = 'a'.repeat(64);
const HASH = '1'.repeat(64);

const TIMELINE: Timeline = {
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 'v1', kind: 'video', name: 'Video', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [{
    id: 'c1', type: 'media', mediaKind: 'video', track: 'v1', start: 0, dur: 180,
    inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    src: { hash: 'b'.repeat(40), ext: 'mp4', durationMs: 6000, w: 1920, h: 1080 },
  }],
};

const emit = (name: string, payload: unknown) => {
  for (const cb of [...(ipc.events.get(name) ?? [])]) cb(payload);
};

describe('SL16 Export lifecycle: background CanvasChrome capture, status reconciliation, retirement wipe, and early agent runs', () => {
  let host: HTMLDivElement;
  let root: Root;
  let chromeFx: ChromeFixture | null = null;

  const renderWithChrome = (fx: ChromeFixture, extra?: ReactNode) => {
    const Provider = workspace({ session: fakeSession().session });
    return (
      <Provider>
        <CanvasChrome
          tab={{ ...baseTab, projectId: PROJECT_ID }}
          view={fx.view}
          input={null}
          bottomInset={0}
          hidden={false}
          showRulers={false}
          presetsOpen={false}
          contextMenu={null}
          onDismissContextMenu={() => {}}
          panels={{ left: false, inspector: false, focus: 'inspector' }}
          onTogglePanel={() => {}}
          onToggleChrome={() => {}}
          onToggleRulers={() => {}}
          onOpenPresets={() => {}}
          onDismissPresets={() => {}}
          onCreatePreset={() => {}}
          onImport={async () => {}}
          onCopySelection={async () => {}}
          onPasteAt={async () => {}}
          onSettle={async () => {}}
          timelineOpen={false}
          onClose={() => {}}
          onObstaclesChange={() => {}}
        />
        {extra}
      </Provider>
    );
  };

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    ipc.events.clear();
    ipc.estimate.mockReset().mockResolvedValue({ estSeconds: 60, estPeakMb: 400, motionSeconds: 0, bytes: 5_000_000 });
    ipc.start.mockReset().mockResolvedValue({ jobId: 'exp_bg_1' });
    ipc.cancel.mockReset().mockResolvedValue({});
    ipc.status.mockReset().mockResolvedValue({ state: 'preparing', pct: 0 });
    ipc.reveal.mockReset().mockResolvedValue({});
    resetExportActivityForTests();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    await chromeFx?.dispose();
    chromeFx = null;
  });

  it('retains studio://export in CanvasChrome while ActivityPanel and DockShell are closed, and releases all listeners on close', async () => {
    chromeFx = createChromeFixture();
    await act(async () => root.render(renderWithChrome(chromeFx!)));

    await act(async () => {
      emit('studio://export', { jobId: 'exp_agent_1', projectId: PROJECT_ID, state: 'capturing', pct: 45 });
      emit('studio://export', {
        jobId: 'exp_agent_1',
        projectId: PROJECT_ID,
        state: 'done',
        pct: 100,
        output: {
          handle: HANDLE,
          projectId: PROJECT_ID,
          fileName: 'agent-cut-20261120.mp4',
          bytes: 6_200_000,
          durationMs: 6000,
          planHash: HASH,
        },
      });
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Activity panel"]')!.click();
    });
    expect(host.textContent).toContain('agent-cut-20261120.mp4');
    expect(host.textContent).not.toContain('No active exports or generations.');

    await act(async () => root.unmount());
    expect(ipc.events.get('studio://export')?.size ?? 0).toBe(0);
    expect(ipc.events.get('studio://run')?.size ?? 0).toBe(0);
    expect(ipc.events.get('studio://retired')?.size ?? 0).toBe(0);
  });

  it('reconciles stale non-terminal jobs via studioExportStatus on reopen and wipes state on both live and unmounted studio://retired', async () => {
    trackProjectExportStart(PROJECT_ID, 'exp_reopen_1', HASH);
    ipc.status.mockResolvedValueOnce({
      state: 'done',
      pct: 100,
      output: {
        handle: HANDLE,
        projectId: PROJECT_ID,
        fileName: 'reopened-cut.mp4',
        bytes: 7_000_000,
        durationMs: 6000,
        planHash: HASH,
      },
    });

    await act(async () => {
      root.render(
        <ExportPanel projectId={PROJECT_ID} clientId="client-1" projectTitle="Cut" timeline={TIMELINE} planHash={HASH} onClose={() => {}} />,
      );
    });
    expect(ipc.status).toHaveBeenCalledWith({ job_id: 'exp_reopen_1' });
    expect(host.textContent).toContain('Export ready');
    expect(host.textContent).toContain('reopened-cut.mp4');

    // 1) Live standalone studio://retired wipes active state immediately
    await act(async () => emit('studio://retired', {}));
    expect(host.textContent).not.toContain('reopened-cut.mp4');
    expect(host.querySelector('[data-testid="export-submit"]')).not.toBeNull();

    // 2) Unmounted workspace-owner studio://retired wipes stored state across account switch
    await act(async () => trackProjectExportStart(PROJECT_ID, 'exp_acct_a', HASH));
    await act(async () => root.unmount());
    root = createRoot(host);
    const owner = createWorkspaceOwner({
      lifetimeKey: 'acct-a/thread-1',
      createSession: () => fakeSession().session as never,
      getTabs: () => [],
      onTabChange: () => {},
      installFonts: () => () => {},
    });
    const unmountOwner = owner.mount();
    await owner.ready;
    await act(async () => emit('studio://retired', {}));
    unmountOwner();

    await act(async () => {
      root.render(
        <ExportPanel projectId={PROJECT_ID} clientId="client-2" projectTitle="Fresh" timeline={TIMELINE} planHash={HASH} onClose={() => {}} />,
      );
    });
    expect(ipc.status).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="export-submit"]')).not.toBeNull();
  });

  it('disables Export when studio://run started before ExportPanel was opened', async () => {
    chromeFx = createChromeFixture();
    await act(async () => root.render(renderWithChrome(chromeFx!)));
    await act(async () => emit('studio://run', { projectId: PROJECT_ID, runId: 'run_early_1', phase: 'running' }));

    await act(async () => {
      root.render(
        renderWithChrome(
          chromeFx!,
          <ExportPanel projectId={PROJECT_ID} clientId="client-1" projectTitle="Cut" timeline={TIMELINE} planHash={HASH} onClose={() => {}} />,
        ),
      );
    });
    expect(host.textContent).toContain('The agent is still editing the timeline.');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.disabled).toBe(true);

    await act(async () => emit('studio://run', { projectId: PROJECT_ID, runId: 'run_early_1', phase: 'completed' }));
    expect(host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.disabled).toBe(false);
  });
});
