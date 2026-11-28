import { useEffect, type RefObject } from 'react';
import { showErrorToast } from '../../../../components/toast.js';
import { createLogger } from '../../../../platform/logging/index.js';
import { metrics } from '../../../../platform/metrics/index.js';

const log = createLogger('motion3d');

export type Motion3DTelemetryEvent =
  | 'gpu_unavailable'
  | 'resource_limit'
  | 'context_loss'
  | 'frame_timeout'
  | 'refused';

const MAX_SCRUB_DURATION_MS = 10_000;
const LIMIT_WINDOW_MS = 1000;
const MAX_EVENTS_PER_WINDOW = 8;
const MAX_SCRUBS_PER_WINDOW = 90;

let windowStart = 0;
let eventsInWindow = 0;
let scrubsInWindow = 0;

/** Test hook: clears the rate-limit window. */
export function resetMotion3DTelemetryLimits(): void { windowStart = 0; eventsInWindow = 0; scrubsInWindow = 0; }

function admit(kind: 'event' | 'scrub', now: number): boolean {
  if (now - windowStart >= LIMIT_WINDOW_MS || now < windowStart) { windowStart = now; eventsInWindow = 0; scrubsInWindow = 0; }
  if (kind === 'event') return ++eventsInWindow <= MAX_EVENTS_PER_WINDOW;
  return ++scrubsInWindow <= MAX_SCRUBS_PER_WINDOW;
}

const CLOSED_EVENTS: Readonly<Record<Motion3DTelemetryEvent, true>> = {
  gpu_unavailable: true,
  resource_limit: true,
  context_loss: true,
  frame_timeout: true,
  refused: true,
};

function isClosedTelemetryEvent(value: unknown): value is Motion3DTelemetryEvent {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CLOSED_EVENTS, value);
}

/** Validates a telemetry payload from the 3D preview frame and records closed metrics/logs/toasts. */
export function recordMotion3DTelemetry(data: unknown, now: number = Date.now()): boolean {
  if (typeof data !== 'object' || data === null) return false;
  const payload = data as Record<string, unknown>;
  if (payload.source !== 'exec-motion3d-telemetry' || payload.protocolVersion !== 1) {
    return false;
  }

  let recorded = false;

  if (isClosedTelemetryEvent(payload.event) && admit('event', now)) {
    const event = payload.event;
    metrics.inc('exec_video_motion3d_events_total', { event });
    log.warn('3D preview reported a runtime event', { event });
    if (event === 'gpu_unavailable') {
      showErrorToast(
        "3D preview isn't available on this graphics device. Your timeline is safe.",
        'motion3d:gpu-unavailable',
      );
    } else if (event === 'resource_limit') {
      showErrorToast(
        'This 3D scene exceeds preview limits. Simplify the model or textures and try again.',
        'motion3d:resource-limit',
      );
    }
    recorded = true;
  }

  const scrubMs = payload.scrubMs;
  if (typeof scrubMs === 'number' && Number.isFinite(scrubMs) && scrubMs > 0 && scrubMs <= MAX_SCRUB_DURATION_MS && admit('scrub', now)) {
    metrics.observe('exec_video_motion3d_scrub_duration_seconds', scrubMs / 1000, {});
    recorded = true;
  }

  return recorded;
}

/** True only for messages posted by an iframe that lives inside `host`, so unrelated frames cannot spoof telemetry. */
function fromHostedFrame(host: HTMLElement | null | undefined, source: MessageEventSource | null): boolean {
  if (!host || !source) return false;
  for (const frame of Array.from(host.querySelectorAll('iframe'))) if (frame.contentWindow === source) return true;
  return false;
}

export function useMotion3DTelemetry(hostRef?: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const win = hostRef?.current?.ownerDocument.defaultView ?? (typeof window !== 'undefined' ? window : null);
    if (!win) return;
    const onMessage = (ev: MessageEvent) => {
      if (!fromHostedFrame(hostRef?.current, ev.source)) return;
      recordMotion3DTelemetry(ev.data);
    };
    win.addEventListener('message', onMessage);
    return () => {
      win.removeEventListener('message', onMessage);
    };
  }, [hostRef]);
}
