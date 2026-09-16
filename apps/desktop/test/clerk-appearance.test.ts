/**
 * Contract tests for the Clerk account surfaces.
 *
 * The account modal once opened cramped and undersized because the sidebar's
 * `UserButton` overrode Clerk element descriptors that are shared with the
 * account modal. These tests pin the two rules that prevent that from returning:
 * Exec owns the trigger, and Clerk is styled only through documented variables
 * resolved from the token file.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

const sidebar = read('../ui/features/navigation/sidebar/SidebarAccountButton.tsx');
const appearance = read('../ui/platform/clerk/clerk-appearance.ts');
const consoleShellRuntime = read('../ui/app/console/composition/runtime/useConsoleShellRuntime.ts');
const generalAccount = read('../ui/features/settings/general/components/AccountSettingsGroup.tsx');

test('the sidebar renders its own account row instead of a Clerk widget', () => {
  // The import list, not the prose: this file explains why the widget is gone.
  assert.doesNotMatch(sidebar, /import \{[^}]*UserButton[^}]*\} from '@clerk\/react'/);
  assert.doesNotMatch(sidebar, /<UserButton/);
  // Element class overrides pin Clerk's internal DOM and leak across components.
  assert.doesNotMatch(sidebar, /userButtonPopover|userPreviewAvatarBox|rootBox:/);
  assert.match(sidebar, /openUserProfile\(execClerkAppearance\(\)\)/);
});

test('every Clerk account surface opens with the shared Exec appearance', () => {
  for (const [name, source] of [['console', consoleShellRuntime], ['general', generalAccount], ['sidebar', sidebar]] as const) {
    const calls = source.match(/openUserProfile\([^)]*\)/g) ?? [];
    assert.ok(calls.length > 0, `${name} should open the account modal`);
    for (const call of calls) {
      assert.match(call, /execClerkAppearance\(\)/, `${name} must not open Clerk unstyled: ${call}`);
    }
  }
});

test('the Clerk appearance restates no design values of its own', () => {
  // Colors must resolve from index.css at open time, so a theme switch follows.
  assert.doesNotMatch(appearance, /#[\da-fA-F]{3,8}\b/);
  assert.doesNotMatch(appearance, /rgba?\s*\(/);
  assert.match(appearance, /getComputedStyle/);
  assert.match(appearance, /--radius-small/);
});

test('the Clerk appearance sets no element class overrides', () => {
  assert.doesNotMatch(appearance, /elements\s*:/);
  assert.match(appearance, /variables/);
});
