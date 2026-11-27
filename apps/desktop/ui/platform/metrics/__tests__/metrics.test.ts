import { afterEach, expect, it, vi } from 'vitest';
import { metrics, setMetricTransportForTests } from '../index.js';

let restore: (() => void) | undefined;
afterEach(() => restore?.());

it('sends a counter increment and a histogram sample in the shape the native side reads', () => {
  const sent: unknown[] = [];
  restore = setMetricTransportForTests((event) => sent.push(event));
  metrics.inc('exec_ui_feature_used_total', { feature: 'canvas' });
  metrics.inc('exec_ui_error_toasts_total', {}, 3);
  metrics.observe('exec_agent_session_operation_duration_seconds', 1.5, { harness: 'codex' });
  expect(sent).toEqual([
    { name: 'exec_ui_feature_used_total', labels: { feature: 'canvas' }, value: 1 },
    { name: 'exec_ui_error_toasts_total', labels: {}, value: 3 },
    { name: 'exec_agent_session_operation_duration_seconds', labels: { harness: 'codex' }, value: 1.5 },
  ]);
});

it('never throws into the feature it measures, whatever the transport does', () => {
  restore = setMetricTransportForTests(() => {
    throw new Error('transport down');
  });
  expect(() => metrics.inc('exec_app_ipc_timeouts_total', {})).not.toThrow();
});

it('does nothing outside the desktop app, where there is no native side to receive it', () => {
  // The default transport checks for the native bridge, which a plain browser or test has not.
  expect(() => metrics.inc('exec_app_ipc_timeouts_total', {})).not.toThrow();
  expect('__TAURI_INTERNALS__' in window).toBe(false);
  vi.restoreAllMocks();
});
