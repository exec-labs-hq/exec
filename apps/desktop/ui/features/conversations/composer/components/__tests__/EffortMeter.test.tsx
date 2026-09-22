import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';

import type { HarnessModelEffort } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { EffortMeter, getEffortSurgeTier, indexFromPointer, rungFraction } from '../EffortMeter.js';
import { ModelEffortSelector } from '../ModelEffortSelector.js';

const SAMPLE_EFFORTS: readonly HarnessModelEffort[] = [
  { id: 'low' },
  { id: 'medium' },
  { id: 'high' },
  { id: 'ultra' },
];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('calculates accurate rung fractions and pointer indices', () => {
  expect(rungFraction(0, 4)).toBe(0);
  expect(rungFraction(1, 4)).toBeCloseTo(0.333, 2);
  expect(rungFraction(2, 4)).toBeCloseTo(0.666, 2);
  expect(rungFraction(3, 4)).toBe(1);

  const mockRect = { left: 0, width: 200 } as DOMRect;
  expect(indexFromPointer(12, mockRect, 4)).toBe(0);
  expect(indexFromPointer(188, mockRect, 4)).toBe(3);
});

it('categorizes effort surge tiers accurately across the ladder', () => {
  const ladder: readonly HarnessModelEffort[] = [
    { id: 'low' },
    { id: 'medium' },
    { id: 'high' },
    { id: 'xhigh' },
    { id: 'ultra' },
  ];
  // Until medium: lighter
  expect(getEffortSurgeTier(0, 5, ladder[0]?.id)).toBe('light');
  expect(getEffortSurgeTier(1, 5, ladder[1]?.id)).toBe('light');
  // After medium (high and extra high): standard
  expect(getEffortSurgeTier(2, 5, ladder[2]?.id)).toBe('standard');
  expect(getEffortSurgeTier(3, 5, ladder[3]?.id)).toBe('standard');
  // After extra high to ultra: bright
  expect(getEffortSurgeTier(4, 5, ladder[4]?.id)).toBe('bright');
});

it('renders stepping détente notches, handle, and handles keyboard navigation', async () => {
  let selected = 1;
  await act(async () => {
    root.render(
      <EffortMeter
        efforts={SAMPLE_EFFORTS}
        activeIndex={selected}
        onSelect={(idx) => {
          selected = idx;
        }}
        label="Reasoning effort"
      />,
    );
  });

  const slider = host.querySelector('[role="slider"]');
  expect(slider).not.toBeNull();
  expect(slider?.getAttribute('aria-valuenow')).toBe('1');
  expect(slider?.getAttribute('aria-valuetext')).toBe('Medium');

  // Verify notches for 4 rungs exist
  const notches = host.querySelectorAll('.pointer-events-none.absolute.inset-0 .rounded-full');
  expect(notches.length).toBe(4);

  // Arrow navigation
  await act(async () => {
    slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  expect(selected).toBe(2);

  await act(async () => {
    slider?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  });
  expect(selected).toBe(0);
});

it('engages ultra mode styling on peak effort rung', async () => {
  await act(async () => {
    root.render(
      <EffortMeter
        efforts={SAMPLE_EFFORTS}
        activeIndex={3}
        onSelect={() => {}}
        label="Reasoning effort"
      />,
    );
  });

  const fill = host.querySelector('.effort-fill');
  expect(fill?.className).toContain('effort-fill-ultra');

  const handle = host.querySelector('.effort-handle-disc');
  expect(handle?.className).toContain('effort-handle-ultra');
});

it('embeds Pixar/Apple motion duration tokens and keyframes in console.css', () => {
  const css = readFileSync(resolve(import.meta.dirname, '../../../../../styles/console.css'), 'utf8');
  expect(css).toContain('--effort-travel-duration: 720ms');
  expect(css).toContain('--effort-surge-duration: 1600ms');
  expect(css).toContain('effort-track');
  expect(css).toContain('isolation: isolate');
  expect(css).toContain('effort-surge-light');
  expect(css).toContain('effort-surge-standard');
  expect(css).toContain('effort-surge-bright');
  expect(css).toContain('effort-handle-ripple');
  expect(css).toContain('effort-fill-bloom');
  expect(css).toContain('effort-handle-pop');
  expect(css).toContain('effort-handle-dip');
  expect(css).toContain("data-theme='light'] .effort-handle-disc");
  expect(css).not.toContain('0 2px 8px rgba(0, 0, 0, 0.32)');
  expect(css).not.toContain('0 0 12px 2px color-mix');
});

it('positions ModelEffortSelector elevated above trigger when placement is top', async () => {
  await act(async () => {
    root.render(
      <ModelEffortSelector
        efforts={SAMPLE_EFFORTS}
        effort="medium"
        onEffortChange={() => {}}
        open={true}
        placement="top"
      />,
    );
  });

  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.className).toContain('bottom-[calc(100%+8px)]');
  expect(dialog?.className).toContain('left-0');
  expect(dialog?.className).toContain('absolute');
  expect(dialog?.parentElement).toBe(host);
});

it('positions ModelEffortSelector downward when placement is bottom', async () => {
  await act(async () => {
    root.render(
      <ModelEffortSelector
        efforts={SAMPLE_EFFORTS}
        effort="medium"
        onEffortChange={() => {}}
        open={true}
        placement="bottom"
      />,
    );
  });

  const dialog = host.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog?.className).toContain('top-[calc(100%+8px)]');
  expect(dialog?.className).toContain('left-0');
});

it('renders nothing when ModelEffortSelector isOpen is false', async () => {
  await act(async () => {
    root.render(
      <ModelEffortSelector
        efforts={SAMPLE_EFFORTS}
        effort="medium"
        onEffortChange={() => {}}
        open={false}
      />,
    );
  });

  expect(host.innerHTML).toBe('');
});
