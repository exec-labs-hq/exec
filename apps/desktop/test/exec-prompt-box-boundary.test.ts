import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function read(relativePath: string): string {
  return readFileSync(new URL(relativePath, import.meta.url), 'utf8');
}

test('final Exec prompt input preserves controlled submission and accessible presentation', () => {
  const controller = read('../ui/features/conversations/composer/exec-prompt-box/hooks/useExecPromptBoxController.ts');
  const home = read('../ui/features/conversations/composer/exec-prompt-box/components/ExecPromptBoxHome.tsx');
  const docked = read('../ui/features/conversations/composer/exec-prompt-box/components/ExecPromptBoxDocked.tsx');
  const picker = read('../ui/features/conversations/composer/exec-prompt-box/components/ExecPromptRepositoryPicker.tsx');

  assert.match(controller, /const controlled = value !== undefined;/);
  assert.match(controller, /if \(!controlled\) setInternalText\(next\);[\s\S]*?onTextChange\?\.\(next\);/);
  assert.match(controller, /input\.style\.height = '0px';[\s\S]*?input\.style\.overflowY = input\.scrollHeight > cap \? 'auto' : 'hidden';/);
  assert.match(controller, /const submittedText = text\.trim\(\);[\s\S]*?if \(!submittedText \|\| submitting\) return;/);
  assert.match(controller, /if \(isSubmitDisabled\) \{[\s\S]*?onSubmitBlocked\?\.\(\);[\s\S]*?return;/);
  assert.match(controller, /if \(!preserveOnSubmit\) setText\(''\);[\s\S]*?finally \{[\s\S]*?inputRef\.current\?\.focus\(\);/);
  for (const source of [home, docked]) {
    assert.match(source, /event\.key === 'Enter' && !event\.shiftKey && !event\.nativeEvent\.isComposing/);
    assert.match(source, /event\.preventDefault\(\);[\s\S]*?void submit\(\);/);
    assert.match(source, /aria-label="Prompt"/);
  }
  assert.match(home, /aria-disabled=\{isSubmitDisabled \|\| undefined\}/);
  assert.match(picker, /role="listbox"/);
  assert.match(picker, /aria-haspopup="listbox"/);
  assert.match(picker, /setRepositoryPickerOpen\(false\);[\s\S]*?setRepositorySearch\(''\);/);
  for (const source of [controller, home, docked, picker]) {
    assert.doesNotMatch(source, /console\//, 'final Composer input leaves do not import Console implementation');
  }
});
