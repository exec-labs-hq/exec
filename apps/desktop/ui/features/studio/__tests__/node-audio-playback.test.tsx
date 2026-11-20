import { createProjectDoc } from '@exec-studio/sync';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as Y from 'yjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../platform/tauri/studio/media-lease.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../platform/tauri/studio/media-lease.js')>();
  return {
    ...actual,
    studioMediaLease: vi.fn().mockResolvedValue({ token: 'e'.repeat(64), expiresInMs: 60_000 }),
  };
});

import { mediaProvenance, mediaProvenanceLine } from '../model/media-provenance.js';
import { resetSharedNodeAudioForTests, useNodeAudio, type NodeAudioController } from '../runtime/useNodeAudio.js';

interface FakeAudioInstance {
  src: string;
  currentTime: number;
  paused: boolean;
  volume: number;
  removedSrcCalls: number;
  loadCalls: number;
  playCalls: number;
  pauseCalls: number;
  listeners: Map<string, Set<() => void>>;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  load: () => void;
  play: () => Promise<void>;
  pause: () => void;
  addEventListener: (ev: string, fn: () => void) => void;
  removeEventListener: (ev: string, fn: () => void) => void;
  emit: (ev: string) => void;
}

describe('Single shared <audio> playback and audio node provenance (SL10)', () => {
  const createdAudios: FakeAudioInstance[] = [];
  let decodeSpy: ReturnType<typeof vi.fn>;
  let host: HTMLDivElement;
  let root: Root;
  const origAudio = globalThis.Audio;
  const origAudioContext = (globalThis as Record<string, unknown>).AudioContext;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    createdAudios.length = 0;
    decodeSpy = vi.fn();
    (globalThis as Record<string, unknown>).AudioContext = class {
      decodeAudioData = decodeSpy;
    };
    globalThis.Audio = class {
      src = '';
      currentTime = 0;
      paused = true;
      volume = 1;
      removedSrcCalls = 0;
      loadCalls = 0;
      playCalls = 0;
      pauseCalls = 0;
      listeners = new Map<string, Set<() => void>>();
      constructor() {
        createdAudios.push(this as unknown as FakeAudioInstance);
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
        this.pauseCalls += 1;
      }
      addEventListener(ev: string, fn: () => void) {
        if (!this.listeners.has(ev)) this.listeners.set(ev, new Set());
        this.listeners.get(ev)!.add(fn);
      }
      removeEventListener(ev: string, fn: () => void) {
        this.listeners.get(ev)?.delete(fn);
      }
      emit(ev: string) {
        for (const fn of this.listeners.get(ev) ?? []) fn();
      }
    } as unknown as typeof Audio;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    resetSharedNodeAudioForTests();
    globalThis.Audio = origAudio;
    (globalThis as Record<string, unknown>).AudioContext = origAudioContext;
  });

  it('allocates at most ONE <audio> element, releases src+load on stop/unmount, honors trimOutMs, and never calls decodeAudioData', async () => {
    const hashA = 'a'.repeat(40);
    const hashB = 'b'.repeat(40);
    let latest!: NodeAudioController;
    function Harness() {
      latest = useNodeAudio('cp_00000000-0000-0000-0000-000000000001');
      return null;
    }
    await act(async () => root.render(<Harness />));

    await act(async () => {
      await latest.toggle({
        nodeId: '10:1',
        hash: hashA,
        ext: 'mp3',
        durationMs: 60_080,
        trimOutMs: 15_000,
        fadeOutMs: 1_000,
      });
    });

    expect(createdAudios).toHaveLength(1);
    expect(latest.playingNodeId).toBe('10:1');
    expect(createdAudios[0]!.src).toContain(hashA);

    await act(async () => {
      await latest.toggle({
        nodeId: '10:2',
        hash: hashB,
        ext: 'wav',
        durationMs: 8_000,
      });
    });
    expect(createdAudios).toHaveLength(1);
    expect(latest.playingNodeId).toBe('10:2');
    expect(createdAudios[0]!.src).toContain(hashB);

    await act(async () => {
      await latest.toggle({
        nodeId: '10:1',
        hash: hashA,
        ext: 'mp3',
        durationMs: 60_080,
        trimOutMs: 15_000,
        fadeOutMs: 1_000,
      });
    });
    await act(async () => {
      createdAudios[0]!.currentTime = 15.05;
      createdAudios[0]!.emit('timeupdate');
    });
    expect(latest.playingNodeId).toBeNull();
    expect(createdAudios[0]!.removedSrcCalls).toBeGreaterThan(0);
    expect(createdAudios[0]!.loadCalls).toBeGreaterThan(0);

    await act(async () => root.unmount());
    expect(createdAudios).toHaveLength(1);
    expect(decodeSpy).not.toHaveBeenCalled();
  });

  it('computes provenance lines for generated and imported audio nodes', () => {
    const project = createProjectDoc({ id: 'cp_prov', title: 'Provenance' });
    const genHash = 'c'.repeat(40);
    const impHash = 'd'.repeat(40);
    project.doc.transact(() => {
      project.media.set(
        genHash,
        new Y.Map<unknown>(
          Object.entries({ kind: 'audio', hash: genHash, ext: 'mp3', source: 'generated', durationMs: 60_080 }),
        ),
      );
      project.generations.set(
        'gen_m1',
        new Y.Map<unknown>(
          Object.entries({
            id: 'gen_m1',
            kind: 'music',
            state: 'done',
            model: 'openrouter:google/lyria-3-pro-preview',
            params: { length_s: 15, instrumental: true },
            outputs: [genHash],
          }),
        ),
      );
      project.media.set(
        impHash,
        new Y.Map<unknown>(
          Object.entries({ kind: 'audio', hash: impHash, ext: 'wav', source: 'imported', durationMs: 12_000 }),
        ),
      );
    });

    const genProv = mediaProvenance(project, genHash, 'audio');
    expect(genProv).toMatchObject({
      source: 'generated',
      mediaKind: 'audio',
      generationKind: 'music',
      model: 'openrouter:google/lyria-3-pro-preview',
    });
    expect(
      mediaProvenanceLine(genProv, new Map([['openrouter:google/lyria-3-pro-preview', 'Lyria 3 Pro']])),
    ).toBe('Lyria 3 Pro · 15s · Instrumental');

    const impProv = mediaProvenance(project, impHash, 'audio');
    expect(mediaProvenanceLine(impProv)).toBe('Imported audio');
  });
});
