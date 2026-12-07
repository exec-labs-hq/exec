import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { setMetricTransportForTests } from '../../../../platform/metrics/index.js';
import { recordMotion3DTelemetry, resetMotion3DTelemetryLimits, useMotion3DTelemetry } from '../runtime/useMotion3DTelemetry.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const payload = (event: string, extra: Record<string, unknown> = {}) => ({ source: 'exec-motion3d-telemetry', protocolVersion: 1, event, ...extra });

describe('3D telemetry guard', () => {
  let root: Root | undefined, container: HTMLDivElement | undefined;
  const cleanups: Array<() => void> = [];
  afterEach(async () => {
    while (cleanups.length > 0) cleanups.pop()?.();
    await act(async () => root?.unmount());
    container?.remove(); root = undefined; container = undefined; resetMotion3DTelemetryLimits();
  });

  it('rate limits event floods and scrub samples per second, then recovers in the next window', () => {
    const recorded: string[] = [];
    cleanups.push(setMetricTransportForTests((ev) => recorded.push(ev.name)));
    const accepted = Array.from({ length: 50 }, () => recordMotion3DTelemetry(payload('context_loss'), 1000)).filter(Boolean);
    expect(accepted).toHaveLength(8);
    expect(recordMotion3DTelemetry(payload('context_loss'), 2100)).toBe(true);
    const scrubs = Array.from({ length: 200 }, () => recordMotion3DTelemetry({ ...payload('x'), scrubMs: 12 }, 5000)).filter(Boolean);
    expect(scrubs).toHaveLength(90);
  });

  it('drops events outside the closed set, including the removed alpha_mismatch value', () => {
    expect(recordMotion3DTelemetry(payload('alpha_mismatch'), 0)).toBe(false);
    expect(recordMotion3DTelemetry(payload('refused'), 0)).toBe(true);
  });

  it('ignores messages from frames that are not hosted inside the observed element', async () => {
    const recorded: string[] = [];
    cleanups.push(setMetricTransportForTests((ev) => recorded.push(`${ev.name}:${ev.labels.event ?? ''}`)));
    function Probe() { const ref = useRef<HTMLDivElement | null>(null); useMotion3DTelemetry(ref); return <div ref={ref}><iframe title="realm" srcDoc="<!doctype html>" /></div>; }
    container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    await act(async () => { root!.render(<Probe />); });
    const foreign = document.createElement('iframe'); foreign.srcdoc = '<!doctype html>'; document.body.append(foreign); cleanups.push(() => foreign.remove());
    const send = (source: Window | null) => act(async () => { window.dispatchEvent(new MessageEvent('message', { source, data: payload('gpu_unavailable') })); });
    await send(foreign.contentWindow);
    await send(null);
    expect(recorded).toEqual([]);
    await send(container.querySelector('iframe')!.contentWindow);
    expect(recorded).toContain('exec_video_motion3d_events_total:gpu_unavailable');
  });
});
