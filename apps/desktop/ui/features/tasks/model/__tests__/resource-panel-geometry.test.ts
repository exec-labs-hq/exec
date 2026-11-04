import { describe, expect, test } from 'vitest';
import { computePanelLayout, maxPanelWidth } from '../resource-panel-geometry.js';

describe('result panel geometry', () => {
  test('below 921 the panel replaces the chat', () => {
    expect(computePanelLayout(920, 420)).toEqual({ mode: 'replace' });
    expect(computePanelLayout(null, 420)).toEqual({ mode: 'replace' });
    expect(computePanelLayout(0, 420)).toEqual({ mode: 'replace' });
  });
  test('an untouched panel takes the Projects canvas split of the full width', () => {
    expect(computePanelLayout(1200, 420)).toEqual({ mode: 'docked', panelWidth: 743, chatWidth: 456 });
    expect(computePanelLayout(921, 420)).toMatchObject({ mode: 'docked', panelWidth: 570 });
  });
  test('a dragged width is honoured within the minimum panel and chat floor', () => {
    expect(computePanelLayout(1200, 500)).toMatchObject({ panelWidth: 500, chatWidth: 699 });
    expect(computePanelLayout(1200, 1500)).toMatchObject({ panelWidth: maxPanelWidth(1200) });
    expect(computePanelLayout(1200, 360)).toMatchObject({ panelWidth: 360 });
  });
  test('every docked chat keeps its floor', () => {
    for (let c = 921; c <= 2400; c += 7) {
      for (const preferred of [360, 420, 700, 1600]) {
        const layout = computePanelLayout(c, preferred);
        if (layout.mode !== 'docked') throw new Error('expected docked');
        expect(layout.chatWidth).toBeGreaterThanOrEqual(320);
        expect(layout.panelWidth).toBeGreaterThanOrEqual(360);
      }
    }
  });
});
