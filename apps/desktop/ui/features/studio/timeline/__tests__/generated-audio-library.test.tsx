import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { Timeline } from 'exec-video/model';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { StudioGenerationEvent } from '../../../../platform/tauri/studio/activity.js';
import { AssetsTray } from '../components/AssetsTray.js';
import { placeGeneratedAudio } from '../model/generated-audio-placement.js';

const mock = vi.hoisted(() => ({ list: vi.fn(), materialize: vi.fn(), on: vi.fn(), lease: vi.fn() }));
vi.mock('../../../../platform/tauri/studio/media-lease.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../platform/tauri/studio/media-lease.js')>(),
  studioMediaLease: mock.lease,
}));
vi.mock('../../../../platform/tauri/studio/generated-audio.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../platform/tauri/studio/generated-audio.js')>(),
  studioGeneratedAudioList: mock.list,
  studioGeneratedAudioImport: mock.materialize,
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: mock.on }));

const music = { id: '1795340000000-' + 'a'.repeat(32), kind: 'music', durationMs: 800, createdAt: 1795340000000 };
const audio = { hash: 'a'.repeat(40), ext: 'mp3', durationMs: music.durationMs };
const voice = { ...music, id: '1795340000000-' + 'b'.repeat(32), kind: 'voice' };
const effect = { ...music, id: '1795340000000-' + 'c'.repeat(32), kind: 'sfx' };
let container: HTMLDivElement;
let root: Root;
let listener: (ev: Partial<StudioGenerationEvent>) => void;
const stop = vi.fn();

