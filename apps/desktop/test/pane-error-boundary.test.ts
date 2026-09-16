import assert from 'node:assert/strict';
import test from 'node:test';
import { Window } from 'happy-dom';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';

const browser = new Window();
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { ExecErrorBoundary } = await import('../ui/app/console/shell/ExecErrorBoundary.js');

function Thrower(): never { throw new Error('expected pane test fault'); }
function Healthy(): React.ReactNode { return createElement('p', null, 'healthy pane'); }

test('a pane fault is contained, then clears when its reset key changes', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const originalError = console.error;
  console.error = () => undefined;
  try {
    await act(async () => {
      root.render(createElement('main', null,
        createElement('aside', null, 'sibling pane'),
        createElement(ExecErrorBoundary, { scope: 'right', resetKeys: ['thread-a'], children: createElement(Thrower) }),
      ));
    });
    assert.match(host.textContent ?? '', /sibling pane/);
    assert.match(host.textContent ?? '', /This panel ran into a problem/);
    assert.equal(host.querySelector('[role="alert"]')?.getAttribute('tabindex'), '-1');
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
    console.error = originalError;
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
