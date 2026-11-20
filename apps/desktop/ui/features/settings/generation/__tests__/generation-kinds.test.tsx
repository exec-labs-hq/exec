import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaCatalogKind, StudioMediaCatalog } from '../../../../platform/tauri/studio/media-models.js';
import { GenerationSettingsPage } from '../GenerationSettingsPage.js';

const mocks = vi.hoisted(() => ({
  imageModels: vi.fn(),
  imageDefault: vi.fn(),
  imageDefaultSet: vi.fn(),
  mediaModels: vi.fn<(kind: MediaCatalogKind) => Promise<StudioMediaCatalog>>(),
  mediaDefault: vi.fn<(kind: MediaCatalogKind) => Promise<string | null>>(),
  mediaDefaultSet: vi.fn<(kind: MediaCatalogKind, model: string | null) => Promise<string | null>>(),
}));

vi.mock('../../../../platform/tauri/studio/image-models.js', () => ({
  studioImageModels: mocks.imageModels,
}));
vi.mock('../../../../platform/tauri/studio/image-default.js', () => ({
  studioImageDefault: mocks.imageDefault,
  studioImageDefaultSet: mocks.imageDefaultSet,
}));
vi.mock('../../../../platform/tauri/studio/media-models.js', () => ({
  studioMediaModels: (kind: MediaCatalogKind) => mocks.mediaModels(kind),
}));
vi.mock('../../../../platform/tauri/studio/media-default.js', () => ({
  studioMediaDefault: (kind: MediaCatalogKind) => mocks.mediaDefault(kind),
  studioMediaDefaultSet: (kind: MediaCatalogKind, model: string | null) => mocks.mediaDefaultSet(kind, model),
}));

function fixtureCatalog(kind: MediaCatalogKind, ref: string, name: string, experimental = false): StudioMediaCatalog {
  return {
    updatedAt: '2026-11-20T00:00:00Z',
    defaultRef: ref,
    models: [
      {
        ref,
        name,
        maker: 'google',
        kind,
        experimental,
        featured: true,
        rank: 1,
        blurb: `${name} model`,
        modes: kind === 'image' ? ['create'] : [],
        maxRefs: 0,
        params: {},
        priceByResolution: {},
        priceEstimate: 'estimated',
        rateUsd: '0.04',
        rateUnit: 'request',
      },
    ],
  };
}

describe('GenerationSettingsPage per-kind sections (SL10)', () => {
  let host: HTMLDivElement;
  let root: Root;
  const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mocks.imageModels.mockResolvedValue(fixtureCatalog('image', 'm:img', 'Gemini Image'));
    mocks.imageDefault.mockResolvedValue(null);
    mocks.mediaModels.mockImplementation(async (kind) => {
      if (kind === 'music') return {
        ...fixtureCatalog('music', 'm:pro', 'Lyria 3 Pro'),
        models: [
          fixtureCatalog('music', 'm:pro', 'Lyria 3 Pro').models[0]!,
          fixtureCatalog('music', 'm:clip', 'Lyria 3 Clip').models[0]!,
        ],
      };
      if (kind === 'voice') return fixtureCatalog('voice', 'm:voice', 'Gemini Flash TTS');
      if (kind === 'sfx') return fixtureCatalog('sfx', 'm:sfx', 'Lyria SFX', true);
      return fixtureCatalog('transcribe', 'm:cap', 'GPT Transcribe');
    });
    mocks.mediaDefault.mockResolvedValue(null);
    mocks.mediaDefaultSet.mockImplementation(async (_kind, model) => model);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.clearAllMocks();
  });

  it('switches per-kind tabs (Image, Music, Voice, Sound effects, Captions) and saves per-kind defaults', async () => {
    await act(async () => root.render(<GenerationSettingsPage />));
    await settle();

    expect(host.textContent).toContain('Gemini Image');

    const clickTab = async (label: string) => {
      const tab = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent?.includes(label)) as HTMLElement;
      expect(tab).toBeDefined();
      await act(async () => tab.click());
      await settle();
    };

    await clickTab('Music');
    expect(host.textContent).toContain('Lyria 3 Pro');
    expect(host.textContent).toContain('Lyria 3 Clip');

    const useDefaultBtn = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Use as default')!;
    await act(async () => useDefaultBtn.click());
    await settle();
    expect(mocks.mediaDefaultSet).toHaveBeenCalledWith('music', 'm:clip');

    await clickTab('Voice');
    expect(host.textContent).toContain('Gemini Flash TTS');

    await clickTab('Sound effects');
    expect(host.textContent).toContain('Lyria SFX');
    expect(host.textContent).toContain('Experimental');

    await clickTab('Captions');
    expect(host.textContent).toContain('GPT Transcribe');
  });
});