beforeEach(() => {
  mock.list.mockReset().mockResolvedValue({ items: [music, voice, effect], nextCursor: null });
  mock.materialize.mockReset().mockResolvedValue(audio);
  mock.lease.mockReset().mockResolvedValue({ token: 'f'.repeat(64), expiresInMs: 60_000 });
  mock.on.mockReset().mockImplementation(async (_event, receive) => {
    listener = receive;
    return stop;
  });
  stop.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const button = (name: string) => Array.from(container.querySelectorAll('button'))
  .find((item) => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name);
const click = async (name: string) => {
  const element = button(name);
  expect(element, `Button "${name}"`).toBeDefined();
  await act(async () => element?.click());
};

it('loads saved Music, Voice, and SFX in the Media tray and imports by ID into the current video', async () => {
  const onPlace = vi.fn(async () => true);
  const scope = { clientId: 'current-client', onPlace };
  await act(async () => root.render(<AssetsTray projectId="current-project" assets={[]} onAddAsset={() => {}} generatedAudio={scope} />));
  expect(mock.list).not.toHaveBeenCalled();
  await click('Generated');
  expect(mock.list).toHaveBeenCalledExactlyOnceWith({ project_id: 'current-project', client_id: 'current-client' }, undefined);
  expect(button('Add music to timeline')).toBeDefined();
  expect(button('Add voiceover to timeline')).toBeDefined();
  expect(button('Add sound effect to timeline')).toBeDefined();
  await click('Add voiceover to timeline');
  expect(mock.materialize).toHaveBeenCalledExactlyOnceWith({
    project_id: 'current-project', client_id: 'current-client',
  }, voice.id);
  expect(onPlace).toHaveBeenCalledExactlyOnceWith('voice', audio);

  mock.list.mockResolvedValue({ items: [music, voice, effect, { ...music, id: 'new' }], nextCursor: null });
  await act(async () => listener({ projectId: 'another-open-project', state: 'done' }));
  expect(container.querySelectorAll('li')).toHaveLength(4);
  await click('This video');
  expect(stop).toHaveBeenCalledOnce();
});

it('never places on a different project when a copy completes after a switch', async () => {
  let finish: (value: typeof audio) => void = () => {};
  mock.materialize.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  const onPlace = vi.fn(async () => true);
  const nextPlace = vi.fn(async () => true);
  const view = (projectId: string, handler: typeof onPlace) =>
    <AssetsTray projectId={projectId} assets={[]} onAddAsset={() => {}} generatedAudio={{ clientId: 'client', onPlace: handler }} />;
  await act(async () => root.render(view('original', onPlace)));
  await click('Generated');
  await click('Add music to timeline');
  await act(async () => root.render(view('different', nextPlace)));
  await act(async () => finish(audio));
  expect(onPlace).not.toHaveBeenCalled();
  expect(nextPlace).not.toHaveBeenCalled();
});

it('uses matching audio tracks, skips locked tracks, and places a real media source', () => {
  const timeline = {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [{ id: 'locked', kind: 'voice', locked: true }, { id: 'music', kind: 'music' }],
    clips: [{ track: 'music', start: 12, dur: 30 }],
  } as Timeline;
  expect(placeGeneratedAudio(timeline, 'music', audio)).toEqual([
    { op: 'place', track: 'music', start: 42, clip: { type: 'media', mediaKind: 'audio', name: 'Music', dur: 24, src: audio } },
  ]);
  expect(placeGeneratedAudio(timeline, 'voice', audio)[0]).toMatchObject({ op: 'track_add', kind: 'voice', name: 'Voiceover' });
  expect(placeGeneratedAudio(timeline, 'sfx', audio)[0]).toMatchObject({ op: 'track_add', kind: 'sfx', name: 'Sound effect' });
});

const PROJECT = 'cp_12345678-1234-1234-1234-123456789abc';

function mockAudio() {
  const elements: HTMLMediaElement[] = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(async function (this: HTMLMediaElement) {
    elements.push(this);
    this.dispatchEvent(new Event('playing'));
  });
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  return { elements, pause };
}

it('auditions generated tracks, shows elapsed time and circular progress, and pauses without importing', async () => {
  const playback = mockAudio();
  const onPlace = vi.fn(async () => true);
  await act(async () => root.render(<AssetsTray projectId={PROJECT} assets={[]} onAddAsset={() => {}}
    generatedAudio={{ clientId: 'client', onPlace }} />));
  await click('Generated');
  await click('Play Music');
  const player = playback.elements[0]!;
  expect(player.src).toBe(`exec-studio://${PROJECT}/generated-audio/${music.id}`);
  await act(async () => {
    player.currentTime = 0.4;
    player.dispatchEvent(new Event('timeupdate'));
  });
  expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('0.4');
  expect(container.textContent).toContain('0.4s / 0.8s');
  await click('Pause Music');
  expect(playback.pause).toHaveBeenCalledTimes(1);
  expect(button('Resume Music')).toBeDefined();
  await click('Resume Music');
  expect(playback.elements[1]).toBe(player);
  expect(player.currentTime).toBe(0.4);

  await click('Play Voiceover');
  expect(player.hasAttribute('src')).toBe(false);
  expect(button('Play Music')).toBeDefined();
  const voicePlayer = playback.elements[2]!;
  await click('This video');
  expect(voicePlayer.hasAttribute('src')).toBe(false);
  expect(mock.materialize).not.toHaveBeenCalled();
  expect(onPlace).not.toHaveBeenCalled();
});

it('leases imported audio only when requested and discards a pending preview when hidden', async () => {
  const playback = mockAudio();
  const asset = { ...audio, mediaKind: 'audio', name: 'Imported voice' } as const;
  const scope = { clientId: 'client' };
  const view = (previewEnabled: boolean) => <AssetsTray projectId={PROJECT} assets={[asset]} onAddAsset={() => {}}
    generatedAudio={scope} previewEnabled={previewEnabled} />;
  await act(async () => root.render(view(true)));
  expect(mock.lease).not.toHaveBeenCalled();
  await click('Play Imported voice');
  expect(mock.lease).toHaveBeenCalledExactlyOnceWith({ project_id: PROJECT, hash: asset.hash });
  const player = playback.elements[0]!;
  expect(player.src).toBe(`exec-studio://${PROJECT}/${asset.hash}.mp3?lease=${'f'.repeat(64)}`);
  await act(async () => player.dispatchEvent(new Event('ended')));
  expect(button('Play Imported voice')).toBeDefined();
  expect(player.hasAttribute('src')).toBe(false);

  let resolve!: (lease: { token: string; expiresInMs: number }) => void;
  mock.lease.mockReturnValueOnce(new Promise((accept) => { resolve = accept; }));
  await click('Play Imported voice');
  await act(async () => root.render(view(false)));
  await act(async () => resolve({ token: 'e'.repeat(64), expiresInMs: 60_000 }));
  expect(playback.elements).toHaveLength(1);
});

it('renews expired project audio access on resume and stops when the row disappears', async () => {
  const playback = mockAudio();
  const asset = { ...audio, mediaKind: 'audio', name: 'Imported voice' } as const;
  const view = (assets: readonly [typeof asset] | []) =>
    <AssetsTray projectId={PROJECT} assets={assets} onAddAsset={() => {}} />;
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  await act(async () => root.render(view([asset])));
  await click('Play Imported voice');
  const player = playback.elements[0]!;
  await act(async () => { player.currentTime = 0.4; });
  await click('Pause Imported voice');

  clock.mockReturnValue(62_000);
  mock.lease.mockResolvedValueOnce({ token: 'e'.repeat(64), expiresInMs: 60_000 });
  await click('Resume Imported voice');
  expect(mock.lease).toHaveBeenCalledTimes(2);
  expect(player.src).toContain(`?lease=${'e'.repeat(64)}`);
  expect(player.currentTime).toBe(0.4);

  await act(async () => root.render(view([])));
  expect(player.hasAttribute('src')).toBe(false);
  expect(container.querySelector('[role="progressbar"]')).toBeNull();
});
