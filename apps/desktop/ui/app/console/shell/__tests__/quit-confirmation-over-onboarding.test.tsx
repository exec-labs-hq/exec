import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

vi.mock('../../../../components/toast.js', () => ({ showErrorToast: vi.fn() }));

import { TOP_LAYER_EXEMPT_ATTRIBUTE } from '../../../../components/top-layer.js';
import { useModalDialog } from '../../../../features/onboarding/runtime/useModalDialog.js';
import { QuitConfirmation } from '../QuitConfirmation.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;

function Onboarding(): React.JSX.Element {
  const ref = useModalDialog();
  return <dialog ref={ref} aria-label="Onboarding">Welcome</dialog>;
}

function isInert(element: Element | null): boolean {
  for (let node = element; node !== null; node = node.parentElement) {
    if ((node as HTMLElement).inert === true) return true;
  }
  return false;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

// Regression: during onboarding, useModalDialog marks every sibling of its dialog inert. The quit
// confirmation lived inside one of those siblings, so its Cancel and Quit buttons ignored the mouse
// while Escape (a document-level key handler) still worked.
test('the quit confirmation stays interactive while the onboarding dialog is open', async () => {
  await act(async () => {
    root.render(
      <>
        <div id="console-shell"><button type="button">Console button</button></div>
        <Onboarding />
        <div id="console-overlays">
          <QuitConfirmation isOpen onOpenChange={() => undefined} onQuit={() => undefined} />
        </div>
      </>,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const quit = document.querySelector('[role="alertdialog"]');
  expect(quit).not.toBeNull();
  expect(isInert(quit)).toBe(false);
  expect(isInert(host.querySelector('#console-shell'))).toBe(true);
});

test('mounts the top-layer exempt host only while QuitConfirmation is open', async () => {
  await act(async () => {
    root.render(<QuitConfirmation isOpen={false} onOpenChange={() => undefined} onQuit={() => undefined} />);
  });
  expect(document.querySelector(`[${TOP_LAYER_EXEMPT_ATTRIBUTE}="true"]`)).toBeNull();

  await act(async () => {
    root.render(<QuitConfirmation isOpen onOpenChange={() => undefined} onQuit={() => undefined} />);
  });
  expect(document.querySelector(`[${TOP_LAYER_EXEMPT_ATTRIBUTE}="true"]`)).not.toBeNull();

  await act(async () => {
    root.render(<QuitConfirmation isOpen={false} onOpenChange={() => undefined} onQuit={() => undefined} />);
  });
  expect(document.querySelector(`[${TOP_LAYER_EXEMPT_ATTRIBUTE}="true"]`)).toBeNull();
});
