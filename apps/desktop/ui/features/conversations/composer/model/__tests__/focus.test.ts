import { expect, test } from 'vitest';

import { collapsesOnFocusOut } from '../focus.js';

const sendButton = { name: 'send-button' } as unknown as EventTarget;
const sidebarButton = { name: 'sidebar-button' } as unknown as EventTarget;
const insideComposer = (target: EventTarget): boolean => target === sendButton;

test('pressing Send keeps the composer expanded when the webview reports no next focus target', () => {
  // WebKit does not focus a button on mouse press: the textarea blurs with a
  // null relatedTarget. Collapsing there removes Send from layout before
  // mouseup, so no click and no submit ever happen.
  expect(collapsesOnFocusOut(null, insideComposer)).toBe(false);
});

test('focus moving to a control inside the composer keeps it expanded', () => {
  expect(collapsesOnFocusOut(sendButton, insideComposer)).toBe(false);
});

test('focus moving to a control outside the composer collapses it', () => {
  expect(collapsesOnFocusOut(sidebarButton, insideComposer)).toBe(true);
});
