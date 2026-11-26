import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { selectMediaUse } from '../model/timeline-selectors.js';
import { resolveTimelineMedia } from '../runtime/usePlayerHandle.js';
import { usePlayhead } from '../runtime/usePlayhead.js';
import { useTimelineKeys } from '../runtime/useTimelineKeys.js';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_PATH = path.resolve(THIS_DIR, '../runtime/player-frame-bridge.js');
const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const LEASE_TOKEN = 'd'.repeat(64);
const HASH_1080P = '1'.repeat(40);
const HASH_4K = '4'.repeat(40);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetPlayerScriptLoaderForTests();
  vi.restoreAllMocks();
});

describe('Timeline lifecycle, memory, and realm invariants (Laws 2 & 3)', () => {
  it('selects proxy for >1080p sources when proxyReady and original for <=1080p or missing proxy', () => {
    expect(selectMediaUse({ w: 3840, h: 2160, proxyReady: true }, 'preview')).toBe('proxy');
    expect(selectMediaUse({ w: 2560, h: 1440, proxyReady: true }, 'preview')).toBe('proxy');
    expect(selectMediaUse({ w: 3840, h: 2160, proxyReady: false }, 'preview')).toBe('media');
    expect(selectMediaUse({ w: 1920, h: 1080, proxyReady: true }, 'preview')).toBe('media');
    expect(selectMediaUse({ w: 1080, h: 1920, proxyReady: true }, 'preview')).toBe('media');
    expect(selectMediaUse({ w: 3840, h: 2160, proxyReady: true }, 'export')).toBe('media');

    const url4k = resolveTimelineMedia({
      projectId: PROJECT_ID,
      source: { hash: HASH_4K, ext: 'mp4', w: 3840, h: 2160 },
      requestedUse: 'media',
      mode: 'preview',
      mediaEntry: { ext: 'mp4', w: 3840, h: 2160, proxyReady: true },
      leaseTokens: new Map([[HASH_4K, LEASE_TOKEN]]),
    });
    expect(url4k).toBe(`exec-studio://${PROJECT_ID}/derived/${HASH_4K}/proxy-v1.mp4?lease=${LEASE_TOKEN}`);

    const url1080 = resolveTimelineMedia({
      projectId: PROJECT_ID,
      source: { hash: HASH_1080P, ext: 'mp4', w: 1920, h: 1080 },
      requestedUse: 'media',
      mode: 'preview',
      mediaEntry: { ext: 'mp4', w: 1920, h: 1080, proxyReady: true },
      leaseTokens: new Map([[HASH_1080P, LEASE_TOKEN]]),
    });
    expect(url1080).toBe(`exec-studio://${PROJECT_ID}/${HASH_1080P}.mp4?lease=${LEASE_TOKEN}`);
  });

  it('caps live <video> elements with src to <= 3 and releases decoders with removeAttribute(src) + load()', () => {
    const bridgeCode = fs.readFileSync(BRIDGE_PATH, 'utf8');
    const loadCalls: string[] = [];
    const videos = Array.from({ length: 5 }, (_, idx) => {
      const el = document.createElement('video');
      el.id = `c_v${idx}`;
      el.setAttribute('data-start', String(idx * 2));
      el.setAttribute('data-duration', '2');
      el.setAttribute('src', `exec-studio://${PROJECT_ID}/${String(idx + 1).repeat(40)}.mp4?lease=${LEASE_TOKEN}`);
      el.pause = vi.fn();
      el.load = vi.fn(() => {
        loadCalls.push(el.id);
      });
      return el;
    });
    const host = document.createElement('div');
    videos.forEach((v) => host.appendChild(v));
    document.body.append(host);

    try {
      const listeners = new Map<string, Array<(e: unknown) => void>>();
      const sandboxWin = {
        origin: 'null',
        document,
        gsap: { timeline: () => ({}) },
        parent: { postMessage: vi.fn() },
        addEventListener: (type: string, fn: (e: unknown) => void) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
      };
      vm.runInNewContext(bridgeCode, { window: sandboxWin, document });
      for (const fn of listeners.get('DOMContentLoaded') ?? []) fn({});
      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { source: 'exec-player', action: 'sync-window', timeSeconds: 3.0 } });
      }
      const liveAfterSync = videos.filter((v) => v.hasAttribute('src'));
      expect(liveAfterSync.length).toBeLessThanOrEqual(3);

      loadCalls.length = 0;
      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { source: 'exec-player', action: 'release-decoders' } });
      }
      expect(videos.every((v) => !v.hasAttribute('src'))).toBe(true);
      expect(loadCalls.length).toBeGreaterThanOrEqual(liveAfterSync.length);
    } finally {
      host.remove();
    }
  });

  it('pauses and releases decoders after 5s hidden (visibility controller) or 10s paused (useIdleRelease) with 0 idle timers or rAF', async () => {
    vi.useFakeTimers();
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');
    const releasedEvents: string[] = [];

    function Probe({ playing, visible }: { playing: boolean; visible: boolean }) {
      const ph = usePlayhead({ fps: 30, durationF: 300, pxPerFrame: 2 });
      return (
        <div>
          <span data-testid="frame">{ph.frame}</span>
          <PlayerSurface
            html={'<!doctype html><html><body><video src="exec-studio://x/a.mp4"></video></body></html>'}
            planHash="h1"
            playing={playing}
            surfaceVisible={visible}
            frame={0}
            fps={30}
            muted={true}
            ensureScriptLoaded={async () => {}}
            onDecodersReleased={(reason) => releasedEvents.push(reason)}
          />
        </div>
      );
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => root!.render(<Probe playing={false} visible={true} />));
    expect(rafSpy).not.toHaveBeenCalled();

    await act(async () => {
      vi.advanceTimersByTime(9_999);
    });
    expect(releasedEvents).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(releasedEvents).toEqual(['idle']);
    expect(vi.getTimerCount()).toBe(0);
    expect(rafSpy).not.toHaveBeenCalled();

    releasedEvents.length = 0;
    await act(async () => root!.render(<Probe playing={true} visible={true} />));
    await act(async () => root!.render(<Probe playing={true} visible={false} />));
    await act(async () => {
      vi.advanceTimersByTime(4_999);
    });
    expect(releasedEvents).toEqual([]);
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(releasedEvents).toEqual(['hidden']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('attaches Space and ArrowLeft/ArrowRight listeners to ownerDocument and removes them cleanly on unmount', async () => {
    const addSpy = vi.spyOn(document, 'addEventListener');
    const removeSpy = vi.spyOn(document, 'removeEventListener');
    const actions: string[] = [];

    function KeyHarness() {
      const ref = useRef<HTMLDivElement>(null);
      useTimelineKeys({
        containerRef: ref,
        onTogglePlay: () => actions.push('toggle'),
        onStepFrames: (delta) => actions.push(`step:${delta}`),
      });
      return (
        <div ref={ref} tabIndex={0} data-testid="dock-focus">
          <input data-testid="inner-input" />
        </div>
      );
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<KeyHarness />));

    const dock = container.querySelector<HTMLDivElement>('[data-testid="dock-focus"]')!;
    dock.focus();
    dock.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    dock.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
    expect(actions).toEqual(['toggle', 'step:1', 'step:-1']);

    const input = container.querySelector<HTMLInputElement>('[data-testid="inner-input"]')!;
    input.focus();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    expect(actions).toEqual(['toggle', 'step:1', 'step:-1']);

    const keydownAdds = addSpy.mock.calls.filter(([t]) => t === 'keydown').length;
    expect(keydownAdds).toBe(1);

    await act(async () => root!.unmount());
    root = undefined;
    const keydownRemoves = removeSpy.mock.calls.filter(([t]) => t === 'keydown').length;
    expect(keydownRemoves).toBe(1);
  });
});
