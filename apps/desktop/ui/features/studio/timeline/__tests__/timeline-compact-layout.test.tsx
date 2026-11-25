import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import DockShell from '../components/DockShell.js';
import { COMPACT_DOCK_WIDTH, PLAYER_COLUMN_COMPACT_WIDTH, PLAYER_COLUMN_WIDTH } from '../model/layout.js';
import { clearTimelineDockMemory, type TimelineUiMode } from '../model/timeline-state.js';
import { chooseAddItem, chooseTimelineOption, openTimelineOptions } from './timeline-options-helpers.js';
import { SL08_PROJECT_A, createSeededTimelineProject } from './timeline-sl08-fixtures.js';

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

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let rect: ReturnType<typeof vi.spyOn> | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
  root = host = undefined;
  rect?.mockRestore();
  clearTimelineDockMemory();
});

async function mountDock(width: number, mode: TimelineUiMode): Promise<HTMLElement> {
  rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { width, height: 400, left: 0, top: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) },
  );
  const project = createSeededTimelineProject(SL08_PROJECT_A, 'Cut');
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(
    <DockShell projectId={SL08_PROJECT_A} clientId="c1" project={project} height={240} mode={mode}
      onHeightChange={() => {}} />,
  ));
  return host;
}

const q = (el: ParentNode, id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const playerColumnWidth = (el: ParentNode) => `${q(el, 'timeline-dock-viewer')!.dataset.viewerCap}px`;
const menuItems = (el: ParentNode) => [...(el.ownerDocument ?? document).querySelectorAll('[role="menu"][aria-label="Timeline options"] [role^="menuitem"]')].map((i) => i.textContent?.trim());

describe('timeline dock in a narrow pane', () => {
  it('keeps every bar control reachable and moves the rest into one options menu', async () => {
    const el = await mountDock(COMPACT_DOCK_WIDTH - 260, 'dock');
    for (const label of ['Previous frame', 'Play', 'Next frame', 'Export video', 'Expand timeline', 'Timeline options']) {
      expect(el.querySelector(`button[aria-label="${label}"]`), label).not.toBeNull();
    }
    expect(el.querySelector('button[aria-label="Add to cut"]'), 'Add stays on the bar').not.toBeNull();
    for (const label of ['Toggle snapping', 'Toggle ripple edit', 'Zoom timeline in', 'Pop out player']) {
      expect(el.querySelector(`button[aria-label="${label}"]`), `${label} is not on the bar`).toBeNull();
    }
    await openTimelineOptions(el);
    expect(menuItems(el)).toEqual(['Mute preview', 'Snap to clips', 'Ripple delete', 'Inspector']);
    expect(document.querySelector('[role="menu"][aria-label="Timeline options"] button[aria-label="Zoom timeline in"]')).not.toBeNull();
  });

  it('caps the viewer width and the Export label, but not in a wide pane', async () => {
    const narrow = await mountDock(COMPACT_DOCK_WIDTH - 1, 'dock');
    expect(playerColumnWidth(narrow)).toBe(`${PLAYER_COLUMN_COMPACT_WIDTH}px`);
    expect(narrow.querySelector('button[aria-label="Export video"] span')!.className).toContain('sr-only');
    await act(async () => root!.unmount());
    host!.remove();
    rect!.mockRestore();

    const wide = await mountDock(COMPACT_DOCK_WIDTH, 'dock');
    expect(playerColumnWidth(wide)).toBe(`${PLAYER_COLUMN_WIDTH}px`);
    expect(wide.querySelector('button[aria-label="Export video"] span')!.className).not.toContain('sr-only');
  });

  it('overlays one side panel at a time instead of squeezing the tracks', async () => {
    const el = await mountDock(460, 'dock');
    expect(q(el, 'timeline-inspector-panel')).toBeNull();

    await chooseTimelineOption(el, 'Inspector');
    expect(q(el, 'timeline-inspector-panel')!.parentElement!.className).toContain('absolute');
    expect(q(el, 'timeline-block-gallery')).toBeNull();

    await chooseAddItem(el, 'Motion');
    expect(q(el, 'timeline-block-gallery')!.parentElement!.className).toContain('absolute');
    expect(q(el, 'timeline-inspector-panel')).toBeNull();

    await chooseAddItem(el, 'Motion');
    expect(q(el, 'timeline-block-gallery')).toBeNull();
  });

  it('puts panels side by side in a wide dock', async () => {
    const el = await mountDock(COMPACT_DOCK_WIDTH + 200, 'dock');
    await chooseTimelineOption(el, 'Inspector');
    await chooseAddItem(el, 'Motion');
    expect(q(el, 'timeline-inspector-panel')).not.toBeNull();
    expect(q(el, 'timeline-block-gallery')).not.toBeNull();
    expect(q(el, 'timeline-inspector-panel')!.parentElement!.className).not.toContain('absolute');
  });

  it('expanded: shows media and inspector only on request, and keeps the stage clear by default', async () => {
    const narrow = await mountDock(460, 'expanded');
    expect(q(narrow, 'timeline-assets-tray')).toBeNull();
    expect(q(narrow, 'timeline-inspector-panel')).toBeNull();
    expect(q(narrow, 'timeline-player-surface')).not.toBeNull();

    await chooseTimelineOption(narrow, 'Media library');
    expect(q(narrow, 'timeline-assets-tray')).not.toBeNull();
    await chooseTimelineOption(narrow, 'Inspector');
    expect(q(narrow, 'timeline-assets-tray')).toBeNull();
    expect(q(narrow, 'timeline-inspector-panel')).not.toBeNull();
    await act(async () => root!.unmount());
    host!.remove();
    rect!.mockRestore();

    const wide = await mountDock(COMPACT_DOCK_WIDTH + 200, 'expanded');
    expect(q(wide, 'timeline-assets-tray')).toBeNull();
    expect(q(wide, 'timeline-inspector-panel')).toBeNull();
    await openTimelineOptions(wide);
    expect(menuItems(wide)).not.toContain('Media library');
    expect(menuItems(wide)).toContain('Inspector');
  });

  it('opens popovers over the canvas from the dock and below the bar when expanded', async () => {
    const dock = await mountDock(460, 'dock');
    expect((await openTimelineOptions(dock)).dataset.placement).toBe('above');
    await act(async () => root!.unmount());
    host!.remove();
    rect!.mockRestore();

    const expanded = await mountDock(460, 'expanded');
    expect((await openTimelineOptions(expanded)).dataset.placement).toBe('below');
  });

  it('closes the options menu on Escape and on an outside press', async () => {
    const el = await mountDock(460, 'dock');
    const menu = await openTimelineOptions(el);
    await act(async () => { menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(document.querySelector('[role="menu"]')).toBeNull();

    await openTimelineOptions(el);
    await act(async () => { document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); });
    expect(document.querySelector('[role="menu"]')).toBeNull();
  });
});
