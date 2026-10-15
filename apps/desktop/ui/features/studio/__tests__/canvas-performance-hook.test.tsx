import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Editor } from '@exec-studio/core/editor';
import { useCanvasSurface } from '../runtime/useCanvasSurface.js';
import { useCanvasPerformanceProbeForQa as useCanvasPerformanceProbe,
  useCanvasOpeningPhasesForQa } from '../runtime/useCanvasPerformanceProbeForQa.js';
import type { SessionOpeningStages } from '../model/session-opening.js';

type Probe = NonNullable<ReturnType<typeof useCanvasPerformanceProbe>['probe']>;
type Versions = { renderVersion: number; sceneVersion: number };
const driver = vi.hoisted(() => ({ probe: null as Probe | null, presents: [] as ((v: Versions) => void)[],
  scene: { fixture: 'nodes', nodes: 2000, imageNodes: 0, distinctHashes: 0, loadedHashes: 0, decodedHashes: 0,
    cssWidth: 1200, cssHeight: 800, backingWidth: 2400, backingHeight: 1600, dpr: 2,
    viewport: { panX: 7, panY: 9, zoom: 0.5 } },
}));
vi.mock('../runtime/canvaskit-loader.js', () => ({ loadStudioCanvasKit: () => Promise.resolve({}) }));
vi.mock('../runtime/canvas-performance-target.js', () => ({ canvasPerformanceTarget: (editor: Editor) => ({
  scene: () => driver.scene, identity: () => ({ pageId: editor.state.currentPageId, sceneVersion: editor.state.sceneVersion }),
  move: vi.fn(), restore: vi.fn(),
}) }));
vi.mock('@exec-studio/input', () => ({
  createCanvasInput: () => ({ attach: vi.fn(), detach: vi.fn(), settleInteractions: vi.fn(),
    onCursorChange: () => () => {}, onContextMenu: () => () => {} }),
  createCanvasSurface: () => ({
    mount(_canvas: HTMLCanvasElement, opts: { editor: Editor; onPresented: (v: Versions) => void }) {
      driver.presents.push(opts.onPresented);
      opts.onPresented({ renderVersion: 3, sceneVersion: opts.editor.state.sceneVersion });
    }, unmount: vi.fn(), requestRender: vi.fn(),
  }),
}));
const paint = { r: 0, g: 0, b: 0, a: 1 };
const theme = { getPresentationTheme: () => ({ floor: paint,
  rulers: { background: paint, tick: paint, text: paint, label: paint } }), registerRepaint: () => () => {} };
function View({ paneKey, editor, colorSpace = 'srgb', ready = false, getOpeningStages }: {
  paneKey: string; editor: Editor; colorSpace?: 'srgb' | 'display-p3';
  ready?: boolean; getOpeningStages?: () => SessionOpeningStages | null;
}) {
  const { probe } = useCanvasPerformanceProbe(paneKey); driver.probe = probe;
  useCanvasOpeningPhasesForQa(probe, null, ready ? editor : null, getOpeningStages);
  const canvas = useCanvasSurface({ editor, colorSpace,
    theme,
    getCanEdit: () => true, isFocused: () => true, showRulers: false, obstacles: [],
    onActivate: vi.fn(), onContextMenu: vi.fn(), onImport: vi.fn(), onInputChange: vi.fn(),
    onInput: vi.fn(), onError: vi.fn(), registerInput: () => () => {},
    ...probe?.surface(editor),
  });
  return <canvas ref={canvas} />;
}
let root: Root;
let container: HTMLDivElement;
let now = 40;
const editor = () => ({ state: { currentPageId: 'private-page', sceneVersion: 2 } } as Editor);
beforeEach(() => {
  now = 40; vi.spyOn(performance, 'now').mockImplementation(() => now);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  driver.presents.length = 0; driver.probe = null;
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount()); container.remove(); vi.restoreAllMocks();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});
const render = async (element: ReactNode) => { await act(async () => root.render(element)); };

