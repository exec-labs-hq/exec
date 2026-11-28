import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { createProjectDoc } from '@exec-studio/sync';
import DockShell from '../components/DockShell.js';
import { clearTimelineDockMemory, rememberTimelineState } from '../model/timeline-state.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const projectId = 'cp_11111111-1111-1111-1111-111111111111';
const fragment = '<template><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">Film</div></template>';
let cleanup = async () => {};

afterEach(async () => {
  await cleanup();
  clearTimelineDockMemory();
  vi.restoreAllMocks();
});

async function mount(access: 'read' | 'write' = 'write') {
  vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(fragment));
  const project = createProjectDoc({ id: projectId, title: 'Imported film' });
  const timeline = project.doc.getMap('timeline');
  timeline.set('settings', new Y.Map<unknown>([['width', 1280], ['height', 720], ['fps', 30]]));
  const order = new Y.Array<string>();
  order.push(['motion']);
  timeline.set('trackOrder', order);
  timeline.set('tracks', new Y.Map([['motion', new Y.Map<unknown>([['kind', 'motion'], ['name', 'Motion']])]]));
  const clips = new Y.Map<Y.Map<unknown>>();
  timeline.set('clips', clips);
  const beats = [
    { id: 'intro', label: 'Intro', startMs: 0, durationMs: 1000 },
    { id: 'reveal', label: 'Reveal', startMs: 1000, durationMs: 2000 },
  ];
  for (const [id, start, dur, group] of [
    ['film', 0, 30, 'grp_film'], ['split', 30, 60, 'grp_film'], ['independent', 90, 30, 'grp_other'],
    ['plain', 120, 30, null], ['overlay', 150, 30, 'grp_film'],
  ] as const) {
    const clip = new Y.Map<unknown>([
      ['type', 'motion'], ['track', 'motion'], ['start', start], ['dur', dur], ['name', id], ['blockId', null],
      ['source', JSON.stringify({ hash: 'a'.repeat(40), ext: 'html' })], ['revision', 1], ['scope', 'full'],
      ['params', '{"headline":"Film"}'], ['paramDefs', '[{"key":"headline","label":"Headline","type":"text","default":"Film"}]'], ['assets', '{}'],
    ]);
    clips.set(id, clip);
    if (group) {
      clip.set('sourceGroupId', group);
      clip.set('sourcePath', id === 'overlay' ? 'index.html#watermark' : group + '.html');
      clip.set('sourceDurationMs', 3000);
      clip.set('inMs', id === 'split' ? 1000 : 0);
      clip.set('beats', JSON.stringify(beats));
    }
  }
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  cleanup = async () => { await act(async () => root.unmount()); container.remove(); project.doc.destroy(); };
  await act(async () => root.render(<DockShell projectId={projectId} clientId="client" project={project} mode="expanded" modeLocked editorMediaAccess={access} />));
  return { container, clips };
}

function doubleClick(target: HTMLElement) {
  return act(async () => { target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
}

it('opens the full source from a trimmed placement and preserves the parent timeline on return', async () => {
  rememberTimelineState(projectId, { playheadFrame: 45 });
  const { container } = await mount();
  const split = container.querySelector<HTMLElement>('[data-clip-id="split"]')!;
  await doubleClick(split);
  const focused = container.querySelector<HTMLElement>('[data-testid="imported-composition-editor"]');
  expect(focused).not.toBeNull();
  expect(focused!.querySelector('[aria-label="Source time"]')?.textContent).toBe('00:01:15');
  expect(focused!.querySelectorAll('[data-source-placement]')).toHaveLength(2);
  expect(focused!.querySelector('[data-source-placement="independent"]')).toBeNull();
  expect(focused!.querySelector('[aria-label="Reveal"]')).not.toBeNull();
  const intro = focused!.querySelector<HTMLButtonElement>('[aria-label="Intro"]')!;
  await act(async () => intro.click());
  expect(focused!.querySelector('[aria-label="Source time"]')?.textContent).toBe('00:00:00');
  await act(async () => { focused!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  expect(container.querySelector('[data-testid="imported-composition-editor"]')).toBeNull();
  expect(document.activeElement).toBe(split);
});

it('opens saved imports with Enter, keeps read-only controls disabled, and leaves ordinary blocks alone', async () => {
  const { container, clips } = await mount('read');
  const plain = container.querySelector<HTMLElement>('[data-clip-id="plain"]')!;
  await doubleClick(plain);
  expect(container.querySelector('[data-testid="imported-composition-editor"]')).toBeNull();
  await doubleClick(container.querySelector<HTMLElement>('[data-clip-id="overlay"]')!);
  expect(container.querySelector('[data-testid="imported-composition-editor"]')).toBeNull();
  await act(async () => { clips.get('film')!.delete('sourceGroupId'); clips.get('film')!.delete('beats'); });
  const first = container.querySelector<HTMLElement>('[data-clip-id="film"]')!;
  await act(async () => { first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  const focused = container.querySelector<HTMLElement>('[data-testid="imported-composition-editor"]');
  expect(focused).not.toBeNull();
  expect(focused!.querySelector('fieldset')?.disabled).toBe(true);
  expect(focused!.textContent).toContain('This source has no timed beats.');
});

it('continues to open native scene layers in the scene editor', async () => {
  const { container, clips } = await mount();
  await act(async () => {
    clips.get('plain')!.set('scene', JSON.stringify({ revision: 1, width: 1280, height: 720, layers: [] }));
  });
  await doubleClick(container.querySelector<HTMLElement>('[data-clip-id="plain"]')!);
  expect(container.querySelector('[data-testid="scene-editor"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="imported-composition-editor"]')).toBeNull();
});
