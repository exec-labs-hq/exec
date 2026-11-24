import { act } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SideDrawer } from '../SideDrawer.js';

function dispatchKey(target: Element, key: string, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true });
  act(() => { target.dispatchEvent(event); });
  return event;
}

function sequentialTabbables(container: ParentNode): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>('a[href], button, input, textarea, select, [tabindex]');
  return [...nodes].filter((node) => !node.hasAttribute('disabled') && node.tabIndex >= 0);
}

function pressTab(shiftKey = false): KeyboardEvent {
  const current = (document.activeElement as HTMLElement | null) ?? document.body;
  const event = dispatchKey(current, 'Tab', shiftKey);
  if (event.defaultPrevented) return event;
  const tabbables = sequentialTabbables(document.body);
  const index = tabbables.indexOf(current);
  const next = index === -1
    ? (shiftKey
      ? [...tabbables].reverse().find((node) => Boolean(current.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_PRECEDING))
      : tabbables.find((node) => Boolean(current.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)))
    : tabbables[index + (shiftKey ? -1 : 1)];
  if (next) next.focus();
  else document.body.focus();
  return event;
}

describe('SideDrawer', () => {
  let host: HTMLDivElement;
  let root: Root;

  async function mountAndOpen(element: React.ReactNode): Promise<void> {
    await act(async () => { root.render(element); });
    act(() => { vi.advanceTimersByTime(50); });
  }

  beforeEach(() => {
    Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    vi.stubGlobal('matchMedia', vi.fn().mockImplementation(() => ({ matches: false })));
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('skips tabindex="-1" controls and includes links with href in the Tab loop', async () => {
    const onClose = vi.fn();
    await mountAndOpen(
      <div>
        <button type="button" data-testid="outside">Outside</button>
        <SideDrawer label="Plan" maxWidth={520} onClose={onClose}>
          <button type="button" data-testid="close">Close</button>
          <button type="button" role="tab" tabIndex={0} data-testid="active-tab">Overview</button>
          <button type="button" role="tab" tabIndex={-1} data-testid="inactive-tab">Reviews</button>
          <a href="#sec" data-testid="sec-link">Section</a>
          <a href="#skip" tabIndex={-1} data-testid="skip-link">Skipped</a>
        </SideDrawer>
      </div>,
    );

    const closeBtn = host.querySelector<HTMLElement>('[data-testid="close"]')!;
    const activeTab = host.querySelector<HTMLElement>('[data-testid="active-tab"]')!;
    const secLink = host.querySelector<HTMLElement>('[data-testid="sec-link"]')!;

    activeTab.focus();
    pressTab();
    expect(document.activeElement).toBe(secLink);

    expect(pressTab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(closeBtn);

    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(secLink);

    await mountAndOpen(
      <SideDrawer label="Plan" maxWidth={520} onClose={onClose}>
        <button type="button" data-testid="close">Close</button>
        <button type="button" role="tab" tabIndex={0} data-testid="active-tab">Overview</button>
        <button type="button" role="tab" tabIndex={-1} data-testid="inactive-tab">Reviews</button>
      </SideDrawer>,
    );
    const closeOnly = host.querySelector<HTMLElement>('[data-testid="close"]')!;
    const activeOnly = host.querySelector<HTMLElement>('[data-testid="active-tab"]')!;
    closeOnly.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(activeOnly);
  });

  it('falls back focus to tabIndex=-1 aside when initialFocus misses and keeps Escape working on aside', async () => {
    const onClose = vi.fn();
    await mountAndOpen(
      <SideDrawer label="Details" maxWidth={480} onClose={onClose}>
        <p>Read-only summary</p>
        <button type="button">Close</button>
      </SideDrawer>,
    );

    const aside = host.querySelector<HTMLElement>('aside[role="dialog"]')!;
    expect(aside.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(aside);
    expect(aside.parentElement?.classList.contains('z-20')).toBe(true);
    expect(aside.dataset.state).toBe('open');
    expect(aside.classList.contains('side-drawer-panel')).toBe(true);

    aside.focus();
    expect(dispatchKey(aside, 'Escape').defaultPrevented).toBe(true);
    act(() => { vi.advanceTimersByTime(320); });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('ignores Escape when defaultPrevented is already set by an inner control', async () => {
    const onClose = vi.fn();
    await mountAndOpen(
      <SideDrawer label="Editor" maxWidth={480} initialFocus="input" onClose={onClose}>
        <input aria-label="Filter" onKeyDown={(event) => { if (event.key === 'Escape') event.preventDefault(); }} />
      </SideDrawer>,
    );

    const input = host.querySelector<HTMLElement>('input')!;
    expect(document.activeElement).toBe(input);
    dispatchKey(input, 'Escape');
    act(() => { vi.advanceTimersByTime(400); });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('wraps Tab when focus sits outside first..last, traps zero-focusable drawers, and ignores portaled Tab', async () => {
    const onClose = vi.fn();
    await mountAndOpen(
      <div>
        <button type="button" data-testid="outside">Outside</button>
        <SideDrawer label="Overview" maxWidth={520} onClose={onClose}>
          <div tabIndex={-1} data-testid="before-first">Header lead</div>
          <button type="button" data-testid="first">Open chat</button>
          <button type="button" role="tab" tabIndex={0} data-testid="last">Overview</button>
          <button type="button" role="tab" tabIndex={-1} data-testid="inactive">Reviews</button>
          <div data-autofocus="true" tabIndex={-1} data-testid="pane">Quiet scroll pane</div>
          {createPortal(<button type="button" data-testid="portal-btn">Portaled child</button>, document.body)}
        </SideDrawer>
      </div>,
    );

    const aside = host.querySelector<HTMLElement>('aside[role="dialog"]')!;
    const beforeFirst = host.querySelector<HTMLElement>('[data-testid="before-first"]')!;
    const first = host.querySelector<HTMLElement>('[data-testid="first"]')!;
    const last = host.querySelector<HTMLElement>('[data-testid="last"]')!;
    const pane = host.querySelector<HTMLElement>('[data-testid="pane"]')!;
    const portalBtn = document.body.querySelector<HTMLElement>('[data-testid="portal-btn"]')!;

    expect(document.activeElement).toBe(pane);
    expect(pressTab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    pane.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    beforeFirst.focus();
    expect(pressTab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    beforeFirst.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    aside.focus();
    expect(pressTab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    aside.focus();
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);

    portalBtn.focus();
    expect(dispatchKey(portalBtn, 'Tab').defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(portalBtn);

    await mountAndOpen(
      <SideDrawer label="Reviews" maxWidth={520} onClose={onClose}>
        <button type="button" data-testid="first">Close</button>
        <div data-autofocus="true" tabIndex={-1} data-testid="reviews-pane">
          <button type="button" data-testid="report-btn">Open report</button>
        </div>
      </SideDrawer>,
    );
    const reviewsPane = host.querySelector<HTMLElement>('[data-testid="reviews-pane"]')!;
    const reportBtn = host.querySelector<HTMLElement>('[data-testid="report-btn"]')!;
    reviewsPane.focus();
    expect(pressTab().defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(reportBtn);

    await mountAndOpen(
      <div>
        <button type="button" data-testid="outside">Outside</button>
        <SideDrawer label="Empty" maxWidth={400} onClose={onClose}>
          <p>Nothing interactive yet</p>
        </SideDrawer>
      </div>,
    );
    const emptyAside = host.querySelector<HTMLElement>('aside[role="dialog"]')!;
    expect(pressTab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(emptyAside);
    expect(pressTab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(emptyAside);
  });

  it('invokes the latest onClose after the exit animation and ignores prop changes while open', async () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();

    const staleOnClose = vi.fn();
    const latestOnClose = vi.fn();
    const configDrawer = (initialFocus: string, restoreFocus: boolean, onClose: () => void): React.JSX.Element => (
      <SideDrawer label="Config" maxWidth={620} initialFocus={initialFocus} restoreFocus={restoreFocus} onClose={onClose}>
        {(close) => (
          <>
            <input data-testid="first-input" />
            <input data-testid="second-input" />
            <button type="button" data-testid="close-btn" onClick={close}>Close</button>
          </>
        )}
      </SideDrawer>
    );

    await mountAndOpen(configDrawer("[data-testid='first-input']", true, staleOnClose));
    const secondInput = host.querySelector<HTMLElement>('[data-testid="second-input"]')!;
    secondInput.focus();
    expect(document.activeElement).toBe(secondInput);

    await mountAndOpen(configDrawer("[data-testid='close-btn']", false, staleOnClose));
    expect(document.activeElement).toBe(secondInput);

    const closeBtn = host.querySelector<HTMLButtonElement>('[data-testid="close-btn"]')!;
    act(() => { closeBtn.click(); vi.advanceTimersByTime(100); });
    expect(staleOnClose).not.toHaveBeenCalled();

    await act(async () => { root.render(configDrawer("[data-testid='close-btn']", false, latestOnClose)); });
    act(() => { vi.advanceTimersByTime(220); });
    expect(staleOnClose).not.toHaveBeenCalled();
    expect(latestOnClose).toHaveBeenCalledOnce();

    opener.remove();
  });
});
