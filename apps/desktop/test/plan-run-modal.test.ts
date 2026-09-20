/** Accessible Run dialog behavior against real rendered controls. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  requestAnimationFrame: (callback: FrameRequestCallback) => {
    callback(0);
    return 0;
  },
  cancelAnimationFrame: () => undefined,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { PlanRunModal } = await import('../ui/features/goals/editor/components/PlanRunModal.js');

const modalSource = readFileSync(
  new URL('../ui/features/goals/editor/components/PlanRunModal.tsx', import.meta.url),
  'utf8',
);

type Props = Parameters<typeof PlanRunModal>[0];

async function mount(t: TestContext, overrides: Partial<Props> = {}): Promise<HTMLElement> {
  const host = browser.document.createElement('div');
  browser.document.body.append(host);
  const root = createRoot(host as unknown as HTMLElement);
  await act(async () => {
    root.render(createElement(PlanRunModal, {
      open: true,
      hasAgentSelection: true,
      canPrepareImplementation: true,
      isSubmitting: false,
      error: null,
      onClose: () => undefined,
      onConfigureAgent: () => undefined,
      onSubmit: () => undefined,
      ...overrides,
    }));
  });
  t.after(async () => {
    await act(async () => root.unmount());
    host.remove();
  });
  return host as unknown as HTMLElement;
}

test('Run is implementation-only and offers no second review entry point', async (t) => {
  const host = await mount(t);

  assert.equal(host.querySelector('[role="radiogroup"]'), null, 'Run no longer asks what kind of run this is');
  assert.equal(host.querySelectorAll('[role="radio"]').length, 0);
  assert.doesNotMatch(host.innerHTML, /Review with AI/);
  assert.doesNotMatch(modalSource, /PlanRunAction|planRunActionForKey|BrainstormModeGlyph/);
  assert.match(host.innerHTML, /Implement end to end/);
});

test('Run states its one requirement politely and never as an alert', async (t) => {
  const host = await mount(t);
  const live = [...host.querySelectorAll<HTMLElement>('[aria-live="polite"]')]
    .find((element) => (element.textContent ?? '').includes('latest confirmed plan'));

  assert.ok(live, 'the one requirement sentence is announced politely');
  assert.equal(host.querySelector('[role="alert"]'), null);
});

test('Run routes a missing agent to agent configuration instead of a dead end', async (t) => {
  let configured = 0;
  const host = await mount(t, { hasAgentSelection: false, onConfigureAgent: () => { configured += 1; } });
  const choose = [...host.querySelectorAll<HTMLButtonElement>('button')]
    .find((button) => button.textContent === 'Choose agent');

  assert.ok(choose, 'the refusal carries its own recovery action');
  await act(async () => { choose.click(); });
  assert.equal(configured, 1);
});

test('Run surfaces a failure as an alert that replaces the requirement sentence', async (t) => {
  const host = await mount(t, { error: "Couldn't start implementation for this plan." });

  assert.match(host.querySelector('[role="alert"]')?.textContent ?? '', /Couldn't start implementation/);
  assert.doesNotMatch(host.innerHTML, /latest confirmed plan/);
});