test.each(['color space', 'editor owner'])('actual %s remount retains pane evidence and fences late owners', async cause => {
  const firstEditor = editor();
  await render(<View paneKey="pane" editor={firstEditor} />);
  const owner = driver.probe!;
  const firstFlush = JSON.parse(owner.serialize()).firstFlush;
  await act(async () => { owner.start('pan'); now = 80; owner.cancel(); });
  const samples = JSON.parse(owner.serialize()).samples;
  expect(samples).toHaveLength(1);
  const late = driver.presents[0]!;
  now = 120;
  await render(<View paneKey="pane" editor={cause === 'editor owner' ? editor() : firstEditor}
    colorSpace={cause === 'color space' ? 'display-p3' : 'srgb'} />);
  expect(driver.probe).toBe(owner);
  expect(JSON.parse(owner.serialize()).firstFlush).toEqual(firstFlush);
  expect(JSON.parse(owner.serialize()).samples).toEqual(samples);
  expect(owner.getSnapshot().state).toBe('idle');
  const retained = owner.serialize(); late({ renderVersion: 99, sceneVersion: 99 });
  expect(owner.serialize()).toBe(retained);
  await act(async () => { expect(owner.start('zoom')).toBe(true); owner.cancel(); });
  expect(JSON.parse(owner.serialize()).samples).toHaveLength(2);
});

test('a new pane owner resets admission timing and never inherits another pane report', async () => {
  const firstEditor = editor(); await render(<View paneKey="first" editor={firstEditor} />);
  const first = driver.probe!;
  await act(async () => { first.start('pan'); first.cancel(); });
  now = 200;
  await render(<View paneKey="second" editor={editor()} />);
  expect(driver.probe).not.toBe(first);
  const report = JSON.parse(driver.probe!.serialize());
  expect(report.firstFlush.startedMs).toBe(200);
  expect(report.samples).toEqual([]);
  expect(first.getSnapshot().state).toBe('retired');
});

const opening = () => ({ setupMs: 10, nativeOpenMs: 20, snapshotApplyMs: 30, replicaCreateMs: 40, finalizeMs: 50 });
const recordedStages = (owner: Probe = driver.probe!) => JSON.parse(owner.serialize()).sessionStages;
const recordStages = (owner: Probe, value: SessionOpeningStages | null) =>
  (owner as Probe & { sessionStages?: (value: SessionOpeningStages | null) => void }).sessionStages?.(value);

test('only ready authority records a copied first complete set and surface reseeding preserves it', async () => {
  const actualEditor = editor();
  const values = opening();
  const getOpeningStages = vi.fn(() => values);
  await render(<View paneKey="stages" editor={actualEditor} getOpeningStages={getOpeningStages} />);
  expect(getOpeningStages).not.toHaveBeenCalled();
  expect(recordedStages()).toBeUndefined();
  await render(<View paneKey="stages" editor={actualEditor} ready getOpeningStages={getOpeningStages} />);
  const owner = driver.probe!;
  expect(recordedStages()).toEqual(opening());
  values.setupMs = 999;
  expect(recordedStages()).toEqual(opening());
  const firstFlush = JSON.parse(owner.serialize()).firstFlush;
  await act(async () => { owner.start('pan'); now = 80; owner.cancel(); });
  const samples = JSON.parse(owner.serialize()).samples;
  const late = driver.presents[0]!;
  now = 120;
  await render(<View paneKey="stages" editor={actualEditor} ready colorSpace="display-p3"
    getOpeningStages={() => ({ ...opening(), nativeOpenMs: 999 })} />);
  expect(recordedStages()).toEqual(opening());
  expect(JSON.parse(owner.serialize()).firstFlush).toEqual(firstFlush);
  expect(JSON.parse(owner.serialize()).samples).toEqual(samples);
  const retained = owner.serialize();
  late({ renderVersion: 99, sceneVersion: 99 });
  expect(owner.serialize()).toBe(retained);
});

test('invalid incomplete or negative stage values never occupy the first-complete slot', async () => {
  await render(<View paneKey="validation" editor={editor()} />);
  const owner = driver.probe!;
  for (const duration of [Number.NaN, Number.POSITIVE_INFINITY, -1, undefined]) {
    await act(async () => recordStages(owner, { ...opening(), nativeOpenMs: duration } as SessionOpeningStages));
    expect(recordedStages()).toBeUndefined();
  }
  await act(async () => recordStages(owner, opening()));
  expect(recordedStages()).toEqual(opening());
  await act(async () => recordStages(owner, { ...opening(), finalizeMs: 999 }));
  expect(recordedStages()).toEqual(opening());
});

test('pane replacement resets stages and retired owners refuse late stage delivery', async () => {
  const values = opening();
  await render(<View paneKey="old" editor={editor()} ready getOpeningStages={() => values} />);
  const old = driver.probe!;
  expect(recordedStages(old)).toEqual(values);
  now = 200;
  await render(<View paneKey="new" editor={editor()} />);
  expect(recordedStages()).toBeUndefined();
  const retained = old.serialize();
  recordStages(old, { ...values, finalizeMs: 999 });
  expect(old.serialize()).toBe(retained);
  expect(recordedStages()).toBeUndefined();
});
