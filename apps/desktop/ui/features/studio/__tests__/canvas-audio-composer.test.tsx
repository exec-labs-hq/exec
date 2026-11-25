import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StudioMediaCatalog, StudioMediaModel } from '../../../platform/tauri/studio/media-models.js';
import { CanvasGenerateOptions } from '../composer/components/CanvasGenerateOptions.js';
import { CanvasMediaModelMenu, type CanvasMediaModelMenuProps } from '../composer/components/CanvasMediaModelMenu.js';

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

  const renderAudio = (overrides: Partial<CanvasMediaModelMenuProps> = {}) => act(async () => {
    root.render(
      <CanvasMediaModelMenu
        imageState={null}
        audioCatalogs={CATALOGS}
        selectedAudioModels={{ music: MUSIC_PRO.ref, voice: VOICE_MODEL.ref, sfx: SFX_MODEL.ref }}
        audioChips={{ music: {}, voice: {}, sfx: {} }}
        savedAudio={{
          music: { model: null, params: {} },
          voice: { model: null, params: {} },
          sfx: { model: null, params: {} },
        }}
        onPickAudioModel={vi.fn()}
        onChangeAudioChip={vi.fn()}
        onSetAudioDefault={vi.fn().mockResolvedValue(true)}
        onGenerateAudio={vi.fn().mockResolvedValue(true)}
        onClose={vi.fn()}
        {...overrides}
      />,
    );
  });

  const typePrompt = (value: string) => act(async () => {
    const textarea = host.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, value);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });

  it('separates generation from settings and exposes model, options, and defaults on demand', async () => {
    const onPickAudioModel = vi.fn();
    const onSetAudioDefault = vi.fn().mockResolvedValue(true);
    const onChangeAudioChip = vi.fn();
    await renderAudio({ onPickAudioModel, onSetAudioDefault, onChangeAudioChip });

    expect(host.querySelector('[aria-label="Generation options"]')).toBeNull();
    expect(host.textContent).not.toContain('Lyria 3 Pro');
    const settingsButton = host.querySelector<HTMLButtonElement>('button[aria-label="Audio settings"]')!;
    expect(settingsButton.getAttribute('aria-expanded')).toBe('false');
    await act(async () => settingsButton.click());
    expect(settingsButton.getAttribute('aria-expanded')).toBe('true');

    const modelPicker = host.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!;
    expect(modelPicker.value).toBe(MUSIC_PRO.ref);
    await act(async () => {
      modelPicker.value = MUSIC_CLIP.ref;
      modelPicker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onPickAudioModel).toHaveBeenCalledWith('music', MUSIC_CLIP.ref);

    const lengthControl = host.querySelector<HTMLButtonElement>('button[aria-label="Increase Length"]')!;
    await act(async () => lengthControl.click());
    expect(onChangeAudioChip).toHaveBeenCalledWith('music', 'length_s', 65);

    const saveDefault = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Use as default model')!;
    await act(async () => saveDefault.click());
    expect(onSetAudioDefault).toHaveBeenCalledWith('music', MUSIC_PRO);

    await act(async () => host.querySelector<HTMLInputElement>('input[value="voice"]')!.click());
    const voicePicker = host.querySelector<HTMLSelectElement>('select[aria-label="Voice"]')!;
    expect([...voicePicker.options].map((option) => option.text)).toEqual(['Auto', 'Kore', 'Puck', 'Aoede']);
    await act(async () => {
      voicePicker.value = 'Puck';
      voicePicker.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(onChangeAudioChip).toHaveBeenCalledWith('voice', 'voice', 'Puck');

    await act(async () => settingsButton.click());
    expect(host.querySelector('select[aria-label="Model"]')).toBeNull();
  });

  it('keeps each kind’s draft and submits typed requests for Music, Voice, and SFX', async () => {
    const onGenerateAudio = vi.fn().mockResolvedValue(true);
    await renderAudio({ onGenerateAudio });
    const pick = (kind: string) => act(async () => host.querySelector<HTMLInputElement>(`input[value="${kind}"]`)!.click());
    const generate = () => act(async () => host.querySelector<HTMLButtonElement>('button[aria-label^="Generate "]')!.click());

    await typePrompt('Warm lo-fi Rhodes beat, 92 BPM');
    await pick('voice');
    await typePrompt('Introducing Exec Editor.');
    await pick('music');
    expect(host.querySelector('textarea')?.value).toBe('Warm lo-fi Rhodes beat, 92 BPM');
    await generate();
    expect(onGenerateAudio).toHaveBeenNthCalledWith(1, expect.objectContaining({
      kind: 'music', prompt: 'Warm lo-fi Rhodes beat, 92 BPM', model: MUSIC_PRO.ref, place: { start: 0 },
    }));

    await pick('voice');
    await generate();
    expect(onGenerateAudio).toHaveBeenNthCalledWith(2, expect.objectContaining({
      kind: 'voice', text: 'Introducing Exec Editor.', model: VOICE_MODEL.ref, place: { start: 0 },
    }));

    await pick('sfx');
    expect(host.textContent).toContain('Experimental');
    await typePrompt('Short soft click');
    await generate();
    expect(onGenerateAudio).toHaveBeenNthCalledWith(3, expect.objectContaining({
      kind: 'sfx', prompt: 'Short soft click', model: SFX_MODEL.ref, place: { start: 0 },
    }));
  });

  it('preserves the prompt when retrying an unavailable model catalog', async () => {
    const retry = vi.fn();
    await renderAudio({
      audioCatalogs: { ...CATALOGS, music: null },
      audioCatalogRetries: { music: retry },
    });

    await typePrompt('Soft piano');
    expect(host.querySelector('[role="status"]')?.textContent).toContain('Audio models unavailable.');
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load audio models");
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Generate music"]')?.disabled).toBe(true);
    const retryButton = [...host.querySelectorAll('button')].find((button) => button.textContent === 'Try again')!;
    await act(async () => retryButton.click());
    expect(retry).toHaveBeenCalledOnce();

    await renderAudio();
    expect(host.querySelector('textarea')?.value).toBe('Soft piano');
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Generate music"]')?.disabled).toBe(false);
  });

  it('keeps the target and draft on failure, then clears the target after successful placement', async () => {
    const onGenerateAudio = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onClearAudioTarget = vi.fn();
    const onClose = vi.fn();
    await renderAudio({
      onGenerateAudio, onClearAudioTarget, onClose,
      audioTarget: {
        seq: 1, projectId: 'project', kind: 'music', trackId: 'music-track', trackName: 'Music bed',
        startFrame: 192, prompt: 'Soft piano',
      },
    });

    expect(host.querySelector('[data-testid="audio-timeline-target"]')?.textContent).toContain('Music bed at frame 192');
    const generate = host.querySelector<HTMLButtonElement>('button[aria-label="Generate music"]')!;
    await act(async () => generate.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('Try again');
    expect(host.querySelector('textarea')?.value).toBe('Soft piano');
    expect(onClose).not.toHaveBeenCalled();
    expect(onClearAudioTarget).not.toHaveBeenCalled();

    await act(async () => generate.click());
    expect(onGenerateAudio).toHaveBeenLastCalledWith(expect.objectContaining({
      kind: 'music', prompt: 'Soft piano', place: { start: 192, track: 'music-track' },
    }));
    expect(onClearAudioTarget).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes audio dialog on Escape and disables range steppers at min and max bounds', async () => {
    const onClose = vi.fn();
    await renderAudio({
      onClose,
      audioChips: { music: { length_s: 5 }, voice: {}, sfx: {} },
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Audio settings"]')!.click());
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Decrease Length"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Increase Length"]')?.disabled).toBe(false);

    await act(async () => {
      host.querySelector('[role="dialog"]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(onClose).toHaveBeenCalledOnce();
  });
});
