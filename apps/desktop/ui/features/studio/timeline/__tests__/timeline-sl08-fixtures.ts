import * as Y from 'yjs';
import { createProjectDoc, type ProjectDoc } from '@exec-studio/sync';

export const SL08_PROJECT_A = 'cp_11111111-1111-1111-1111-111111111111';
export const SL08_PROJECT_B = 'cp_22222222-2222-2222-2222-222222222222';
export const SL08_VID_HASH = 'a'.repeat(40);
export const SL08_IMG_HASH = 'b'.repeat(40);
export const SL08_AUD_HASH = 'c'.repeat(40);

export function mockRect(left: number, top: number, width: number, height: number): () => DOMRect {
  return () => ({
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON: () => ({}),
  });
}

export function seedProjectMedia(project: ProjectDoc): void {
  project.media.set(
    SL08_VID_HASH,
    new Y.Map<unknown>([
      ['kind', 'video'], ['hash', SL08_VID_HASH], ['ext', 'mp4'], ['mime', 'video/mp4'],
      ['bytes', 500_000], ['width', 1920], ['height', 1080], ['source', 'imported'], ['durationMs', 4000], ['hasAudio', true],
    ]),
  );
  project.media.set(
    SL08_IMG_HASH,
    new Y.Map<unknown>([
      ['kind', 'image'], ['hash', SL08_IMG_HASH], ['ext', 'png'], ['mime', 'image/png'],
      ['bytes', 20_000], ['width', 1080], ['height', 1080], ['source', 'imported'],
    ]),
  );
  project.media.set(
    SL08_AUD_HASH,
    new Y.Map<unknown>([
      ['kind', 'audio'], ['hash', SL08_AUD_HASH], ['ext', 'mp3'], ['mime', 'audio/mpeg'],
      ['bytes', 30_000], ['width', 0], ['height', 0], ['source', 'imported'], ['durationMs', 6000],
    ]),
  );
}

export function createSeededTimelineProject(id = SL08_PROJECT_A, title = 'Cut', withGap = false): ProjectDoc {
  const project = createProjectDoc({ id, title });
  seedProjectMedia(project);
  project.doc.transact(() => {
    const tl = project.doc.getMap('timeline');
    tl.set('settings', new Y.Map<unknown>([['width', 1920], ['height', 1080], ['fps', 30]]));
    const order = new Y.Array<string>();
    order.insert(0, ['v1']);
    tl.set('trackOrder', order);
    const tracks = new Y.Map<Y.Map<unknown>>();
    tracks.set('v1', new Y.Map<unknown>([['kind', 'video'], ['name', 'Video 1'], ['muted', false], ['locked', false], ['gainDb', 0]]));
    tl.set('tracks', tracks);
    const clips = new Y.Map<Y.Map<unknown>>();
    clips.set('c1', new Y.Map<unknown>([
      ['type', 'media'], ['track', 'v1'], ['start', withGap ? 30 : 0], ['dur', 90], ['name', 'Opening'],
      ['mediaKind', 'video'], ['src', JSON.stringify({ hash: SL08_VID_HASH, ext: 'mp4', durationMs: 4000, hasAudio: true })],
      ['inMs', 0], ['speed', 1], ['gain', 1], ['fadeInF', 0], ['fadeOutF', 0], ['fit', 'cover'], ['muteSource', false],
    ]));
    tl.set('clips', clips);
  });
  return project;
}
