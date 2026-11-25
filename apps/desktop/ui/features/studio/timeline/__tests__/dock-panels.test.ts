import { describe, expect, it } from 'vitest';
import { CLOSED_PANELS, visiblePanels, withPanel, type DockPanelState } from '../model/dock-panels.js';
import { placementClass, placementForMode } from '../model/popover-placement.js';

const all: DockPanelState = { assets: true, motion: true, storyboard: false, inspector: true };

describe('dock side panels', () => {
  it('shows every open panel in a wide dock', () => {
    expect(visiblePanels(all, false)).toBe(all);
    expect(withPanel(CLOSED_PANELS, 'motion', true, false)).toEqual({ ...CLOSED_PANELS, motion: true });
    expect(withPanel({ ...CLOSED_PANELS, motion: true }, 'inspector', true, false)).toEqual({ ...CLOSED_PANELS, motion: true, inspector: true });
  });

  it('shows one overlay in a compact dock, preferring the inspector then motion then media', () => {
    expect(visiblePanels(all, true)).toEqual({ ...CLOSED_PANELS, inspector: true });
    expect(visiblePanels({ ...all, inspector: false }, true)).toEqual({ ...CLOSED_PANELS, motion: true });
    expect(visiblePanels({ ...CLOSED_PANELS, assets: true }, true)).toEqual({ ...CLOSED_PANELS, assets: true });
    expect(visiblePanels(CLOSED_PANELS, true)).toBe(CLOSED_PANELS);
  });

  it('opening a panel in a compact dock closes the others, and closing leaves nothing behind', () => {
    const opened = withPanel({ ...CLOSED_PANELS, motion: true }, 'inspector', true, true);
    expect(opened).toEqual({ ...CLOSED_PANELS, inspector: true });
    expect(withPanel(opened, 'inspector', false, true)).toEqual(CLOSED_PANELS);
    // A panel remembered while wide must not reappear after the visible one closes.
    expect(withPanel(all, 'inspector', false, true)).toEqual({ ...CLOSED_PANELS, inspector: false });
  });

  it('ranks the storyboard between the inspector and motion in a compact dock', () => {
    const board = { ...CLOSED_PANELS, storyboard: true, motion: true, assets: true };
    expect(visiblePanels(board, true)).toEqual({ ...CLOSED_PANELS, storyboard: true });
    expect(visiblePanels({ ...board, inspector: true }, true)).toEqual({ ...CLOSED_PANELS, inspector: true });
  });

  it('keeps the same state object when nothing changes', () => {
    expect(withPanel(CLOSED_PANELS, 'motion', false, true)).toBe(CLOSED_PANELS);
    expect(withPanel(all, 'inspector', true, true)).toBe(all);
  });
});

describe('popover placement', () => {
  it('opens over the canvas from the dock and below the bar when expanded', () => {
    expect(placementForMode('dock')).toBe('above');
    expect(placementForMode('expanded')).toBe('below');
    expect(placementClass('above')).toContain('bottom-full');
    expect(placementClass('below')).toContain('top-full');
  });
});
