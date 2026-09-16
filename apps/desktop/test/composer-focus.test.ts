import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { collapsesOnFocusOut } from '../ui/features/conversations/composer/model/focus.js';

const composerSource = readFileSync(
  new URL('../ui/features/conversations/composer/components/HarnessComposer.tsx', import.meta.url),
  'utf8',
);
const controllerSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useHarnessComposerController.ts', import.meta.url),
  'utf8',
);
const presentationSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useComposerPresentationState.ts', import.meta.url),
  'utf8',
);
const expandableSource = readFileSync(
  new URL('../ui/features/conversations/composer/hooks/useExpandableComposer.ts', import.meta.url),
  'utf8',
);

const sendButton = { name: 'send-button' } as unknown as EventTarget;
const sidebarButton = { name: 'sidebar-button' } as unknown as EventTarget;
const insideComposer = (target: EventTarget): boolean => target === sendButton;

test('pressing Send keeps the composer expanded when the webview reports no next focus target', () => {
  // WebKit does not focus a button on mouse press: the textarea blurs with a
  // null relatedTarget. Collapsing there removes Send from layout before
  // mouseup, so no click and no submit ever happen.
  assert.equal(collapsesOnFocusOut(null, insideComposer), false);
});

test('focus moving to a control inside the composer keeps it expanded', () => {
  assert.equal(collapsesOnFocusOut(sendButton, insideComposer), false);
});

test('focus moving to a control outside the composer collapses it', () => {
  assert.equal(collapsesOnFocusOut(sidebarButton, insideComposer), true);
});

test('the composer resolves collapse through the shared focus rule', () => {
  assert.match(composerSource, /useHarnessComposerController/);
  assert.match(controllerSource, /useComposerPresentationState/);
  assert.match(presentationSource, /useExpandableComposer/);
  assert.match(expandableSource, /collapsesOnFocusOut\(/);
  assert.doesNotMatch(
    expandableSource,
    /!\(nextTarget instanceof Node\) \|\| !event\.currentTarget\.contains\(nextTarget\)/,
  );
});
