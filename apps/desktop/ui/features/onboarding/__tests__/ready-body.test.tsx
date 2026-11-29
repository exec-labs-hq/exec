import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { AppTheme } from '../../../components/AppTheme.js';
import { showErrorToast } from '../../../components/toast.js';
import { ReadyBody } from '../components/ReadyBody.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

let host: HTMLDivElement;
let root: Root;
const cleanups: Array<() => void> = [];

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  host.remove();
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
});

test('ReadyBody never renders an inline alert when given an error', async () => {
  await act(async () => {
    root.render(<ReadyBody error="Couldn't create this bot. Your changes are kept. Try again." />);
  });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test('toast viewport re-promotes itself above an open modal dialog in the CSS top layer', async () => {
  const originalShow = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'showPopover');
  const originalHide = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'hidePopover');

  if (typeof HTMLElement.prototype.showPopover !== 'function') {
    Object.defineProperty(HTMLElement.prototype, 'showPopover', {
      configurable: true,
      writable: true,
      value: function showPopover(this: HTMLElement): void {},
    });
  }
  if (typeof HTMLElement.prototype.hidePopover !== 'function') {
    Object.defineProperty(HTMLElement.prototype, 'hidePopover', {
      configurable: true,
      writable: true,
      value: function hidePopover(this: HTMLElement): void {},
    });
  }
  cleanups.push(() => {
    if (originalShow) Object.defineProperty(HTMLElement.prototype, 'showPopover', originalShow);
    else Reflect.deleteProperty(HTMLElement.prototype, 'showPopover');
    if (originalHide) Object.defineProperty(HTMLElement.prototype, 'hidePopover', originalHide);
    else Reflect.deleteProperty(HTMLElement.prototype, 'hidePopover');
  });

  const events: string[] = [];
  const showPopoverSpy = vi
    .spyOn(HTMLElement.prototype, 'showPopover')
    .mockImplementation(function mockShowPopover(this: HTMLElement): void {
      if (this.getAttribute('popover') === 'manual') {
        events.push('popover:show');
      }
    });
  const hidePopoverSpy = vi
    .spyOn(HTMLElement.prototype, 'hidePopover')
    .mockImplementation(function mockHidePopover(this: HTMLElement): void {
      if (this.getAttribute('popover') === 'manual') {
        events.push('popover:hide');
      }
    });
  cleanups.push(() => {
    showPopoverSpy.mockRestore();
    hidePopoverSpy.mockRestore();
  });

  await act(async () => {
    root.render(
      <AppTheme>
        <dialog aria-label="Onboarding">Onboarding</dialog>
      </AppTheme>,
    );
  });

  const dialog = host.querySelector('dialog');
  expect(dialog).not.toBeNull();

  await act(async () => {
    events.push('dialog:open');
    if (dialog && typeof dialog.showModal === 'function') {
      dialog.showModal();
    }
    if (dialog && !dialog.hasAttribute('open')) {
      dialog.setAttribute('open', '');
    }
  });

  await act(async () => {
    events.push('toast:dispatch');
    showErrorToast("Couldn't open Microphone permission settings. Try again.");
  });

  const viewport = document.body.querySelector<HTMLElement>('[popover="manual"]');
  expect(viewport).not.toBeNull();
  expect(viewport?.textContent).toContain("Couldn't open Microphone permission settings. Try again.");

  const dialogOpenIndex = events.indexOf('dialog:open');
  const lastHideIndex = events.lastIndexOf('popover:hide');
  const lastShowIndex = events.lastIndexOf('popover:show');
  expect(dialogOpenIndex).toBeGreaterThanOrEqual(0);
  expect(lastHideIndex).toBeGreaterThan(dialogOpenIndex);
  expect(lastShowIndex).toBeGreaterThan(lastHideIndex);
});
