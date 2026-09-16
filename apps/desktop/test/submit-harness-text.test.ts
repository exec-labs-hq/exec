import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const composerRuntimeSource = readFileSync(new URL('../ui/app/console/composition/runtime/useConsoleComposerRuntime.ts', import.meta.url), 'utf8');
const publicPortSource = readFileSync(
  new URL('../ui/features/conversations/public.ts', import.meta.url),
  'utf8',
);
const submitSource = readFileSync(
  new URL('../ui/features/conversations/workspace/useSubmitHarnessText.ts', import.meta.url),
  'utf8',
);

test('workspace submission sends before clearing retry state or naming its tab', () => {
  assert.match(composerRuntimeSource, /useSubmitHarnessText/);
  assert.match(composerRuntimeSource, /const \{ submitHarnessText \} = useSubmitHarnessText\(\{[\s\S]*?setConversationResumeStates: root\.setConversationResumeStates,[\s\S]*?setWorkspaceTabs: workspace\.setWorkspaceTabs,[\s\S]*?\}\)/);
  assert.match(publicPortSource, /useSubmitHarnessText.*workspace\/useSubmitHarnessText/);
  assert.match(submitSource, /from '\.\.\/\.\.\/\.\.\/platform\/tauri\/harness\/sessions\.js'/);
  assert.doesNotMatch(submitSource, /shared\/ipc|activeTaskConversation|submitVoiceHarnessText/);

  const submit = submitSource.slice(submitSource.indexOf('const submitHarnessText'));
  const sendAt = submit.indexOf('await sendHarnessText(ready.binding.sessionId, text, pastedText, displayText, undefined, effort)');
  const retryAt = submit.indexOf('setConversationResumeStates');
  const nameAt = submit.indexOf('nameChatFromFirstMessage(current, ready.binding.sessionId, displayText)');
  assert.ok(sendAt >= 0 && sendAt < retryAt && retryAt < nameAt, 'only an accepted send clears retry state and names the tab');
  assert.match(submit, /if \(!current\[ready\.binding\.sessionId\]\) return current;[\s\S]*?delete next\[ready\.binding\.sessionId\];/);
});
