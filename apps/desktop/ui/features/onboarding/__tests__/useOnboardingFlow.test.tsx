import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { setLogTransportForTests, type ForwardedEvent } from '../../../platform/logging/transport.js';
import { setMetricTransportForTests } from '../../../platform/metrics/index.js';
import { setOssModeForTests } from '../../../platform/oss/oss-mode.js';
import { ONBOARDING_STEPS } from '../model/steps.js';
import { useOnboardingFlow, type OnboardingFlow } from '../runtime/useOnboardingFlow.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

interface RecordedMetric {
  readonly name: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

let host: HTMLDivElement;
let root: Root;
let flow: OnboardingFlow;
let recordedMetrics: RecordedMetric[];
let forwardedLogs: ForwardedEvent[];
let restoreMetrics: () => void;
let restoreLogs: () => void;
const onClose = vi.fn();

function Probe({ accountId }: { accountId: string }): null {
  flow = useOnboardingFlow(accountId, onClose);
  return null;
}

async function mount(accountId = 'acct-maya'): Promise<void> {
  await act(async () => {
    root.render(<Probe accountId={accountId} />);
  });
}

beforeEach(() => {
  window.localStorage.clear();
  onClose.mockReset();
  recordedMetrics = [];
  forwardedLogs = [];
  restoreMetrics = setMetricTransportForTests((event) => {
    recordedMetrics.push(event);
  });
  restoreLogs = setLogTransportForTests((event) => {
    forwardedLogs.push(event);
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  restoreMetrics();
  restoreLogs();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

test('walks from welcome through screen practice to ready, records completion metric and storage flag, and closes once', async () => {
  await mount('acct-maya');
  expect(flow.step).toBe('welcome');
  expect(flow.index).toBe(0);
  expect(flow.total).toBe(ONBOARDING_STEPS.length);
  expect(ONBOARDING_STEPS).toHaveLength(13);
  expect(ONBOARDING_STEPS[ONBOARDING_STEPS.indexOf('hands_free') + 1]).toBe('screen_practice');

  for (let expectedIndex = 1; expectedIndex < ONBOARDING_STEPS.length; expectedIndex += 1) {
    act(() => {
      flow.next();
    });
    expect(flow.index).toBe(expectedIndex);
    expect(flow.step).toBe(ONBOARDING_STEPS[expectedIndex]);
  }

  expect(flow.step).toBe('ready');
  expect(onClose).not.toHaveBeenCalled();
  expect(recordedMetrics).toEqual([]);
  expect(window.localStorage.getItem('exec.onboarding.v1:acct-maya')).toBeNull();

  act(() => {
    flow.next();
    flow.next();
  });
  act(() => {
    flow.next();
  });

  expect(recordedMetrics).toEqual([
    {
      name: 'exec_ui_onboarding_ended_total',
      labels: { outcome: 'finished', step: 'ready' },
      value: 1,
    },
  ]);
  expect(window.localStorage.getItem('exec.onboarding.v1:acct-maya')).toBe('done');
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('back clamps at step 0 and steps backward cleanly from later steps', async () => {
  await mount('acct-maya');
  act(() => {
    flow.back();
  });
  expect(flow.index).toBe(0);
  expect(flow.step).toBe('welcome');

  act(() => {
    flow.next();
  });
  act(() => {
    flow.next();
  });
  expect(flow.index).toBe(2);
  expect(flow.step).toBe('agents');

  act(() => {
    flow.back();
  });
  expect(flow.index).toBe(1);
  expect(flow.step).toBe('permissions');

  act(() => {
    flow.back();
    flow.back();
  });
  expect(flow.index).toBe(0);
  expect(flow.step).toBe('welcome');
});

test('logs a warning and still calls onClose when localStorage.setItem throws QuotaExceededError', async () => {
  vi.spyOn(window.localStorage, 'setItem').mockImplementation(() => {
    throw new DOMException('Quota exceeded', 'QuotaExceededError');
  });

  await mount('acct-quota');
  for (let step = 0; step < ONBOARDING_STEPS.length - 1; step += 1) {
    act(() => {
      flow.next();
    });
  }
  expect(flow.step).toBe('ready');

  act(() => {
    flow.next();
  });

  expect(forwardedLogs).toContainEqual({
    level: 'warn',
    component: 'onboarding',
    message: 'onboarding completion could not be saved',
  });
  expect(onClose).toHaveBeenCalledTimes(1);
});

test('goToStep jumps straight to a step of the current mode and ignores one that is not in it', async () => {
  setOssModeForTests(true);
  try {
    await mount();
    for (let i = 0; i < 6; i += 1) await act(async () => { flow.next(); });
    expect(flow.step).toBe('voice');
    await act(async () => { flow.goToStep('oss_keys'); });
    expect(flow.step).toBe('oss_keys');
    expect(flow.index).toBe(1);
    await act(async () => { flow.goToStep('ready'); });
    expect(flow.step).toBe('ready');
  } finally {
    setOssModeForTests(null);
  }
});

test('goToStep ignores the keys step in the commercial list', async () => {
  await mount();
  await act(async () => { flow.goToStep('oss_keys'); });
  expect(flow.step).toBe('welcome');
  await act(async () => { flow.goToStep('hands_free'); });
  expect(flow.step).toBe('hands_free');
});

test('onboarding that ends in OSS mode reports the ready step, the only step it can end on', async () => {
  setOssModeForTests(true);
  try {
    await mount();
    for (let i = 0; i < 14; i += 1) await act(async () => { flow.next(); });
    const ended = recordedMetrics.filter((metric) => metric.name === 'exec_ui_onboarding_ended_total');
    expect(ended).toHaveLength(1);
    expect(ended[0]?.labels).toEqual({ outcome: 'finished', step: 'ready' });
  } finally {
    setOssModeForTests(null);
  }
});
