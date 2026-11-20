import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioMediaCatalog, StudioMediaModel } from '../../../platform/tauri/studio/media-models.js';
import { CanvasGenerateOptions } from '../composer/components/CanvasGenerateOptions.js';
import { CanvasMediaModelMenu } from '../composer/components/CanvasMediaModelMenu.js';

const MUSIC_PRO: StudioMediaModel = {
  ref: 'openrouter:google/lyria-3-pro-preview',
  name: 'Lyria 3 Pro',
  maker: 'google',
  kind: 'music',
  featured: true,
  rank: 1,
  blurb: 'Full-length instrumental or vocal music',
  modes: [],
  maxRefs: 0,
  params: {
    length_s: { type: 'range', values: [], default: '60', min: 5, max: 180 },
    instrumental: { type: 'boolean', values: [], default: 'true' },
  },
  priceByResolution: {},
  priceEstimate: 'estimated',
  rateUsd: '0.08',
  rateUnit: 'request',
};

const MUSIC_CLIP: StudioMediaModel = {
  ...MUSIC_PRO,
  ref: 'openrouter:google/lyria-3-clip-preview',
  name: 'Lyria 3 Clip',
  rank: 2,
  params: {
    length_s: { type: 'range', values: [], default: '30', min: 30, max: 30 },
    instrumental: { type: 'boolean', values: [], default: 'true' },
  },
  rateUsd: '0.04',
};

const VOICE_MODEL: StudioMediaModel = {
  ref: 'openrouter:google/gemini-3.8-flash-tts',
  name: 'Gemini Flash TTS',
  maker: 'google',
  kind: 'voice',
  featured: true,
  rank: 1,
  blurb: 'Natural voiceover synthesis',
  modes: [],
  maxRefs: 3,
  params: {
    voice: { type: 'enum', values: ['Kore', 'Puck', 'Aoede'], default: 'Kore' },
    speed: { type: 'range', values: [], default: '1', min: 0.5, max: 2 },
  },
  priceByResolution: {},
  priceEstimate: 'estimated',
};

const SFX_MODEL: StudioMediaModel = {
  ...MUSIC_CLIP,
  kind: 'sfx',
  experimental: true,
  blurb: 'Short sound effects (experimental)',
};

const CATALOGS: Record<'music' | 'voice' | 'sfx', StudioMediaCatalog> = {
  music: { updatedAt: '2026-11-20T00:00:00Z', defaultRef: MUSIC_PRO.ref, models: [MUSIC_PRO, MUSIC_CLIP] },
  voice: { updatedAt: '2026-11-20T00:00:00Z', defaultRef: VOICE_MODEL.ref, models: [VOICE_MODEL] },
  sfx: { updatedAt: '2026-11-20T00:00:00Z', defaultRef: SFX_MODEL.ref, models: [SFX_MODEL] },
};

describe('CanvasGenerateOptions and CanvasMediaModelMenu (SL10)', () => {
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

  it('renders enum, range, fixed-range, and boolean option chips from catalog with leading Auto', async () => {
    const onChange = vi.fn();
    await act(async () => {
      root.render(
        <CanvasGenerateOptions
          model={VOICE_MODEL}
          chips={{}}
          savedParams={{}}
          onChangeChip={onChange}
        />,
      );
    });

    const voiceBtn = [...host.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.toLowerCase().includes('voice'),
    )!;
    expect(voiceBtn).toBeDefined();
    await act(async () => voiceBtn.click());

    const options = [...host.querySelectorAll('[role="option"]')];
    expect(options[0]?.textContent).toContain('Auto');
    const puck = options.find((el) => el.textContent === 'Puck') as HTMLElement;
    await act(async () => puck.click());
    expect(onChange).toHaveBeenCalledWith('voice', 'Puck');

    await act(async () => {
      root.render(
        <CanvasGenerateOptions
          model={MUSIC_CLIP}
          chips={{ instrumental: true }}
          savedParams={{}}
          onChangeChip={onChange}
        />,
      );
    });
    expect(host.textContent).toContain('30s');
    const instBtn = [...host.querySelectorAll('button')].find((b) =>
      b.textContent?.toLowerCase().includes('instrumental'),
    )!;
    await act(async () => instBtn.click());
    expect(onChange).toHaveBeenCalled();
  });

  it('switches Audio kinds (Music, Voice script, experimental SFX) and triggers audio generation', async () => {
    const onGenerateAudio = vi.fn().mockResolvedValue(true);
    await act(async () => {
      root.render(
        <CanvasMediaModelMenu
          initialTab="audio"
          imageState={null}
          audioCatalogs={CATALOGS}
          selectedAudioModels={{
            music: MUSIC_PRO.ref,
            voice: VOICE_MODEL.ref,
            sfx: SFX_MODEL.ref,
          }}
          audioChips={{ music: {}, voice: {}, sfx: {} }}
          savedAudio={{
            music: { model: null, params: {} },
            voice: { model: null, params: {} },
            sfx: { model: null, params: {} },
          }}
          onPickAudioModel={vi.fn()}
          onChangeAudioChip={vi.fn()}
          onSetAudioDefault={vi.fn().mockResolvedValue(true)}
          onGenerateAudio={onGenerateAudio}
          onClose={vi.fn()}
        />,
      );
    });

    const musicInput = host.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        musicInput,
        'Warm lo-fi Rhodes beat, 92 BPM',
      );
      musicInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const genMusicBtn = [...host.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.toLowerCase().includes('generate music'),
    )!;
    await act(async () => genMusicBtn.click());
    expect(onGenerateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'music',
        prompt: 'Warm lo-fi Rhodes beat, 92 BPM',
        model: MUSIC_PRO.ref,
      }),
    );

    const voiceTab = [...host.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent?.toLowerCase().includes('voice'),
    ) as HTMLElement;
    await act(async () => voiceTab.click());

    const scriptInput = host.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        scriptInput,
        'Introducing Exec Canvas Video.',
      );
      scriptInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const genVoiceBtn = [...host.querySelectorAll('button')].find((b) =>
      b.getAttribute('aria-label')?.toLowerCase().includes('generate voice'),
    )!;
    await act(async () => genVoiceBtn.click());
    expect(onGenerateAudio).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'voice',
        text: 'Introducing Exec Canvas Video.',
        model: VOICE_MODEL.ref,
      }),
    );

    const sfxTab = [...host.querySelectorAll('[role="tab"]')].find((b) =>
      b.textContent?.toLowerCase().includes('sfx'),
    ) as HTMLElement;
    await act(async () => sfxTab.click());
    expect(host.textContent?.toLowerCase()).toContain('experimental');
  });
});
