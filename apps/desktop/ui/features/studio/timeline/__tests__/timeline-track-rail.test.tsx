import { act, createRef, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CaptionClip, MediaClip, Track } from 'exec-video/model';
import { AddMenu } from '../components/AddMenu.js';
import { NewTrackLane } from '../components/NewTrackLane.js';
import { TrackHeader } from '../components/TrackHeader.js';
import { TrackRow } from '../components/TrackRow.js';
import { Playhead } from '../components/Playhead.js';
import { Ruler } from '../components/Ruler.js';
import { createCanvasDrawScheduler } from '../runtime/canvas-draw-scheduler.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = undefined;
});

async function render(node: ReactNode): Promise<HTMLElement> {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(node));
  return host;
}

const music: Track = { id: 'm1', kind: 'music', name: 'Music', order: 0, muted: false, locked: false, gainDb: -6 };
const panel = () => document.querySelector<HTMLElement>('[role="menu"][aria-label="Music track"]');
const click = async (el: Element | null) => { expect(el).not.toBeNull(); await act(async () => (el as HTMLElement).click()); };

describe('track rail', () => {
  it('gives backdrop, scene, and accent tracks their own icons', async () => {
    const lanes = [
      { id: 't_backdrop', name: 'Custom Background', icon: 'layers' },
      { id: 'custom_scenes', name: 'Scenes', icon: 'clapperboard' },
      { id: 't_accent', name: 'Accents', icon: 'sparkles' },
      { id: 'custom_motion', name: 'Animation', icon: 'shapes' },
    ];
    const el = await render(<>{lanes.map(({ id, name }) => (
      <TrackHeader key={id} track={{ ...music, id, name, kind: 'motion' }} />
    ))}</>);
    for (const { name, icon } of lanes) {
      expect(el.querySelector(`button[aria-label="${name} track"] .lucide-${icon}`)).not.toBeNull();
    }
  });
  it('gives a scrolled track a solid rail above the selected clip and its handles', async () => {
    const track: Track = { ...music, kind: 'caption', name: 'Captions' };
    const clip: CaptionClip = {
      id: 'caption_1', type: 'caption', track: track.id, start: 10, dur: 100, name: 'Intro captions',
      words: [], style: 'minimal', position: 'bottom', scale: 1, colorToken: 'text',
    };
    const noop = () => {};
    const el = await render(
      <TrackRow
        projectId="p1" track={track} visibleClips={[clip]} allTrackClips={[clip]} fps={30}
        pxPerFrame={4} contentWidthPx={1200} scrollX={60} viewportWidthPx={480}
        derivedRevision={0} drawScheduler={createCanvasDrawScheduler()}
        selection={new Set([clip.id])} trackSelected dragPreview={null}
        onSelectClip={noop} onMoveStart={noop} onTrimStart={noop} onAddTransition={noop}
        onToggleMute={noop} onToggleLock={noop} onGainCommit={noop}
      />,
    );
    const row = el.querySelector('[role="row"]')!;
    const rail = row.firstElementChild!;
    const lane = el.querySelector('[data-clip-id="caption_1"]')!.parentElement!;

    expect(rail.classList.contains('sticky')).toBe(true);
    expect(rail.classList.contains('bg-canvas-panel')).toBe(true);
    expect(rail.classList.contains('z-40')).toBe(true);
    expect(rail.classList.contains('border-b')).toBe(true);
    expect(lane.classList.contains('isolate')).toBe(true);
  });

  it('keeps a move surface above the trim targets on a short audio clip', async () => {
    const clip: MediaClip = {
      id: 'short-sfx', type: 'media', mediaKind: 'audio', track: music.id, start: 12, dur: 4, name: 'Short SFX', src: null,
      inMs: 0, speed: 1, gain: 1, fadeInF: 0, fadeOutF: 0, fit: 'cover', muteSource: false,
    };
    const noop = () => {};
    const el = await render(
      <TrackRow
        projectId="p1" track={music} visibleClips={[clip]} allTrackClips={[clip]} fps={30}
        pxPerFrame={2} contentWidthPx={1200} scrollX={0} viewportWidthPx={480}
        derivedRevision={0} drawScheduler={createCanvasDrawScheduler()} selection={new Set()} dragPreview={null}
        onSelectClip={noop} onMoveStart={noop} onTrimStart={noop} onAddTransition={noop}
        onToggleMute={noop} onToggleLock={noop} onGainCommit={noop}
      />,
    );
    const target = el.querySelector<HTMLElement>('[data-clip-id="short-sfx"]')!;
    expect(target.style.width).toBe('8px');
    for (const edge of ['start', 'end']) {
      const trim = target.querySelector<HTMLElement>(`[data-trim-edge="${edge}"]`)!;
      expect(trim.classList.contains('inset-y-0')).toBe(false);
      expect(trim.classList.contains('bottom-0')).toBe(true);
      expect(trim.style.width).toBe('6px');
      expect(trim.style.maxWidth).toBe('50%');
    }
  });

  it('keeps the opaque rail above the ruler and playhead overlay', async () => {
    const playheadRef = createRef<HTMLDivElement>();
    const noop = () => {};
    const el = await render(
      <>
        <Ruler fps={30} durationF={90} pxPerFrame={4} contentWidthPx={1200}
          onSeek={noop} onScrubChange={noop} />
        <Playhead playheadRef={playheadRef} viewportHeightPx={144} />
      </>,
    );
    const layer = (element: HTMLElement | null | undefined) =>
      Number(element?.className.match(/(?:^| )z-(\d+)(?: |$)/)?.[1]);
    const overlay = playheadRef.current?.parentElement;
    expect(playheadRef.current?.classList.contains('sticky')).toBe(true);
    expect(playheadRef.current?.style.top).toBe('14px');
    expect(playheadRef.current?.style.height).toBe('130px');
    const ruler = el.querySelector<HTMLElement>('[aria-label="Timeline ruler"]')!;
    const mask = el.querySelector<HTMLElement>('[data-testid="timeline-ruler-rail"]');
    expect(mask?.parentElement).toBe(overlay?.parentElement);
    expect(mask?.classList.contains('bg-canvas-panel')).toBe(true);
    expect(layer(mask)).toBeGreaterThan(layer(overlay));
    expect(layer(overlay)).toBeGreaterThan(layer(ruler.parentElement));
  });

  it('lifts the playhead pin above the rail only while the origin is on screen', async () => {
    const playheadRef = createRef<HTMLDivElement>();
    const el = await render(<Playhead playheadRef={playheadRef} viewportHeightPx={144} atOrigin />);
    const overlay = playheadRef.current!.parentElement!;
    expect(overlay.className).toContain('z-50');
    expect(overlay.className).toContain('pointer-events-none');
    expect(el.querySelector('[data-testid="timeline-playhead"]')).toBe(playheadRef.current);
  });

  it('scrubs the ruler for a real duration and ignores presses when the timeline is empty', async () => {
    const onSeek = vi.fn();
    const onScrubChange = vi.fn();
    const props = { fps: 30 as const, pxPerFrame: 4, contentWidthPx: 1200, onSeek, onScrubChange };
    const empty = await render(<Ruler {...props} durationF={0} />);
    const emptyStrip = empty.querySelector<HTMLElement>('[aria-label="Timeline ruler"]')!;
    emptyStrip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 40 }));
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, clientX: 120 }));
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    expect(onSeek).not.toHaveBeenCalled();
    expect(onScrubChange).not.toHaveBeenCalled();
    expect(emptyStrip.className).toContain('cursor-default');
    expect(emptyStrip.getAttribute('aria-disabled')).toBe('true');

    const real = await render(<Ruler {...props} durationF={90} />);
    const strip = real.querySelector<HTMLElement>('[aria-label="Timeline ruler"]')!;
    expect(strip.className).toContain('cursor-ew-resize');
    strip.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 0 }));
    expect(onScrubChange).toHaveBeenCalledWith(true);
    expect(onSeek).toHaveBeenCalledWith(0);
    document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, buttons: 1, clientX: 120 }));
    expect(onSeek).toHaveBeenLastCalledWith(30);
    document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    expect(onScrubChange).toHaveBeenLastCalledWith(false);
  });

  it('names muted and locked state on the tile and opens every control in a panel', async () => {
    const handlers = { onToggleMute: vi.fn(), onToggleLock: vi.fn(), onToggleDuck: vi.fn(), onGainCommit: vi.fn(), onTrackAudioAction: vi.fn(), onSelectTrack: vi.fn() };
    const el = await render(<TrackHeader track={{ ...music, muted: true, locked: true }} {...handlers} />);
    const tile = el.querySelector<HTMLButtonElement>('button[aria-label="Music track (muted, locked)"]');
    expect(tile?.getAttribute('aria-expanded')).toBe('false');

    await click(tile);
    expect(handlers.onSelectTrack).toHaveBeenCalledWith('m1');
    expect(tile!.getAttribute('aria-expanded')).toBe('true');
    // A locked track cannot take new audio, so the panel offers only its toggles and volume.
    expect(document.querySelector('[data-audio-action]')).toBeNull();
    await click(document.querySelector('button[aria-label="Unmute Music"]'));
    await click(document.querySelector('button[aria-label="Unlock Music"]'));
    await click(document.querySelector('button[aria-label="Duck music under voice"]'));
    expect(handlers.onToggleMute).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleLock).toHaveBeenCalledTimes(1);
    expect(handlers.onToggleDuck).toHaveBeenCalledTimes(1);
  });

  it('commits volume once on release, not on every step of a drag', async () => {
    const onGainCommit = vi.fn();
    const el = await render(<TrackHeader track={music} onGainCommit={onGainCommit} />);
    await click(el.querySelector('button[aria-label="Music track"]'));
    const slider = document.querySelector<HTMLInputElement>('input[aria-label="Music gain"]')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    for (const v of ['-5', '-4', '-3']) {
      await act(async () => { setValue.call(slider, v); slider.dispatchEvent(new Event('input', { bubbles: true })); });
    }
    expect(onGainCommit).not.toHaveBeenCalled();
    expect(panel()!.textContent).toContain('-3 dB');
    await act(async () => slider.dispatchEvent(new Event('pointerup', { bubbles: true })));
    expect(onGainCommit).toHaveBeenCalledTimes(1);
    expect(onGainCommit).toHaveBeenCalledWith('m1', -3);
  });

  it('routes audio actions and closes on choice, Escape or a press outside', async () => {
    const onTrackAudioAction = vi.fn();
    const el = await render(<TrackHeader track={music} onTrackAudioAction={onTrackAudioAction} />);
    const tile = el.querySelector<HTMLButtonElement>('button[aria-label="Music track"]')!;

    await click(tile);
    await click(document.querySelector('[data-audio-action="voice"]'));
    expect(onTrackAudioAction).toHaveBeenCalledWith(music, 'voice');
    expect(panel()).toBeNull();

    await click(tile);
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(panel()).toBeNull();

    await click(tile);
    await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    expect(panel()).toBeNull();

    // Pressing the tile again toggles the panel shut instead of re-opening it.
    await click(tile);
    await click(tile);
    expect(panel()).toBeNull();
  });
});

