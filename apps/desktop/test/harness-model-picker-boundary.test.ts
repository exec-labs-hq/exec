import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(`../ui/${path}`, import.meta.url), 'utf8');
const picker = read('features/conversations/composer/components/HarnessModelPicker.tsx');
const menus = read('features/conversations/composer/components/HarnessModelPickerMenus.tsx');
const composerPort = read('features/conversations/composer/public.ts');
const conversationSelector = read('features/conversations/composer/components/ComposerSelectorRow.tsx');
const planSelector = read('features/plans/editor/composer/components/PlanComposerSelectorRow.tsx');
const documentHeader = read('features/workspace/documents/markdown/composer/components/DocumentComposerHeader.tsx');

test('the model picker has final Composer ownership', () => {
  assert.ok(picker.split('\n').length < 200);
  assert.ok(menus.split('\n').length < 200);
  assert.match(composerPort, /HarnessModelPicker/);
  for (const source of [picker, menus]) assert.doesNotMatch(source, /console\//);
});

test('all prompt surfaces consume the final selector while retaining selection behavior', () => {
  assert.match(conversationSelector, /from '.\/HarnessModelPicker\.js';/);
  assert.match(planSelector, /from '..\/..\/..\/..\/conversations\/composer\/public\.js';/);
  assert.match(documentHeader, /from '..\/..\/..\/..\/..\/conversations\/composer\/public\.js';/);
  assert.match(picker, /native_default_only/);
  assert.match(menus, /Retry models/);
  assert.match(menus, /role="listbox"/);
  assert.match(menus, />Terminal<\/SectionLabel>/);
});
