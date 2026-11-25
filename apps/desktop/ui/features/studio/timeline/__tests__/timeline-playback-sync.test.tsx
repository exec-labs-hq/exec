import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';
import type { HyperframesPlayerElement } from '../runtime/usePlayerHandle.js';
import { usePlayhead } from '../runtime/usePlayhead.js';

const PROJECT_ID = 'cp_11111111-1111-1111-1111-111111111111';
const LEASE_TOKEN = 'd'.repeat(64);
const HASH_1080P = '1'.repeat(40);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetPlayerScriptLoaderForTests();
  vi.restoreAllMocks();
});

describe('PlayerSurface async lease reload and playback seek discipline', () => {
  it('reloads srcdoc when async media leases update html under an unchanged planHash and never thrashes seek while playing', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <PlayerSurface
          html='<!doctype html><html><head></head><body><video id="v1" src=""></video></body></html>'
          planHash="unchanged-plan-hash"
          playing={false}
          frame={0}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });

    const el = container.querySelector('hyperframes-player') as HTMLElement & {
      play?: () => void;
      pause?: () => void;
      seek?: (s: number) => void;
    };
    const seekSpy = vi.fn();
    const playSpy = vi.fn();
    const pauseSpy = vi.fn();
    el.seek = seekSpy;
    el.play = playSpy;
    el.pause = pauseSpy;

    const leasedHtml = `<!doctype html><html><head></head><body><video id="v1" src="exec-studio://${PROJECT_ID}/${HASH_1080P}.mp4?lease=${LEASE_TOKEN}"></video></body></html>`;
    await act(async () => {
      root!.render(
        <PlayerSurface
          html={leasedHtml}
          planHash="unchanged-plan-hash"
          playing={false}
          frame={0}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });
    expect(el.getAttribute('srcdoc')).toContain(`lease=${LEASE_TOKEN}`);

    seekSpy.mockClear();
    playSpy.mockClear();
    await act(async () => {
      root!.render(
        <PlayerSurface
          html={leasedHtml}
          planHash="unchanged-plan-hash"
          playing={true}
          frame={0}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });
    expect(playSpy).toHaveBeenCalledTimes(1);
    seekSpy.mockClear();

    for (const readoutFrame of [2, 4, 6, 8]) {
      await act(async () => {
        root!.render(
          <PlayerSurface
            html={leasedHtml}
            planHash="unchanged-plan-hash"
            playing={true}
            frame={readoutFrame}
            fps={30}
            muted={true}
            ensureScriptLoaded={async () => {}}
          />,
        );
      });
    }
    expect(seekSpy).not.toHaveBeenCalled();

    await act(async () => {
      root!.render(
        <PlayerSurface
          html={leasedHtml}
          planHash="unchanged-plan-hash"
          playing={false}
          frame={15}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });
    expect(pauseSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      root!.render(
        <PlayerSurface
          html={leasedHtml}
          planHash="unchanged-plan-hash"
          playing={false}
          frame={30}
          fps={30}
          muted={true}
          ensureScriptLoaded={async () => {}}
        />,
      );
    });
    expect(seekSpy).toHaveBeenCalledWith(1);
  });

  it('replays the current transport request when a refreshed composition is ready', async () => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    const ensureScriptLoaded = async () => {};
    const onPlayerSeconds = vi.fn();
    const render = (html: string, playing: boolean, frame: number) => act(async () => {
      root!.render(<PlayerSurface {...{ html, playing, frame, ensureScriptLoaded, onPlayerSeconds }} planHash="same" fps={30} muted />);
    });
    await render('<body>Skeleton</body>', true, 0);
    const player = container.querySelector('hyperframes-player') as HyperframesPlayerElement;
    const play = (player.play = vi.fn());
    const seek = (player.seek = vi.fn());
    Object.defineProperty(player, 'ready', { value: false, configurable: true });

    await render('<body>Fully loaded motion</body>', true, 24);
    await render('<body>Fully loaded motion</body>', true, 30);
    player.dispatchEvent(new CustomEvent('timeupdate', { detail: { currentTime: 0 } }));
    expect(seek).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(onPlayerSeconds).not.toHaveBeenCalled();

    Object.defineProperty(player, 'ready', { value: true });
    player.dispatchEvent(new Event('ready'));
    expect(seek).toHaveBeenCalledExactlyOnceWith(1);
    expect(play).toHaveBeenCalledTimes(1);
    player.dispatchEvent(new CustomEvent('timeupdate', { detail: { currentTime: 1.1 } }));
    expect(onPlayerSeconds).toHaveBeenCalledExactlyOnceWith(1.1);
  });

  it('updates exactFrameRef in usePlayhead when syncFromPlayerSeconds fires during active rAF', async () => {
    let rafCallback: ((now: number) => void) | null = null;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(performance, 'now').mockReturnValue(1000);

    let api!: ReturnType<typeof usePlayhead>;
    function Harness() {
      api = usePlayhead({ fps: 30, durationF: 300, pxPerFrame: 2 });
      return <div ref={api.playheadRef} data-testid="ph" />;
    }

    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(<Harness />));

    await act(async () => api.play());
    await act(async () => api.syncFromPlayerSeconds(2.0));
    await act(async () => {
      rafCallback?.(1100);
    });
    const ph = container.querySelector<HTMLDivElement>('[data-testid="ph"]')!;
    expect(ph.style.transform).toBe('translate3d(126px, 0, 0)');
  });
});

it('reveals an offscreen playhead at Play and keeps it in the time viewport as it moves', async () => {
  vi.useFakeTimers();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  let controls: ReturnType<typeof usePlayhead>;
  function TimelineProbe() {
    const scrollerRef = useRef<HTMLDivElement | null>(null);
    controls = usePlayhead({ fps: 30, durationF: 900, pxPerFrame: 2, scrollerRef });
    return <div ref={scrollerRef}><div ref={controls.playheadRef} /></div>;
  }
  try {
    await act(async () => root!.render(<TimelineProbe />));
    const scroller = container.firstElementChild as HTMLElement;
    Object.defineProperties(scroller, {
      clientWidth: { value: 1050 },
      scrollWidth: { value: 1920 },
    });
    await act(async () => controls.seek(590));
    expect(scroller.scrollLeft).toBe(0);
    await act(async () => controls.play());
    // At 19:20 the pin is 1,180 px from the timeline origin, beyond the 930 px time viewport.
    expect(scroller.scrollLeft).toBeGreaterThan(250);
    const start = controls!.playheadRef.current!.style.transform;
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(controls!.playheadRef.current!.style.transform).not.toBe(start);
    expect(controls!.frame).toBeGreaterThan(590);

    await act(async () => controls.pause());
    scroller.scrollLeft = 0;
    await act(async () => vi.advanceTimersByTimeAsync(1200));
    expect(scroller.scrollLeft).toBe(0);

    await act(async () => controls.seek(445));
    await act(async () => controls.play());
    expect(scroller.scrollLeft).toBe(0);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(scroller.scrollLeft).toBeGreaterThan(0);
  } finally {
    vi.useRealTimers();
  }
});
