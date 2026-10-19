import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BackLink } from '../components/BackLink.js';
import { SessionStats } from '../components/SessionStats.js';
import { formatDuration } from '../model/time.js';
import { trajectoryOutcome } from '../model/trajectory-display.js';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (node: React.ReactNode) => act(async () => root.render(node));

it('leads with the outcome, then how long it ran, then how much happened, as compact icon pills', async () => {
  await render(<SessionStats outcome={trajectoryOutcome('completed')} duration="14m" eventCount={42} />);
  expect(host.textContent).toBe('Completed14m42 events');
  expect(host.querySelector('.astryx-token')).toBeNull();
  expect(host.querySelectorAll('svg')).toHaveLength(2);
  expect(host.querySelector('p')?.className).toContain('type-hint');
});

it('formats sub-minute, minute, multi-hour, and multi-day session durations cleanly', () => {
  const base = 1_710_000_000_000;
  expect(formatDuration(base, base + 45_000)).toBe('45s');
  expect(formatDuration(base, base + 14 * 60_000)).toBe('14m');
  expect(formatDuration(base, base + 85 * 60_000)).toBe('1h 25m');
  expect(formatDuration(base, base + 2 * 3_600_000)).toBe('2h');
  expect(formatDuration(base, base + 28 * 3_600_000)).toBe('1d 4h');
});

it('uses the singular for one event and drops the duration when the session has no end', async () => {
  await render(<SessionStats outcome={trajectoryOutcome('cancelled')} duration={null} eventCount={1} />);
  expect(host.textContent).toBe('Stopped1 event');
});

it('colours only what needs a look: a failure is red, a normal finish is not', async () => {
  await render(<SessionStats outcome={trajectoryOutcome('failed')} duration="1m" eventCount={3} />);
  expect(host.querySelector('.bg-danger')).not.toBeNull();
  expect(host.querySelector('.text-danger')?.textContent).toBe('Failed');
  await render(<SessionStats outcome={trajectoryOutcome('completed')} duration="1m" eventCount={3} />);
  expect(host.querySelector('.text-danger')).toBeNull();
  expect(host.querySelector('.bg-success')).not.toBeNull();
});

it('explains the outcome on hover in plain words', async () => {
  await render(<SessionStats outcome={trajectoryOutcome('cancelled')} duration="1m" eventCount={3} />);
  expect(host.querySelector('[title="The session was stopped before it finished."]')).not.toBeNull();
});

it('BackLink is a labelled button that goes back, with room and rounding for its hover', async () => {
  const onClick = vi.fn();
  await render(<BackLink label="Trajectories" onClick={onClick} />);
  const button = host.querySelector('button')!;
  expect(button.textContent).toBe('Trajectories');
  expect(button.className).toMatch(/\bpx-2\b/);
  expect(button.className).toMatch(/\brounded-sm\b/);
  await act(async () => button.click());
  expect(onClick).toHaveBeenCalledOnce();
});
