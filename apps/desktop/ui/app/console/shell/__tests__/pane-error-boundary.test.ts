import assert from 'node:assert/strict';
import { test } from 'vitest';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ExecErrorBoundary } = await import('../ExecErrorBoundary.js');
const { onToastDispatchedForTest } = await import('../../../../components/toast.js');

function Thrower(): never { throw new Error('expected pane test fault'); }
function Healthy(): React.ReactNode { return createElement('p', null, 'healthy pane'); }

test('a pane fault is contained, then clears when its reset key changes', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const originalError = console.error;
  console.error = () => undefined;
  const toasts: string[] = [];
  const off = onToastDispatchedForTest((event) => toasts.push(event.body));
  try {
    await act(async () => {
      root.render(createElement('main', null,
        createElement('aside', null, 'sibling pane'),
        createElement(ExecErrorBoundary, { scope: 'right', resetKeys: ['thread-a'], children: createElement(Thrower) }),
      ));
    });
    assert.match(host.textContent ?? '', /sibling pane/);
    assert.match(host.textContent ?? '', /This panel ran into a problem/);
    assert.equal(host.querySelector('[role="alert"]'), null);
    assert.equal(host.querySelector('[role="region"]')?.getAttribute('tabindex'), '-1');
    assert.ok(toasts.includes('This panel ran into a problem. Try again.'));
    assert.equal(host.querySelector('[aria-hidden="true"]')?.querySelector('svg')?.getAttribute('data-icon'), null);
    assert.ok(host.querySelector('[aria-hidden="true"] svg'), 'the recovery icon must remain decorative');
    assert.ok(host.querySelector('button'), 'the shared reload action must remain keyboard reachable');

    await act(async () => {
      root.render(createElement('main', null,
        createElement('aside', null, 'sibling pane'),
        createElement(ExecErrorBoundary, { scope: 'right', resetKeys: ['thread-b'], children: createElement(Healthy) }),
      ));
    });
    assert.match(host.textContent ?? '', /healthy pane/);
    assert.doesNotMatch(host.textContent ?? '', /This panel ran into a problem/);
  } finally {
    off();
    console.error = originalError;
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
