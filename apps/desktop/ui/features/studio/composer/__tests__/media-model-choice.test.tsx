import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';
import type { StudioMediaCatalog } from '../../../../platform/tauri/studio/media-models.js';

const ipc = vi.hoisted(() => ({
  models: vi.fn<(_kind: string) => Promise<StudioMediaCatalog>>(),
  chips: vi.fn(async () => {}),
  generateAudio: vi.fn(async () => ({ generationId: 'gen_1', total: 1 })),
  sessionState: {
    lifetimeKey: 'acct_1',
    session: null as null | { edit: () => Promise<boolean> },
    view: { clientId: 'client_initial', project: null } as null | { clientId: string; project: null },
  },
}));

vi.mock('../../../../platform/tauri/studio/media-models.js', () => ({
  studioMediaModels: (kind: string) => ipc.models(kind),
}));
vi.mock('../../../../platform/tauri/studio/generation.js', () => ({
  studioGenerationChips: ipc.chips,
  studioGenerateAudio: ipc.generateAudio,
}));
vi.mock('../runtime/useCanvasComposerSession.js', () => ({
  useCanvasComposerSession: () => ipc.sessionState,
}));

import { CanvasGenerateModelPill } from '../components/CanvasGenerateModelPill.js';
import type { ImageModelState } from '../runtime/useImageModelChoice.js';
import { useMediaModelChoice, type MediaComposerState } from '../runtime/useMediaModelChoice.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CATALOG: StudioMediaCatalog = {
  updatedAt: '2026-11-23T00:00:00Z',
  defaultRef: 'elevenlabs/music-v1',
  models: [{
    ref: 'elevenlabs/music-v1',
    name: 'Eleven Music',
    maker: 'elevenlabs',
    featured: true,
    rank: 1,
    blurb: 'Studio music',
    modes: ['create'],
    maxRefs: 0,
    params: {
      length_s: { type: 'range', values: [], default: '15', min: 5, max: 60 },
    },
    priceByResolution: {},
    priceEstimate: 'exact',
  }],
};

const imageStub: ImageModelState = {
  choice: { ref: null, source: 'none' },
  catalog: { status: 'idle', catalog: null, stale: false, retry: () => {} },
  saved: { model: null, params: {} },
  choose: () => {},
  persist: async () => false,
};

function makeEditorTab(id: string, projectId: string, draft = true): CanvasWorkspaceTab {
  return { id, kind: 'canvas', surface: 'editor', title: 'Cut', slug: id, projectId, threadId: 'th_1', pageId: null, ...(draft ? { draft: true } : {}) };
}

let root: Root | undefined;
let host: HTMLDivElement | undefined;

beforeEach(() => {
  ipc.models.mockResolvedValue(CATALOG);
  ipc.sessionState = { lifetimeKey: 'acct_1', session: null, view: { clientId: 'client_1', project: null } };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = undefined;
  vi.clearAllMocks();
});

describe('useMediaModelChoice & CanvasGenerateModelPill (F15.2 & F21.4)', () => {
  it('retains audio chips and selected model across Draft Save clientId rotation and re-syncs to host', async () => {
    let latest!: MediaComposerState;
    function Harness({ tab }: { readonly tab: CanvasWorkspaceTab }) {
      latest = useMediaModelChoice(tab);
      return null;
    }

    const draftTab = makeEditorTab('tab_1', 'cp_11111111-1111-1111-1111-111111111111', true);
    await act(async () => root!.render(<Harness tab={draftTab} />));
    await act(async () => latest.enableAudioCatalogs());
    await act(async () => {});

    await act(async () => latest.pickAudioModel('music', 'elevenlabs/music-v1'));
    await act(async () => latest.setAudioChip('music', 'length_s', 30));
    expect(latest.selectedAudioModels.music).toBe('elevenlabs/music-v1');
    expect(latest.audioChips.music).toEqual({ length_s: 30 });

    ipc.chips.mockClear();
    // Simulate Draft Save re-admitting the same projectId under a new session/clientId and saved slug
    ipc.sessionState = { lifetimeKey: 'acct_1', session: null, view: { clientId: 'client_after_save', project: null } };
    const savedTab = makeEditorTab('tab_1', 'cp_11111111-1111-1111-1111-111111111111', false);
    await act(async () => root!.render(<Harness tab={savedTab} />));

    expect(latest.selectedAudioModels.music).toBe('elevenlabs/music-v1');
    expect(latest.audioChips.music).toEqual({ length_s: 30 });
    expect(ipc.chips).toHaveBeenCalledWith(expect.objectContaining({
      project_id: 'cp_11111111-1111-1111-1111-111111111111',
      client_id: 'client_after_save',
      kind: 'music',
      model: 'elevenlabs/music-v1',
      params: { length_s: 30 },
    }));
  });

  it('keeps audio catalogs ready when switching Editor projects with Generate Audio menu open', async () => {
    function PillHarness({ tab, open }: { readonly tab: CanvasWorkspaceTab; readonly open: boolean }) {
      const mediaState = useMediaModelChoice(tab);
      return (
        <CanvasGenerateModelPill
          context={{ open, compact: false, onOpenChange: () => {} }}
          state={imageStub}
          mediaState={mediaState}
          audioEnabled
        />
      );
    }

    const tabA = makeEditorTab('tab_a', 'cp_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    const tabB = makeEditorTab('tab_b', 'cp_bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');

    await act(async () => root!.render(<PillHarness tab={tabA} open={true} />));
    await act(async () => {});
    expect(host!.textContent).not.toContain('Loading audio models');
    expect(host!.querySelector('button[aria-label="Audio settings"]')).not.toBeNull();

    // Switch directly to Editor project B while the Generate Audio dialog remains open
    await act(async () => root!.render(<PillHarness tab={tabB} open={true} />));
    await act(async () => {});
    expect(host!.textContent).not.toContain('Loading audio models');
    expect(host!.querySelector('button[aria-label="Audio settings"]')).not.toBeNull();
  });
});
