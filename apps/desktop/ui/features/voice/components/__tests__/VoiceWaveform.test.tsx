import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { VoiceWaveform } from '../VoiceWaveform.js';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const { listen } = vi.hoisted(() => ({
  listen: vi.fn<(name: string, handler: (level: { rms: number }) => void) => Promise<() => void>>(),
}));
vi.mock('../../../../platform/tauri/events.js', () => ({ on: listen }));

test('shows mic activity only while listening and releases a listener that arrives after muting', async () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const stop = vi.fn();
  let finishSubscription!: (unlisten: () => void) => void;
  listen.mockImplementation(() => new Promise((resolve) => { finishSubscription = resolve; }));

  try {
    await act(async () => root.render(<VoiceWaveform listening={false} />));
    expect(host.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(listen).not.toHaveBeenCalled();

    await act(async () => root.render(<VoiceWaveform listening />));
    expect(listen).toHaveBeenCalledWith('audio:level', expect.any(Function));
    const report = listen.mock.calls[0]![1];
    const bars = host.querySelector('g')!;
    report({ rms: 0.04 });
    expect(bars.style.transform).toBe('scaleY(0.32)');
    expect(bars.style.transitionDuration).toBe('var(--duration-fast)');
    report({ rms: 0 });
    expect(bars.style.transform).toBe('scaleY(0.15)');
    expect(bars.style.transitionDuration).toBe('var(--duration-medium)');

    await act(async () => root.render(<VoiceWaveform listening={false} />));
    report({ rms: 1 });
    expect(bars.style.transform).toBe('scaleY(0.15)');
    expect(host.querySelector('g')).toBeNull();
    expect(host.querySelector('path')?.hasAttribute('stroke-dasharray')).toBe(true);
    await act(async () => finishSubscription(stop));
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
  }
});
