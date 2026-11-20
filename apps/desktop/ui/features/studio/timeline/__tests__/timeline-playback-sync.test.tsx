import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';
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
