import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  cachedVoiceSampleKeysForTests,
  MAX_CACHED_VOICE_SAMPLES,
  resetVoiceSampleCacheForTests,
  useVoiceSample,
  VOICE_SAMPLE_CONTEXT_IDLE_MS,
} from '../useVoiceSample.js';

const previewMock = vi.hoisted(() => vi.fn<(voice: string) => Promise<{ audio: string }>>());

vi.mock('../../../../../platform/tauri/voice-settings.js', () => ({
  voicePreview: (voice: string) => previewMock(voice),
}));

interface FakeSourceNode {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface FakeContext {
  state: 'running' | 'suspended' | 'closed';
  destination: object;
  close: ReturnType<typeof vi.fn>;
  resume: ReturnType<typeof vi.fn>;
  decodeAudioData: ReturnType<typeof vi.fn>;
  createBufferSource: () => FakeSourceNode;
  sources: FakeSourceNode[];
}

describe('useVoiceSample bounded cache and AudioContext lifecycle', () => {
  let host: HTMLDivElement;
  let root: Root;
  let contexts: FakeContext[];
  let api!: ReturnType<typeof useVoiceSample>;
  const originalAudioContext = globalThis.AudioContext;

  function Harness(): null {
    api = useVoiceSample();
    return null;
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.useFakeTimers();
    resetVoiceSampleCacheForTests();
    previewMock.mockReset();
    previewMock.mockImplementation(async (voice) => ({ audio: btoa(`pcm:${voice}`) }));
    contexts = [];

    class MockAudioContext implements FakeContext {
      state: 'running' | 'suspended' | 'closed' = 'running';
      destination = {};
      sources: FakeSourceNode[] = [];
      close = vi.fn(async () => {
        this.state = 'closed';
      });
      resume = vi.fn(async () => {
        this.state = 'running';
      });
      decodeAudioData = vi.fn(async (bytes: ArrayBuffer) => ({
        byteLength: bytes.byteLength,
      }) as unknown as AudioBuffer);
      createBufferSource = (): FakeSourceNode => {
        const node: FakeSourceNode = {
          buffer: null,
          onended: null,
          connect: vi.fn(),
          start: vi.fn(),
          stop: vi.fn(),
        };
        this.sources.push(node);
        return node;
      };
      constructor() {
        contexts.push(this);
      }
    }

    Object.assign(globalThis, { AudioContext: MockAudioContext });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    resetVoiceSampleCacheForTests();
    vi.useRealTimers();
    Object.assign(globalThis, { AudioContext: originalAudioContext });
  });

  it('bounds decoded AudioBuffers to MAX_CACHED_VOICE_SAMPLES in LRU order', async () => {
    await act(async () => root.render(<Harness />));

    for (const voice of ['v1', 'v2', 'v3', 'v4']) {
      await act(async () => {
        api.play(voice);
      });
    }
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v1', 'v2', 'v3', 'v4']);
    expect(previewMock).toHaveBeenCalledTimes(4);

    // Touch v1 so v2 becomes least-recently-used.
    await act(async () => {
      api.play('v1');
    });
    expect(previewMock).toHaveBeenCalledTimes(4);
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v2', 'v3', 'v4', 'v1']);

    // Playing v5 evicts v2 and keeps exactly MAX_CACHED_VOICE_SAMPLES entries.
    await act(async () => {
      api.play('v5');
    });
    expect(cachedVoiceSampleKeysForTests()).toHaveLength(MAX_CACHED_VOICE_SAMPLES);
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v3', 'v4', 'v1', 'v5']);
  });

  it('closes AudioContext after 30s idle after playback ends and recreates cleanly on next play', async () => {
    await act(async () => root.render(<Harness />));

    await act(async () => {
      api.play('v1');
    });
    expect(contexts).toHaveLength(1);
    const first = contexts[0]!;
    expect(api.state).toEqual({ voice: 'v1', phase: 'playing' });

    await act(async () => {
      first.sources[0]!.onended?.();
    });
    expect(api.state).toEqual({ voice: null, phase: 'idle' });
    expect(first.close).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(VOICE_SAMPLE_CONTEXT_IDLE_MS);
    });
    expect(first.close).toHaveBeenCalledTimes(1);

    // Subsequent play creates a fresh AudioContext and reuses the cached AudioBuffer.
    await act(async () => {
      api.play('v1');
    });
    expect(contexts).toHaveLength(2);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(api.state).toEqual({ voice: 'v1', phase: 'playing' });
  });

  it('closes AudioContext, clears decoded cache on last unmount, and preserves instant replay while mounted', async () => {
    await act(async () => root.render(<Harness />));
    await act(async () => {
      api.play('v1');
    });
    const first = contexts[0]!;
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v1']);
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(first.decodeAudioData).toHaveBeenCalledTimes(1);

    // Instant cached replay while mounted reuses the decoded AudioBuffer without re-decoding.
    await act(async () => {
      api.play('v1');
    });
    expect(previewMock).toHaveBeenCalledTimes(1);
    expect(first.decodeAudioData).toHaveBeenCalledTimes(1);
    expect(first.sources).toHaveLength(2);
    expect(first.sources[1]!.start).toHaveBeenCalledTimes(1);

    await act(async () => root.unmount());
    expect(first.sources[1]!.stop).toHaveBeenCalledTimes(1);
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(cachedVoiceSampleKeysForTests()).toEqual([]);

    root = createRoot(host);
  });

  it('invalidates pending decodeAudioData on unmount or stop so late completion never plays or repopulates cache', async () => {
    let resolveDecode!: (buffer: AudioBuffer) => void;
    await act(async () => root.render(<Harness />));

    await act(async () => {
      api.play('v-pending');
    });
    // Replace decodeAudioData for the next voice so we hold decode in-flight across unmount.
    const ctx = contexts[0]!;
    ctx.decodeAudioData.mockImplementationOnce(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          resolveDecode = resolve;
        }),
    );

    await act(async () => {
      api.play('v-late');
    });
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v-pending']);
    expect(ctx.decodeAudioData).toHaveBeenCalledTimes(2);

    // Unmount while v-late decodeAudioData is still pending.
    await act(async () => root.unmount());
    expect(cachedVoiceSampleKeysForTests()).toEqual([]);

    const sourceCountBeforeLateResolve = ctx.sources.length;
    await act(async () => {
      resolveDecode({ byteLength: 16 } as unknown as AudioBuffer);
      await Promise.resolve();
    });
    expect(cachedVoiceSampleKeysForTests()).toEqual([]);
    expect(ctx.sources).toHaveLength(sourceCountBeforeLateResolve);

    // Also verify stop() during a mounted pending decode does not insert into decoded.
    root = createRoot(host);
    await act(async () => root.render(<Harness />));
    let resolveStoppedDecode!: (buffer: AudioBuffer) => void;
    await act(async () => {
      api.play('v-init');
    });
    const liveCtx = contexts[1]!;
    liveCtx.decodeAudioData.mockImplementationOnce(
      () =>
        new Promise<AudioBuffer>((resolve) => {
          resolveStoppedDecode = resolve;
        }),
    );
    await act(async () => {
      api.play('v-canceled');
    });
    await act(async () => {
      api.stop();
    });
    await act(async () => {
      resolveStoppedDecode({ byteLength: 16 } as unknown as AudioBuffer);
      await Promise.resolve();
    });
    expect(cachedVoiceSampleKeysForTests()).toEqual(['v-init']);
  });

  it('swallows rejected AudioContext.close() promises without emitting unhandled rejections', async () => {
    await act(async () => root.render(<Harness />));
    await act(async () => { api.play('v-close'); });
    let catchSpy!: ReturnType<typeof vi.spyOn>;
    contexts[0]!.close.mockImplementation(() => {
      const rejected = Promise.reject(new DOMException('Cannot close a closed AudioContext', 'InvalidStateError'));
      catchSpy = vi.spyOn(rejected, 'catch');
      return rejected;
    });
    try {
      await act(async () => root.unmount());
      expect(catchSpy).toHaveBeenCalledTimes(1);
    } finally {
      root = createRoot(host);
    }
  });
});
