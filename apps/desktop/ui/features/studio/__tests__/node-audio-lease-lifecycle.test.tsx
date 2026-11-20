import type { Editor } from '@exec-studio/core/editor';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const leaseMocks = vi.hoisted(() => ({
  studioMediaLease: vi.fn(),
}));

vi.mock('../../../platform/tauri/studio/media-lease.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../platform/tauri/studio/media-lease.js')>();
  return {
    ...actual,
    studioMediaLease: leaseMocks.studioMediaLease,
  };
});

import { AudioNodeOverlay } from '../components/overlay/AudioNodeOverlay.js';
import {
  releaseSharedAudio,
  resetSharedNodeAudioForTests,
  useNodeAudio,
  useNodeAudioVisibility,
  type NodeAudioController,
} from '../runtime/useNodeAudio.js';

const PROJECT_ID = 'cp_11111111-2222-3333-4444-555555555555';
const LEASE_TOKEN = 'f'.repeat(64);

interface FakeAudio {
  src: string;
  currentTime: number;
  paused: boolean;
  volume: number;
  removedSrcCalls: number;
  loadCalls: number;
  playCalls: number;
}

describe('useNodeAudio media lease, async epoch fence, and selection/visibility stop (SL10)', () => {
  const createdAudios: FakeAudio[] = [];
  let host: HTMLDivElement;
  let root: Root;
  const origAudio = globalThis.Audio;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    createdAudios.length = 0;
    leaseMocks.studioMediaLease.mockReset();
    leaseMocks.studioMediaLease.mockResolvedValue({ token: LEASE_TOKEN, expiresInMs: 60_000 });

    globalThis.Audio = class {
      src = '';
      currentTime = 0;
      paused = true;
      volume = 1;
      removedSrcCalls = 0;
      loadCalls = 0;
      playCalls = 0;
      constructor() {
        createdAudios.push(this as unknown as FakeAudio);
      }
      setAttribute(k: string, v: string) {
        if (k === 'src') this.src = v;
      }
      removeAttribute(k: string) {
        if (k === 'src') {
          this.src = '';
          this.removedSrcCalls += 1;
        }
      }
      load() {
        this.loadCalls += 1;
      }
      async play() {
        this.paused = false;
        this.playCalls += 1;
      }
      pause() {
        this.paused = true;
      }
      addEventListener() {}
      removeEventListener() {}
    } as unknown as typeof Audio;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    resetSharedNodeAudioForTests();
    globalThis.Audio = origAudio;
  });

  it('mints a media lease and sets ?lease=<token> across all 5 AUDIO_EXTENSIONS (m4a, mp3, wav, aac, aiff)', async () => {
    let ctl!: NodeAudioController;
    function Harness() {
      ctl = useNodeAudio(PROJECT_ID);
      return null;
    }
    await act(async () => root.render(<Harness />));

    for (const [idx, ext] of (['m4a', 'mp3', 'wav', 'aac', 'aiff'] as const).entries()) {
      const hash = String(idx + 1).repeat(40);
      await act(async () => {
        await ctl.toggle({ nodeId: `10:${idx}`, hash, ext, durationMs: 5000 });
      });
      expect(leaseMocks.studioMediaLease).toHaveBeenLastCalledWith({
        project_id: PROJECT_ID,
        hash,
      });
      expect(createdAudios[0]!.src).toBe(
        `exec-studio://${encodeURIComponent(PROJECT_ID)}/${hash}.${ext}?lease=${LEASE_TOKEN}`,
      );
      expect(ctl.playingNodeId).toBe(`10:${idx}`);
    }
    expect(createdAudios).toHaveLength(1);
  });

  it('guards in-flight studioMediaLease resolution with a call epoch when stopped before mint completes', async () => {
    let resolveLease!: (val: { token: string; expiresInMs: number }) => void;
    leaseMocks.studioMediaLease.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLease = resolve;
        }),
    );

    let ctl!: NodeAudioController;
    function Harness() {
      ctl = useNodeAudio(PROJECT_ID);
      return null;
    }
    await act(async () => root.render(<Harness />));

    const hash = '9'.repeat(40);
    let pendingToggle!: Promise<void>;
    act(() => {
      pendingToggle = ctl.toggle({ nodeId: '10:99', hash, ext: 'mp3', durationMs: 5000 });
      ctl.stop();
    });

    await act(async () => {
      resolveLease({ token: LEASE_TOKEN, expiresInMs: 60_000 });
      await pendingToggle;
    });

    expect(ctl.playingNodeId).toBeNull();
    expect(createdAudios[0]?.playCalls ?? 0).toBe(0);
    expect(createdAudios[0]?.src ?? '').toBe('');
  });

  it('releases shared audio immediately when selection leaves playingNodeId or canvas hides', async () => {
    const hash = '7'.repeat(40);
    const listeners = new Set<() => void>();
    const selectedIds = new Set<string>(['10:1']);
    const nodes = new Map<string, Record<string, unknown>>([
      ['10:1', { id: '10:1', name: 'Cue', media: { kind: 'audio', hash, ext: 'aac', durationMs: 8000 } }],
      ['10:2', { id: '10:2', name: 'Rect' }],
    ]);
    const editor = {
      state: { selectedIds, hoveredNodeId: null, panX: 0, panY: 0, zoom: 1 },
      graph: {
        getNode: (id: string) => nodes.get(id),
        getAbsolutePosition: () => ({ x: 0, y: 0 }),
      },
      onEditorEvent: (ev: string, cb: () => void) => {
        if (ev === 'selection:changed') listeners.add(cb);
        return () => listeners.delete(cb);
      },
    } as unknown as Editor;

    let ctl!: NodeAudioController;
    function Stage({ visible }: { visible: boolean }) {
      ctl = useNodeAudio(PROJECT_ID);
      useNodeAudioVisibility(PROJECT_ID, visible);
      return visible ? <AudioNodeOverlay editor={editor} projectId={PROJECT_ID} /> : null;
    }

    await act(async () => root.render(<Stage visible={true} />));
    const playBtn = host.querySelector('button[aria-label="Play Cue"]') as HTMLButtonElement;
    expect(playBtn).toBeTruthy();
    await act(async () => {
      playBtn.click();
    });
    expect(ctl.playingNodeId).toBe('10:1');

    // Selecting non-audio node 10:2 stops playback immediately.
    await act(async () => {
      selectedIds.clear();
      selectedIds.add('10:2');
      for (const fn of listeners) fn();
    });
    expect(ctl.playingNodeId).toBeNull();
    expect(createdAudios[0]!.removedSrcCalls).toBeGreaterThan(0);

    // Start again from Inspector-like controller, then hide canvas (`visible=false`) -> stops immediately.
    await act(async () => {
      selectedIds.clear();
      selectedIds.add('10:1');
      for (const fn of listeners) fn();
    });
    await act(async () => {
      await ctl.toggle({ nodeId: '10:1', hash, ext: 'aac', durationMs: 8000 });
    });
    expect(ctl.playingNodeId).toBe('10:1');

    await act(async () => {
      root.render(<Stage visible={false} />);
    });
    expect(ctl.playingNodeId).toBeNull();
    act(() => {
      releaseSharedAudio();
    });
  });
});
