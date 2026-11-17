/**
 * The agent list has to survive a host that is not up yet.
 *
 * Each surface used to read the inventory once on mount and treat any failure
 * as "no agents", so a single unanswered request at startup left the composer
 * saying "Connect an agent" for the rest of the renderer's life. These are the
 * rules that replaced that: keep asking while nothing is there, never let a
 * failure erase a good answer, and never make a new mount wait out an old
 * backoff.
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const READY_AGENT = {
  harnessId: 'codex',
  displayName: 'Codex',
  readiness: 'ready',
  enabled: true,
  models: [{ id: 'gpt-5', displayName: 'GPT-5', isDefault: true }],
};
const DISABLED_AGENT = { ...READY_AGENT, harnessId: 'claude', enabled: false };
const NOT_READY_AGENT = { ...READY_AGENT, harnessId: 'hermes', readiness: 'missing' };

/** What the host answers, read in order. `null` means it does not answer. */
const state = vi.hoisted(() => ({ answers: [] as Array<unknown[] | null>, reads: 0 }));

vi.mock('../../../platform/tauri/harness/catalog.js', () => ({
  getHarnessInventory: async () => {
    // The last answer repeats once the script runs out, so a test can say
    // "the host stays down" with a one-entry script.
      const answer = state.answers[Math.min(state.reads, state.answers.length - 1)] ?? null;
      state.reads += 1;
      if (answer === null) throw new Error('the host is not up');
      return { op: 'inventory.refresh', items: answer };
    },
}));

const { useReadyHarnesses, resetReadyHarnesses, HARNESS_INVENTORY_RETRY_DELAYS_MS } =
  await import('../harness-inventory.js');

/** What a mounted surface sees, rendered the way the composer renders it. */
function watch(): { seen: () => string; unmount: () => void } {
  const container = document.createElement('div');
  document.body.appendChild(container as never);
  const root = createRoot(container as never);
  const Probe = (): React.JSX.Element => {
    const { items, status } = useReadyHarnesses();
    return createElement('span', null, `${status}:${items.map((item) => item.harnessId).join(',')}`);
  };
  act(() => { root.render(createElement(Probe)); });
  return {
    seen: () => container.textContent ?? '',
    unmount: () => act(() => { root.unmount(); }),
  };
}

/** Let one backoff step elapse, plus a margin for the read it schedules. */
async function settle(step: number): Promise<void> {
  const delay = step < 0 ? 0 : HARNESS_INVENTORY_RETRY_DELAYS_MS[step] ?? 0;
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, delay + 80); }); });
}

test('a host that is not up yet, then is, ends up showing its agents', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  state.answers = [null, [READY_AGENT]];

  const view = watch();
  await settle(-1);
  assert.equal(view.seen(), 'loading:', 'an unanswered host is not an empty setup');

  await settle(0);
  assert.equal(view.seen(), 'ready:codex', 'the second attempt finds the agent');

  view.unmount();
});

test('an answer that arrives before the host finished probing is not the final word', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  // Neither a disabled agent nor a not-ready one is an agent a composer offers.
  state.answers = [[DISABLED_AGENT, NOT_READY_AGENT], [READY_AGENT]];

  const view = watch();
  await settle(0);
  assert.equal(view.seen(), 'ready:codex');

  view.unmount();
});

test('a failing host never erases the agents already found', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  state.answers = [[READY_AGENT]];

  const first = watch();
  await settle(-1);
  assert.equal(first.seen(), 'ready:codex');
  first.unmount();

  state.answers = [null];
  state.reads = 0;
  const second = watch();
  for (let step = 0; step < HARNESS_INVENTORY_RETRY_DELAYS_MS.length; step += 1) await settle(step);

  assert.equal(second.seen(), 'ready:codex', 'unknown is not empty');
  assert.equal(
    state.reads,
    HARNESS_INVENTORY_RETRY_DELAYS_MS.length + 1,
    'and a host that is genuinely down is not hammered forever',
  );

  second.unmount();
});

test('an empty setup is told the truth, once the answer has settled', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  state.answers = [[]];

  const view = watch();
  for (let step = 0; step < HARNESS_INVENTORY_RETRY_DELAYS_MS.length; step += 1) await settle(step);

  assert.equal(view.seen(), 'unavailable:');

  view.unmount();
});

test('resetting while a surface stays mounted behind Settings re-reads instead of sticking on loading', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  const newlyEnabled = { ...READY_AGENT, harnessId: 'muse_code', displayName: 'Muse Code' };
  state.answers = [[READY_AGENT], [READY_AGENT, newlyEnabled]];

  const view = watch();
  await settle(-1);
  assert.equal(view.seen(), 'ready:codex');

  act(() => { resetReadyHarnesses(); });
  await settle(-1);

  assert.equal(view.seen(), 'ready:codex,muse_code');
  view.unmount();
});

test('returning to the window drops an agent that was uninstalled meanwhile', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  const other = { ...READY_AGENT, harnessId: 'pi', displayName: 'Pi' };
  state.answers = [[READY_AGENT, other], [other]];

  const view = watch();
  await settle(-1);
  assert.equal(view.seen(), 'ready:codex,pi');

  act(() => { window.dispatchEvent(new Event('focus')); });
  await settle(-1);

  assert.equal(view.seen(), 'ready:pi', 'a stale list must not outlive the uninstall');
  view.unmount();
});

test('an unmounted surface no longer re-reads on focus', async () => {
  resetReadyHarnesses();
  state.reads = 0;
  state.answers = [[READY_AGENT]];

  const view = watch();
  await settle(-1);
  view.unmount();
  const reads = state.reads;

  act(() => { window.dispatchEvent(new Event('focus')); });
  await settle(-1);

  assert.equal(state.reads, reads, 'nobody is looking, so no host requests are spent');
});
