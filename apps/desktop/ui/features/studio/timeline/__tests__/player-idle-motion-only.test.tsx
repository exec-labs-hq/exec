import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PlayerSurface, { resetPlayerScriptLoaderForTests } from '../components/PlayerSurface.js';
import { holdsDecoders } from '../runtime/usePlayerHandle.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const MOTION_ONLY = '<!doctype html><html><body><div class="motion-host"></div></body></html>';
const WITH_VIDEO = '<!doctype html><html><body><video src="exec-studio://x/a.mp4"></video></body></html>';

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  vi.useRealTimers();
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  resetPlayerScriptLoaderForTests();
});

async function renderPaused(html: string, released: string[]): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(
    <PlayerSurface html={html} planHash="h" playing={false} surfaceVisible frame={0} fps={30} muted
      ensureScriptLoaded={async () => {}} onDecodersReleased={(reason) => released.push(reason)} />,
  ));
  return container.querySelector('hyperframes-player') as HTMLElement;
}

describe('paused preview after the idle timeout', () => {
  it('detects video and audio elements as the only decoders worth releasing', () => {
    expect(holdsDecoders(MOTION_ONLY)).toBe(false);
    expect(holdsDecoders(WITH_VIDEO)).toBe(true);
    expect(holdsDecoders('<body><audio src="a.mp3"></audio></body>')).toBe(true);
  });

  it('keeps a motion-only cut on screen instead of blanking its frame', async () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const player = await renderPaused(MOTION_ONLY, released);
    expect(player.hasAttribute('srcdoc')).toBe(true);
    await act(async () => { vi.advanceTimersByTime(30_000); });
    expect(released).toEqual([]);
    expect(player.hasAttribute('srcdoc')).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releases audio while keeping the chosen motion frame visible and reloads the audio on play', async () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const html = MOTION_ONLY.replace('</body>', '<audio src="exec-studio://x/a.wav"></audio></body>');
    const ensureScriptLoaded = async () => {};
    const view = (playing: boolean) => (
      <PlayerSurface html={html} planHash="h" playing={playing} surfaceVisible frame={306} fps={30} muted
        ensureScriptLoaded={ensureScriptLoaded} onDecodersReleased={(reason) => released.push(reason)} />
    );
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(view(false)));
    const player = container.querySelector('hyperframes-player') as HTMLElement;
    const doc = player.getAttribute('srcdoc');
    expect(doc).toContain('motion-host');
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(released).toEqual(['idle']);
    expect(player.getAttribute('srcdoc')).toBe(doc);
    expect(vi.getTimerCount()).toBe(0);
    const load = vi.spyOn(player, 'setAttribute');
    await act(async () => root!.render(view(true)));
    expect(load).toHaveBeenCalledWith('srcdoc', doc);
  });

  it('still releases a cut that holds video decoders', async () => {
    vi.useFakeTimers();
    const released: string[] = [];
    const player = await renderPaused(WITH_VIDEO, released);
    await act(async () => { vi.advanceTimersByTime(10_000); });
    expect(released).toEqual(['idle']);
    expect(player.hasAttribute('srcdoc')).toBe(false);
  });
});