describe('Add panel', () => {
  it('uses the same track choices from the timeline rail and restores focus after adding', async () => {
    const onAdd = vi.fn();
    const trackCreation = { tracks: [music], onAdd };
    const el = await render(<>
      <AddMenu placement="above" compact={false} motionOpen={false} trackCreation={trackCreation} />
      <NewTrackLane contentWidthPx={1000} pxPerFrame={4} dragPreview={null} trackCreation={trackCreation} />
    </>);
    const picker = () => document.querySelector('[role="menu"][aria-label="Add track"]');
    const choices = () => [...picker()!.querySelectorAll('[role="menuitem"]')];
    const add = el.querySelector('button[aria-label="Add to cut"]');
    await click(add);
    await click(document.querySelector('[role="menuitem"][aria-label="Track"]'));
    const toolbarOptions = choices().slice(1).map((item) => [item.textContent, item.hasAttribute('disabled')]);
    await click(add);

    const laneButton = el.querySelector('[data-new-track-lane] button[aria-haspopup="menu"]');
    await click(laneButton);
    expect(choices().map((item) => [item.textContent, item.hasAttribute('disabled')])).toEqual(toolbarOptions);
    await click(choices().find((item) => item.textContent === 'Voice') ?? null);
    expect(onAdd).toHaveBeenCalledExactlyOnceWith('voice');
    expect(picker()).toBeNull();
    expect(document.activeElement).toBe(laneButton);
  });

  it('offers motion, music, voice and media as tiles and routes each', async () => {
    const onToggleMotion = vi.fn();
    const onGenerateAudio = vi.fn();
    const onImportMedia = vi.fn();
    const el = await render(
      <AddMenu placement="above" compact={false} motionOpen onToggleMotion={onToggleMotion} onGenerateAudio={onGenerateAudio} onImportMedia={onImportMedia} />,
    );
    const open = () => click(el.querySelector('button[aria-label="Add to cut"]'));
    await open();
    const items = [...document.querySelectorAll('[role="menu"][aria-label="Add to cut"] [role^="menuitem"]')].map((i) => i.getAttribute('aria-label'));
    expect(items).toEqual(['Motion', 'Music', 'Voice', 'Media']);
    expect(document.querySelector('[role="menu"] [aria-label="Motion"]')!.getAttribute('aria-checked')).toBe('true');

    await click(document.querySelector('[role="menu"] [aria-label="Music"]'));
    expect(onGenerateAudio).toHaveBeenLastCalledWith('music');
    expect(document.querySelector('[role="menu"]')).toBeNull();
    await open();
    await click(document.querySelector('[role="menu"] [aria-label="Voice"]'));
    expect(onGenerateAudio).toHaveBeenLastCalledWith('voice');
    await open();
    await click(document.querySelector('[role="menu"] [aria-label="Media"]'));
    expect(onImportMedia).toHaveBeenCalledTimes(1);
    await open();
    await click(document.querySelector('[role="menu"] [aria-label="Motion"]'));
    expect(onToggleMotion).toHaveBeenCalledTimes(1);
  });

  it('shows only what the host can do, and nothing when it can do nothing', async () => {
    const el = await render(<AddMenu placement="below" compact motionOpen={false} onImportMedia={() => {}} />);
    await click(el.querySelector('button[aria-label="Add to cut"]'));
    expect([...document.querySelectorAll('[role="menu"][aria-label="Add to cut"] [role^="menuitem"]')].map((i) => i.getAttribute('aria-label'))).toEqual(['Media']);
    await act(async () => root!.render(<AddMenu placement="below" compact motionOpen={false} />));
    expect(el.querySelector('button[aria-label="Add to cut"]')).toBeNull();
  });
});

describe('viewer sizing', () => {
  it('fits the film aspect to the dock height under a cap, and to both sides when expanded', async () => {
    const { dockViewerWidthCss, fitViewerWidthCss } = await import('../model/layout.js');
    expect(dockViewerWidthCss(400, 1920, 1080)).toBe('min(400px, calc((100cqh - 16px) * 1920 / 1080 + 16px))');
    expect(dockViewerWidthCss(160, 1080, 1920)).toBe('min(160px, calc((100cqh - 16px) * 1080 / 1920 + 16px))');
    expect(fitViewerWidthCss(1080, 1350)).toBe('min(100cqw, calc(100cqh * 1080 / 1350))');
  });
});
