import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';
import type { StudioExportEvent } from '../../../../platform/tauri/studio/export.js';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ipc = vi.hoisted(() => ({
  listeners: new Map<string, (ev: unknown) => void>(),
  estimate: vi.fn(),
  start: vi.fn(),
  cancel: vi.fn(),
  status: vi.fn(),
  reveal: vi.fn(),
  pickFolder: vi.fn(),
}));

vi.mock('../../../../platform/tauri/events.js', () => ({
  on: vi.fn(async (event: string, cb: (ev: unknown) => void) => {
    ipc.listeners.set(event, cb);
    return () => { ipc.listeners.delete(event); };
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

vi.mock('../../../../platform/tauri/projects/picker.js', () => ({
  pickFolder: ipc.pickFolder,
}));

import { ExportButton } from '../components/export/ExportButton.js';
import ExportPanel from '../components/export/ExportPanel.js';
import { resetExportActivityForTests } from '../../runtime/useExportActivity.js';

const PROJECT_ID = 'cp_11111111-2222-3333-4444-555555555555';
const HANDLE = 'a'.repeat(64);

function makeTimeline(overrides: Partial<Timeline> = {}): Timeline {
  return {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'v1', kind: 'video', name: 'Video', order: 0, muted: false, locked: false, gainDb: 0 }],
    clips: [{
      id: 'c1', type: 'media', mediaKind: 'video', track: 'v1', start: 0, dur: 180,
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
      src: { hash: 'b'.repeat(40), ext: 'mp4', durationMs: 6000, w: 1920, h: 1080 },
    }],
    ...overrides,
  };
}

describe('SL16 Export UI: ExportButton, ExportPanel, ExportProgress, and ExportViewer', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    ipc.listeners.clear();
    ipc.estimate.mockReset().mockResolvedValue({ estSeconds: 120, estPeakMb: 550, motionSeconds: 6, bytes: 12_000_000 });
    ipc.start.mockReset().mockResolvedValue({ jobId: 'exp_job1' });
    ipc.cancel.mockReset().mockResolvedValue({});
    ipc.reveal.mockReset().mockResolvedValue({});
    ipc.pickFolder.mockReset().mockResolvedValue('/Users/test/Movies');
    resetExportActivityForTests();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('shows Size (4K gated on >=4K project), read-only FPS, Quality, Name, Folder, estimate line, and starts export', async () => {
    const timeline1080 = makeTimeline();
    await act(async () => {
      root.render(
        <ExportPanel
          projectId={PROJECT_ID}
          clientId="client-1"
          projectTitle="Launch Reel"
          timeline={timeline1080}
          planHash={'1'.repeat(64)}
          onClose={() => {}}
        />,
      );
    });
    expect(host.textContent).toContain('30 fps');
    expect(host.textContent).toContain('About 2 min. Includes 6 s of motion graphics.');
    const sizeLabels1080 = [...host.querySelectorAll('[data-testid="export-size-option"]')].map((el) => el.textContent);
    expect(sizeLabels1080).toEqual(['Project size', '1080p']);

    const timeline4k = makeTimeline({ settings: { width: 3840, height: 2160, fps: 60 } });
    await act(async () => {
      root.render(
        <ExportPanel
          projectId={PROJECT_ID}
          clientId="client-1"
          projectTitle="Launch Reel"
          timeline={timeline4k}
          planHash={'1'.repeat(64)}
          onClose={() => {}}
        />,
      );
    });
    const sizeLabels4k = [...host.querySelectorAll('[data-testid="export-size-option"]')].map((el) => el.textContent);
    expect(sizeLabels4k).toEqual(['Project size', '1080p', '4K']);
    expect(host.textContent).toContain('60 fps');

    const outputSize = (value: string) => host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;
    await act(async () => outputSize('1080p').click());
    await act(async () => outputSize('draft').click());
    expect(outputSize('1080p').closest('fieldset')?.disabled).toBe(true);
    expect(outputSize('1080p').checked).toBe(false);
    await act(async () => outputSize('standard').click());
    expect(outputSize('1080p').closest('fieldset')?.disabled).toBe(false);
    expect(outputSize('1080p').checked).toBe(true);
    await act(async () => outputSize('project').click());

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="export-choose-folder"]')!.click();
    });
    expect(ipc.pickFolder).toHaveBeenCalledOnce();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.click();
    });
    expect(ipc.start).toHaveBeenCalledWith(expect.objectContaining({
      project_id: PROJECT_ID,
      client_id: 'client-1',
      size: 'project',
      fps: 60,
      quality: 'standard',
      folder: '/Users/test/Movies',
    }));
  });

  it('disables Export with copy when agent holds a run lease or pending clips exist, offering Export without pending clips', async () => {
    const timelinePending = makeTimeline({
      clips: [{
        id: 'c_pend', type: 'media', mediaKind: 'video', track: 'v1', start: 0, dur: 90,
        inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
        src: null, pending: 'gen_pending_1',
      }],
    });

    await act(async () => {
      root.render(
        <ExportPanel
          projectId={PROJECT_ID}
          clientId="client-1"
          projectTitle="Demo"
          timeline={timelinePending}
          planHash={'2'.repeat(64)}
          agentBusy={true}
          onClose={() => {}}
        />,
      );
    });
    expect(host.textContent).toContain('The agent is still editing the timeline.');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.disabled).toBe(true);

    await act(async () => {
      root.render(
        <ExportPanel
          projectId={PROJECT_ID}
          clientId="client-1"
          projectTitle="Demo"
          timeline={timelinePending}
          planHash={'2'.repeat(64)}
          agentBusy={false}
          onClose={() => {}}
        />,
      );
    });
    expect(host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.disabled).toBe(true);
    const skipPendingBtn = host.querySelector<HTMLButtonElement>('[data-testid="export-without-pending"]')!;
    expect(skipPendingBtn.textContent).toContain('Export without pending clips');
    await act(async () => { skipPendingBtn.click(); });
    expect(host.textContent).toContain('black gaps');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.disabled).toBe(false);
  });

  it('replaces form with progress, cancels, shows earlier-version notice on planHash change, and copies failure details', async () => {
    const initialHash = '3'.repeat(64);
    await act(async () => {
      root.render(
        <div>
          <ExportButton
            projectId={PROJECT_ID}
            clientId="client-1"
            projectTitle="Product Cut"
            timeline={makeTimeline()}
            planHash={initialHash}
          />
        </div>,
      );
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>('button[aria-label="Export video"]')!.click();
    });
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="export-submit"]')!.click();
    });

    const emitExport = (ev: StudioExportEvent) => ipc.listeners.get('studio://export')?.(ev);

    await act(async () => {
      emitExport({ jobId: 'exp_job1', projectId: PROJECT_ID, state: 'capturing', pct: 28 });
    });
    expect(document.body.textContent).toContain('Rendering graphics');

    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="export-cancel"]')!.click();
    });
    expect(ipc.cancel).toHaveBeenCalledWith({ job_id: 'exp_job1' });

    // The encoder plan hash includes export settings and never equals the timeline hash.
    await act(async () => {
      emitExport({
        jobId: 'exp_job1',
        projectId: PROJECT_ID,
        state: 'done',
        pct: 100,
        output: {
          handle: HANDLE,
          projectId: PROJECT_ID,
          fileName: 'product-cut-20261120.mp4',
          bytes: 8_400_000,
          durationMs: 6000,
          planHash: '5'.repeat(64),
        },
      });
    });
    expect(document.body.textContent).toContain('Export ready');
    expect(document.body.textContent).not.toContain('This export is of an earlier version.');

    // The finished file becomes earlier only after the project timeline changes.
    const newerHash = '4'.repeat(64);
    await act(async () => {
      root.render(
        <div>
          <ExportButton
            projectId={PROJECT_ID}
            clientId="client-1"
            projectTitle="Product Cut"
            timeline={makeTimeline()}
            planHash={newerHash}
          />
        </div>,
      );
    });
    expect(document.body.textContent).toContain('This export is of an earlier version.');
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="export-reveal"]')!.click();
    });
    expect(ipc.reveal).toHaveBeenCalledWith({ job_id: 'exp_job1' });

    // Failure state with Copy details
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () => {
      emitExport({
        jobId: 'exp_job1',
        projectId: PROJECT_ID,
        state: 'failed',
        pct: 40,
        error: {
          code: 'not_enough_memory',
          message: 'Not enough free memory to export. Close other apps and try again.',
          stderrTail: 'Pressure critical at frame 54',
        },
      });
    });
    expect(document.body.textContent).toContain('Not enough free memory to export. Close other apps and try again.');
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('[data-testid="export-copy-details"]')!.click();
    });
    expect(writeText).toHaveBeenCalledWith('Pressure critical at frame 54');
  });
});
