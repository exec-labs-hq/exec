import { afterEach, expect, test } from 'vitest';

import { isPageCovered } from '../useBrowserFreeze.js';

function box(element: HTMLElement, left: number, top: number, width: number, height: number): HTMLElement {
  element.getBoundingClientRect = () => new DOMRect(left, top, width, height);
  return element;
}

function page(): HTMLElement {
  const element = box(document.createElement('div'), 200, 100, 800, 600);
  document.body.append(element);
  return element;
}

afterEach(() => {
  document.body.replaceChildren();
});

test('a menu overlapping the page covers it', () => {
  const target = page();
  const menu = box(document.createElement('div'), 100, 50, 240, 200);
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  expect(isPageCovered(target)).toBe(true);
});

test('a menu beside the page, a closed menu, and a wrapper around the page do not', () => {
  const target = page();
  const beside = box(document.createElement('div'), 0, 0, 150, 300);
  beside.setAttribute('role', 'menu');
  const closed = box(document.createElement('div'), 300, 300, 0, 0);
  closed.setAttribute('role', 'listbox');
  const wrapper = box(document.createElement('div'), 0, 0, 1200, 800);
  wrapper.setAttribute('role', 'dialog');
  wrapper.append(target);
  document.body.append(beside, closed, wrapper);
  expect(isPageCovered(target)).toBe(false);
});

test('any open modal covers the page even when it does not overlap it', () => {
  const target = page();
  const modal = box(document.createElement('div'), 0, 0, 100, 100);
  modal.setAttribute('aria-modal', 'true');
  document.body.append(modal);
  expect(isPageCovered(target)).toBe(true);
});

test('an error notice or alert overlapping the page covers it, while one in another pane does not', () => {
  const target = page();
  const inLeftPane = box(document.createElement('div'), 12, 48, 160, 72);
  inLeftPane.setAttribute('data-error-notice', '');
  const leftAlert = box(document.createElement('div'), 12, 140, 160, 48);
  leftAlert.setAttribute('role', 'alert');
  document.body.append(inLeftPane, leftAlert);
  expect(isPageCovered(target)).toBe(false);

  const floatingError = box(document.createElement('div'), 120, 48, 520, 88);
  floatingError.setAttribute('data-error-notice', '');
  document.body.append(floatingError);
  expect(isPageCovered(target)).toBe(true);

  floatingError.remove();
  const floatingAlert = box(document.createElement('div'), 240, 48, 420, 64);
  floatingAlert.setAttribute('role', 'alert');
  document.body.append(floatingAlert);
  expect(isPageCovered(target)).toBe(true);
});
