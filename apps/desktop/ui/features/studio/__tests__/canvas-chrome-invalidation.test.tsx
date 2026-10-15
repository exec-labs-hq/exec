import * as Y from 'yjs';
import { act, Profiler, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { projectDocFrom } from '@exec-studio/sync';
import { CanvasChrome } from '../components/chrome/CanvasChrome.js';
import { GenerationRetryLayer } from '../components/overlay/GenerationRetryLayer.js';
import { createGenerationOverlayOwner } from '../runtime/generation-overlay-owner.js';
import type { CanvasChromeProps } from '../model/chrome.js';
import { createChromeFixture, fakeSession, tab, workspace, type ChromeFixture } from './support/chrome-fixture.js';

const reads = vi.hoisted(() => ({ layers: vi.fn(), selection: vi.fn() }));
vi.mock('@exec-studio/input/layers/model', async original => {
  const actual = await original<typeof import('@exec-studio/input/layers/model')>();
  reads.layers.mockImplementation(actual.buildLayerTreeModel);
  return { ...actual, buildLayerTreeModel: reads.layers };
});
vi.mock('../model/selection.js', async original => {
  const actual = await original<typeof import('../model/selection.js')>();
  reads.selection.mockImplementation(actual.selectedNodes);
  return { ...actual, selectedNodes: reads.selection };
});
vi.mock('../../../platform/tauri/events.js', () => ({ on: async () => () => {} }));

const theme = { edge: 'e', wash: 'w', muted: 'm', destructive: 'd', sweep: 's', sweepMs: 1, fadeMs: 1, reducedMotion: false };
const fixtures: ChromeFixture[] = [];
const documents: Y.Doc[] = [];
let fixture: ChromeFixture;
let retryPane: HTMLElement;
let commits: number;
const current = { session: fakeSession().session };
const Provider = workspace(current);
const idle = () => {};
const resolved = async () => {};
const chromeProps = (view: CanvasChromeProps['view']): CanvasChromeProps => ({
  tab, view, input: null, bottomInset: 0, hidden: false, showRulers: false,
  presetsOpen: false, contextMenu: null, onDismissContextMenu: idle,
  panels: { left: true, inspector: true, focus: 'inspector' }, onTogglePanel: idle,
  onToggleChrome: idle, onToggleRulers: idle, onOpenPresets: idle, onDismissPresets: idle,
  onCreatePreset: idle, onImport: resolved, onCopySelection: resolved, onPasteAt: resolved,
  onSettle: resolved, onClose: idle, onObstaclesChange: idle,
});
function createFixture() {
  const next = createChromeFixture();
  fixtures.push(next);
  return next;
}
async function mount(view = fixture.view, retry?: ReactNode) {
  // Direct Chrome composition: the existing Live fixture would independently
  // invalidate its children on every viewport event and hide this owning boundary.
  await act(async () => fixture.root.render(<Provider>
    <Profiler id="chrome" onRender={() => { commits++; }}><CanvasChrome {...chromeProps(view)} /></Profiler>
    {retry}
  </Provider>));
}
const query = (label: string) => fixture.container.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  reads.layers.mockClear();
  reads.selection.mockClear();
  commits = 0;
  fixture = createFixture();
  retryPane = document.createElement('section');
  document.body.append(retryPane);
});
afterEach(async () => {
  for (const owned of fixtures.splice(0)) await owned.dispose();
  for (const document of documents.splice(0)) document.destroy();
  retryPane.remove();
  vi.unstubAllGlobals();
});

test('pan and zoom preserve document panels while actual zoom and retry positions update', async () => {
  const { editor } = fixture;
  const node = editor.graph.createNode('RECTANGLE', editor.state.currentPageId,
    { name: 'Placeholder', x: 100, y: 100, width: 200, height: 200 });
  const document = new Y.Doc();
  documents.push(document);
  const project = projectDocFrom(document);
  project.generations.set('generation', new Y.Map(Object.entries({
    id: 'generation', prompt: 'Sunrise', total: 1, state: 'failed',
    request: { prompt: 'Sunrise', count: 1, refs: [], mode: 'create' }, placement: { placeholders: [node.id] },
  })));
  const owner = createGenerationOverlayOwner(project, () => theme, () => 0);
  await mount(fixture.view, <GenerationRetryLayer editor={editor} owner={owner} pane={{ current: retryPane }}
    retry={{ retry: async () => 'started', pending: null, notice: null }} canEdit={() => true} />);
  const retry = () => fixture.container.querySelector<HTMLElement>('[data-testid="generation-retry-layer"] > div')!;
  const inspector = query('Canvas inspector').innerHTML;
  const toolbar = query('Canvas tools').innerHTML;
  expect(retry().style.left).toBe('200px');
  reads.layers.mockClear();
  reads.selection.mockClear();
  await act(async () => editor.pan(30, 20));
  expect(retry().style.left).toBe('230px');
  expect(retry().style.top).toBe('220px');
  expect(query('Canvas zoom').textContent).toBe('100%');
  expect(reads.layers).not.toHaveBeenCalled();
  expect(reads.selection).not.toHaveBeenCalled();
  expect(query('Canvas inspector').innerHTML).toBe(inspector);
  expect(query('Canvas tools').innerHTML).toBe(toolbar);
  await act(async () => editor.setZoomAroundPoint(2, 0, 0));
  expect(query('Canvas zoom').textContent).toBe('200%');
  expect(retry().style.left).toBe('460px');
  expect(retry().style.top).toBe('440px');
  expect(reads.layers).not.toHaveBeenCalled();
  expect(reads.selection).not.toHaveBeenCalled();
});

test('node, selection, page and tool changes still update the actual panels', async () => {
  const { editor } = fixture;
  const first = editor.graph.createNode('RECTANGLE', editor.state.currentPageId,
    { name: 'First layer', width: 100, height: 80 });
  await mount();
  reads.layers.mockClear();
  await act(async () => editor.graph.updateNode(first.id, { name: 'Renamed layer' }));
  expect(query('Canvas layers').textContent).toContain('Renamed layer');
  expect(reads.layers).toHaveBeenCalled();
  await act(async () => editor.select([first.id]));
  expect(query('Canvas inspector').textContent).toContain('Renamed layer');
  await act(async () => editor.setTool('HAND'));
  expect(query('Hand (H)').getAttribute('aria-pressed')).toBe('true');
  const page = editor.graph.addPage('Other page');
  editor.graph.createNode('RECTANGLE', page.id, { name: 'Other layer', width: 20, height: 20 });
  await act(async () => editor.switchPage(page.id));
  expect(query('Canvas layers').textContent).toContain('Other layer');
  expect(query('Canvas layers').textContent).not.toContain('Renamed layer');
  expect(query('Canvas inspector').textContent).toContain('Select a layer');
});

test('replacement and unmount retire subscriptions to the captured editor', async () => {
  await mount();
  const old = fixture.editor;
  const replacement = createFixture();
  await mount(replacement.view);
  reads.layers.mockClear();
  const before = commits;
  await act(async () => { old.pan(10, 20); old.setTool('HAND'); });
  expect(commits).toBe(before);
  expect(reads.layers).not.toHaveBeenCalled();
  expect(query('Hand (H)').getAttribute('aria-pressed')).toBe('false');
  await act(async () => replacement.editor.setTool('HAND'));
  expect(query('Hand (H)').getAttribute('aria-pressed')).toBe('true');
  await act(async () => fixture.root.unmount());
  const retired = commits;
  await act(async () => { replacement.editor.pan(20, 30); replacement.editor.setTool('SELECT'); });
  expect(commits).toBe(retired);
});
