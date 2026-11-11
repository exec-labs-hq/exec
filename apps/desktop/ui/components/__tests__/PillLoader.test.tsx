import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test } from 'vitest';
import { PillLoader } from '../PillLoader.js';
import { VoiceModeGlyph } from '../icons/index.js';

test('PillLoader renders Baymax pill head, connecting bridge, and both eyes', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(<PillLoader size={25} />));
    const svg = host.querySelector('svg')!;
    expect(svg.getAttribute('width')).toBe('34');
    expect(svg.getAttribute('height')).toBe('25');
    expect(svg.querySelector('.pill-loader-head')).not.toBeNull();
    expect(svg.querySelector('.pill-loader-eyes line')).not.toBeNull();
    expect(svg.querySelectorAll('circle.pill-loader-eye')).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('VoiceModeGlyph renders Baymax compound pill-and-eyes path', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);

  try {
    await act(async () => root.render(<VoiceModeGlyph data-testid="baymax-glyph" />));
    const path = host.querySelector('svg[data-testid="baymax-glyph"] path')!;
    expect(path).not.toBeNull();
    expect(path.getAttribute('fill-rule')).toBe('evenodd');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
