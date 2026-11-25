import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Timeline } from 'exec-video/model';
import { onToastDispatchedForTest } from '../../../../components/toast.js';
import type { StudioMediaModel } from '../../../../platform/tauri/studio/media-models.js';
import { CanvasAudioModelTab } from '../../composer/components/CanvasAudioModelTab.js';
import { CanvasAudioSettings } from '../../composer/components/CanvasAudioSettings.js';
import { setProjectActivity } from '../../runtime/export-activity-bus.js';
import { resetExportActivityForTests } from '../../runtime/useExportActivity.js';
import { ExportButton } from '../components/export/ExportButton.js';
import ExportPanel from '../components/export/ExportPanel.js';

const exportMocks = vi.hoisted(() => ({
  estimate: vi.fn(async () => ({ estSeconds: 5, estPeakMb: 120, motionSeconds: 0, bytes: 1_000_000 })),
  start: vi.fn(async () => ({ jobId: 'exp_toast_1' })),
  cancel: vi.fn(async () => {}),
  reveal: vi.fn(async () => {}),
  status: vi.fn(async () => ({ state: 'idle' as const, pct: 0 })),
}));

vi.mock('../../../../platform/tauri/studio/export.js', () => ({
  studioExportEstimate: exportMocks.estimate,
  studioExportStart: exportMocks.start,
  studioExportCancel: exportMocks.cancel,
  studioExportReveal: exportMocks.reveal,
  studioExportStatus: exportMocks.status,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: vi.fn(async () => () => {}) }));
vi.mock('../../../../platform/tauri/projects/picker.js', () => ({ pickFolder: vi.fn(async () => null) }));

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const EMPTY_TIMELINE: Timeline = {
  settings: { width: 1920, height: 1080, fps: 30 },
  tracks: [{ id: 't1', kind: 'motion', name: 'Scenes', order: 0, muted: false, locked: false, gainDb: 0 }],
  clips: [{
    id: 'm1', type: 'motion', track: 't1', start: 0, dur: 60, blockId: 'title-kinetic',
    source: { hash: 'a'.repeat(64), ext: 'html', bytes: 128 }, revision: 1,
    params: {}, paramDefs: [], assets: {}, scope: 'full',
  }],
};

const AUDIO_MODEL: StudioMediaModel = {
  ref: 'openrouter:google/lyria',
  name: 'Lyria 2',
  maker: 'Google',
  kind: 'music',
  featured: true,
  rank: 1,
  blurb: 'Studio music',
  modes: ['create'],
  maxRefs: 0,
  params: {},
  priceByResolution: {},
  priceEstimate: 'estimated',
};

describe('Video editor & audio composer Toast-only error handling', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetExportActivityForTests();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    resetExportActivityForTests();
  });

  it('projects audio model catalog & default-save errors to Toast with zero inline role="alert"', async () => {
    const retryCatalog = vi.fn();
    await act(async () => {
      root.render(
        <CanvasAudioModelTab
          audioKind="music"
          onAudioKindChange={() => {}}
          audioCatalogs={{ music: null }}
          audioCatalogRetries={{ music: retryCatalog }}
          selectedAudioModels={{ music: null, voice: null, sfx: null }}
          audioChips={{ music: {}, voice: {}, sfx: {} }}
          savedAudio={{ music: { model: null, params: {} }, voice: { model: null, params: {} }, sfx: { model: null, params: {} } }}
          onPickAudioModel={() => {}}
          onChangeAudioChip={() => {}}
          onSetAudioDefault={async () => false}
          onGenerateAudio={async () => false}
          onClose={() => {}}
        />,
      );
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain('Audio models unavailable.');
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load audio models");
    const tryAgain = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!;
    await act(async () => tryAgain.click());
    expect(retryCatalog).toHaveBeenCalledOnce();

    await act(async () => {
      root.render(
        <CanvasAudioSettings
          models={[AUDIO_MODEL]}
          model={AUDIO_MODEL}
          chips={{}}
          saved={{ model: null, params: {} }}
          onPickModel={() => {}}
          onChangeChip={() => {}}
          onSetDefault={async () => false}
        />,
      );
    });
    const saveDefault = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use as default model')!;
    await act(async () => saveDefault.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't save the default. Try again.");
  });

  it('surfaces a Toast when a background video export fails while the Export popover is closed', async () => {
    await act(async () => {
      root.render(
        <ExportButton projectId="cp_bg_exp" clientId="c1" timeline={EMPTY_TIMELINE} planHash="hash_1" />,
      );
    });
    await act(async () => {
      setProjectActivity('cp_bg_exp', {
        jobId: 'exp_bg_1',
        projectId: 'cp_bg_exp',
        state: 'failed',
        pct: 40,
        startedPlanHash: 'hash_1',
        seen: false,
        error: { code: 'disk_full', message: 'No space left on device' },
      });
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    const toast = document.body.querySelector('[role="alert"]');
    expect(toast?.textContent).toContain('Not enough free space to save the video.');
    const retryBtn = [...document.body.querySelectorAll<HTMLButtonElement>('[data-exec-toast] button')]
      .find((b) => b.textContent === 'Try again')!;
    await act(async () => retryBtn.click());
    expect(host.querySelector('button[aria-label="Export video"]')?.getAttribute('aria-expanded')).toBe('true');
  });

  it('dispatches showErrorToast without setting Copied when Copy details fails', async () => {
    const dispatched: string[] = [];
    const off = onToastDispatchedForTest((t) => dispatched.push(t.body));
    const origClipboard = navigator.clipboard;
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: vi.fn(async () => { throw new Error('denied'); }) },
      configurable: true,
    });
    try {
      await act(async () => {
        root.render(
          <ExportPanel
            projectId="cp_exp_copy"
            clientId="c1"
            projectTitle="Promo"
            timeline={EMPTY_TIMELINE}
            planHash="hash_1"
            onClose={() => {}}
            overrideActivity={{
              state: 'failed',
              pct: 20,
              startedPlanHash: 'hash_1',
              error: { code: 'encoder_failed', message: 'failed', stderrTail: 'frame 12 failed' },
            }}
          />,
        );
      });
      const copyBtn = host.querySelector<HTMLButtonElement>('[data-testid="export-copy-details"]')!;
      await act(async () => copyBtn.click());
      expect(copyBtn.textContent).toContain('Copy details');
      expect(dispatched).toContain("Couldn't copy export details. Try again.");
    } finally {
      Object.defineProperty(navigator, 'clipboard', { value: origClipboard, configurable: true });
      off();
    }
  });
});
