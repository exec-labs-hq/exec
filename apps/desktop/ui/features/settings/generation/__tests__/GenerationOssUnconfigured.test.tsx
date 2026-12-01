import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeFinite: vi.fn(),
  listen: vi.fn(),
  imageModels: vi.fn(),
  mediaModels: vi.fn(),
  imageDefault: vi.fn(),
}));

vi.mock('../../../../platform/tauri/client.js', () => ({
  invokeFinite: mocks.invokeFinite,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: mocks.listen,
}));
vi.mock('../../../../platform/tauri/studio/image-models.js', () => ({
  studioImageModels: mocks.imageModels,
}));
vi.mock('../../../../platform/tauri/studio/media-models.js', () => ({
  studioMediaModels: mocks.mediaModels,
}));
vi.mock('../../../../platform/tauri/studio/image-default.js', () => ({
  studioImageDefault: mocks.imageDefault,
  studioImageDefaultSet: vi.fn(),
}));

import { setOssModeForTests } from '../../../../platform/oss/oss-mode.js';
import {
  onOssOpenSettings,
  resetOssProvidersPreviewForTests,
  type OssProvidersStatus,
} from '../../../../platform/oss/oss-providers.js';
import { CanvasAudioModelTab } from '../../../studio/composer/components/CanvasAudioModelTab.js';
import { CanvasImageModelMenu } from '../../../studio/composer/components/CanvasImageModelMenu.js';
import { classifyRetryError } from '../../../studio/runtime/generation-retry-copy.js';
import { GenerationSettingsPage } from '../GenerationSettingsPage.js';

const UNCONFIGURED_STATUS: OssProvidersStatus = {
  ossMode: true,
  gemini: { configured: false, maskedHint: null, source: 'none' },
  openrouter: { configured: false, maskedHint: null, source: 'none' },
};


/** Every aria-labelledby on the page must point at an element that is really rendered. */
function expectLabelTargetsToResolve(scope: ParentNode): void {
  for (const element of scope.querySelectorAll('[aria-labelledby]')) {
    for (const id of element.getAttribute('aria-labelledby')!.split(/\s+/)) {
      expect(scope.querySelector(`[id="${id}"]`), `aria-labelledby="${id}" has no target`).not.toBeNull();
    }
  }
}

describe('OSS unconfigured generation surfaces (Image, Voice, Music, SFX, Captions)', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    Reflect.set(window, '__TAURI_INTERNALS__', {});
    resetOssProvidersPreviewForTests();
    mocks.invokeFinite.mockReset();
    mocks.listen.mockReset().mockResolvedValue(() => undefined);
    mocks.imageModels.mockReset();
    mocks.mediaModels.mockReset();
    mocks.imageDefault.mockReset();
    mocks.invokeFinite.mockImplementation(async (cmd: string) => {
      if (cmd === 'oss_providers_get') return UNCONFIGURED_STATUS;
      throw new Error(`unexpected command ${cmd}`);
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    setOssModeForTests(null);
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it('shows clear OpenRouter key required message across all 5 GenerationSettingsPage tabs without querying catalogs', async () => {
    setOssModeForTests(true);
    const onOpenGeneral = vi.fn();

    await act(async () => {
      root.render(<GenerationSettingsPage onOpenGeneral={onOpenGeneral} />);
    });

    expect(mocks.imageModels).not.toHaveBeenCalled();
    expect(mocks.mediaModels).not.toHaveBeenCalled();
    expect(host.textContent).toContain('Image generation');
    expect(host.textContent).toContain('OpenRouter API key required');
    expect(host.textContent).toContain('Not configured');
    expectLabelTargetsToResolve(host);

    for (const [tabLabel, expectedGroup] of [
      ['Voice', 'Voice generation'],
      ['Music', 'Music generation'],
      ['Sound effects', 'Sound effect generation'],
      ['Captions', 'Caption generation'],
    ] as const) {
      const tab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (el) => el.textContent?.trim() === tabLabel,
      );
      expect(tab).toBeDefined();
      await act(async () => {
        tab?.click();
      });
      expect(host.textContent).toContain(expectedGroup);
      expect(host.textContent).toContain('OpenRouter API key required');
      expectLabelTargetsToResolve(host);
    }
    const voiceTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((el) => el.textContent?.trim() === 'Voice');
    await act(async () => { voiceTab?.click(); });
    expect(host.textContent).toContain('Live voice calls use your Gemini key instead.');

    const configureBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (el) => el.textContent?.includes('Configure in General'),
    );
    expect(configureBtn).toBeDefined();
    await act(async () => {
      configureBtn?.click();
    });
    expect(onOpenGeneral).toHaveBeenCalledTimes(1);
    expect(mocks.imageModels).not.toHaveBeenCalled();
    expect(mocks.mediaModels).not.toHaveBeenCalled();
  });

  it('shows OpenRouter key required and opens General settings in CanvasImageModelMenu and CanvasAudioModelTab', async () => {
    setOssModeForTests(true);
    const openedSections: Array<string | undefined> = [];
    const unlisten = await onOssOpenSettings((payload) => {
      openedSections.push(payload?.section);
    });
    const onCloseImage = vi.fn();
    const onCloseAudio = vi.fn();

    await act(async () => {
      root.render(
        <div>
          <CanvasImageModelMenu
            embedded
            state={{
              catalog: {
                status: 'error',
                catalog: null,
                stale: false,
                unconfigured: true,
                retry: vi.fn(),
              },
              choice: { ref: null, source: 'none' },
              saved: { model: null, params: {} },
              choose: vi.fn(),
              persist: vi.fn().mockResolvedValue(true),
            }}
            onPick={vi.fn()}
            onClose={onCloseImage}
            onSetDefault={vi.fn().mockResolvedValue(true)}
          />
          <CanvasAudioModelTab
            audioKind="voice"
            onAudioKindChange={vi.fn()}
            audioCatalogs={{ music: null, voice: null, sfx: null }}
            audioCatalogUnconfigured={{ music: true, voice: true, sfx: true }}
            selectedAudioModels={{ music: null, voice: null, sfx: null }}
            audioChips={{ music: {}, voice: {}, sfx: {} }}
            savedAudio={{
              music: { model: null, params: {} },
              voice: { model: null, params: {} },
              sfx: { model: null, params: {} },
            }}
            onPickAudioModel={vi.fn()}
            onChangeAudioChip={vi.fn()}
            onSetAudioDefault={vi.fn().mockResolvedValue(true)}
            onGenerateAudio={vi.fn().mockResolvedValue(false)}
            onClose={onCloseAudio}
          />
        </div>,
      );
    });

    expect(host.textContent).toContain('OpenRouter API key required');
    expect(host.textContent).toContain('Voice generation requires an OpenRouter key');

    const openButtons = [...host.querySelectorAll<HTMLButtonElement>('button')].filter(
      (el) => el.textContent?.trim() === 'Open Settings',
    );
    expect(openButtons).toHaveLength(2);

    await act(async () => {
      openButtons[0]?.click();
      openButtons[1]?.click();
    });
    expect(onCloseImage).toHaveBeenCalledTimes(1);
    expect(onCloseAudio).toHaveBeenCalledTimes(1);
    expect(openedSections).toEqual(['general', 'general']);
    unlisten();
  });

  it('maps generation_not_configured in classifyRetryError to clear OpenRouter guidance', () => {
    expect(classifyRetryError({ code: 'generation_not_configured' })).toEqual({
      outcome: 'refused',
      message: 'Add your OpenRouter API key in Settings > General to generate images.',
    });
  });
});
