import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import {
  TimelineToggle,
  clearTimelineDockMemory,
  projectHasTimelineOrMedia,
  recallTimelineState,
  useTimelineDockState,
} from '../public.js';
import DockShell from '../components/DockShell.js';

const native = vi.hoisted(() => ({
  lease: vi.fn(async () => ({ token: 'f'.repeat(64), expiresInMs: 60_000 })),
  deriveStatus: vi.fn(async () => ({})),
}));

vi.mock('../../../../platform/tauri/studio/media.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../platform/tauri/studio/media.js')>()),
  studioMediaLease: native.lease,
  studioMediaDeriveStatus: native.deriveStatus,
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROJECT_A = 'cp_11111111-1111-1111-1111-111111111111';
const PROJECT_B = 'cp_22222222-2222-2222-2222-222222222222';
const VIDEO_HASH = 'a'.repeat(40);

let root: Root | undefined;
let container: HTMLDivElement | undefined;

function mount(node: React.ReactNode): Promise<void> {
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  return act(async () => {
    root!.render(node);
  });
}

function seedTimeline(project: ReturnType<typeof createProjectDoc>): void {
  project.doc.transact(() => {
    const tl = project.doc.getMap('timeline');
    tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
    const order = new Y.Array<string>();
    order.insert(0, ['t_v1']);
    tl.set('trackOrder', order);
    const tracks = new Y.Map<Y.Map<unknown>>();
    tracks.set(
      't_v1',
      new Y.Map<unknown>([
        ['kind', 'video'],
        ['name', 'Video 1'],
        ['muted', false],
        ['locked', false],
        ['gainDb', 0],
      ]),
    );
    tl.set('tracks', tracks);
    const clips = new Y.Map<Y.Map<unknown>>();
    clips.set(
      'c_1',
      new Y.Map<unknown>([
        ['type', 'media'],
        ['track', 't_v1'],
        ['start', 0],
        ['dur', 150],
        ['name', 'Intro clip'],
        ['mediaKind', 'video'],
        ['src', JSON.stringify({ hash: VIDEO_HASH, ext: 'mp4', durationMs: 5000, w: 1920, h: 1080 })],
        ['inMs', 0],
        ['speed', 1],
        ['gain', 1],
        ['fadeInF', 0],
        ['fadeOutF', 0],
        ['fit', 'cover'],
        ['muteSource', false],
      ]),
    );
    tl.set('clips', clips);
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  container?.remove();
  container = undefined;
  clearTimelineDockMemory();
  vi.clearAllMocks();
});

describe('TimelineToggle and DockShell v0', () => {
  it('hides TimelineToggle until the project has a timeline or a video/audio/motion item', async () => {
    const project = createProjectDoc({ id: PROJECT_A, title: 'Blank canvas' });
    try {
      expect(projectHasTimelineOrMedia(project)).toBe(false);
      await mount(<TimelineToggle project={project} open={false} onToggle={() => {}} />);
      expect(container!.querySelector('button[aria-label="Toggle timeline"]')).toBeNull();

      await act(async () => {
        project.media.set(
          VIDEO_HASH,
          new Y.Map<unknown>([
            ['kind', 'video'],
            ['hash', VIDEO_HASH],
            ['ext', 'mp4'],
            ['mime', 'video/mp4'],
            ['bytes', 500_000],
            ['width', 1920],
            ['height', 1080],
            ['source', 'imported'],
          ]),
        );
      });
      expect(projectHasTimelineOrMedia(project)).toBe(true);
      expect(container!.querySelector('button[aria-label="Toggle timeline"]')).not.toBeNull();
    } finally {
      project.doc.destroy();
    }
  });

  it('persists open/close state per project and never mounts PlayerSurface while closed', async () => {
    const projectA = createProjectDoc({ id: PROJECT_A, title: 'Project A' });
    const projectB = createProjectDoc({ id: PROJECT_B, title: 'Project B' });
    seedTimeline(projectA);
    seedTimeline(projectB);

    function Harness({ initialId }: { initialId: string }) {
      const [pid, setPid] = useState(initialId);
      const current = pid === PROJECT_A ? projectA : projectB;
      const { open, setOpen, dockHeight, setDockHeight } = useTimelineDockState(pid, current);
      return (
        <div>
          <button type="button" data-testid="switch-b" onClick={() => setPid(PROJECT_B)}>
            Switch B
          </button>
          <button type="button" data-testid="switch-a" onClick={() => setPid(PROJECT_A)}>
            Switch A
          </button>
          <TimelineToggle project={current} open={open} onToggle={() => setOpen(!open)} />
          {open && (
            <DockShell
              projectId={pid}
              clientId="client-1"
              project={current}
              height={dockHeight}
              onHeightChange={setDockHeight}
              onClose={() => setOpen(false)}
            />
          )}
        </div>
      );
    }

    try {
      await mount(<Harness initialId={PROJECT_A} />);
      expect(container!.querySelector('hyperframes-player')).toBeNull();
      expect(container!.querySelector('[data-testid="timeline-dock"]')).toBeNull();

      const toggleBtn = container!.querySelector<HTMLButtonElement>('button[aria-label="Toggle timeline"]')!;
      await act(async () => toggleBtn.click());

      expect(recallTimelineState(PROJECT_A)?.open).toBe(true);
      expect(container!.querySelector('[data-testid="timeline-dock"]')).not.toBeNull();
      expect(container!.querySelector('hyperframes-player')).not.toBeNull();
      expect(container!.textContent).toContain('Video 1');
      expect(container!.textContent).toContain('Intro clip');
      expect(container!.textContent).toContain('00:00:00 / 00:05:00');

      await act(async () => container!.querySelector<HTMLButtonElement>('[data-testid="switch-b"]')!.click());
      expect(recallTimelineState(PROJECT_B)?.open ?? false).toBe(false);
      expect(container!.querySelector('hyperframes-player')).toBeNull();

      await act(async () => container!.querySelector<HTMLButtonElement>('[data-testid="switch-a"]')!.click());
      expect(container!.querySelector('hyperframes-player')).not.toBeNull();

      await act(async () => container!.querySelector<HTMLButtonElement>('button[aria-label="Close timeline"]')!.click());
      expect(container!.querySelector('hyperframes-player')).toBeNull();
      expect(recallTimelineState(PROJECT_A)?.open).toBe(false);
    } finally {
      projectA.doc.destroy();
      projectB.doc.destroy();
    }
  });
});
