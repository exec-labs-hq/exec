import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { setModelEffort } from '../../../../../features/conversations/model-effort-public.js';
import type { VoiceChatTarget } from '../../../../../features/voice/public.js';
import { useConsoleVoiceChat } from '../useConsoleVoiceChat.js';

const voiceTarget: VoiceChatTarget = {
  accountId: 'account-1',
  repositoryId: 'repo-1',
  repositoryName: 'Motion graphics',
  selectionRevision: 0,
  context: 'Open video project video-1 with the video_* tools only.',
  ready: {
    binding: { sessionId: 'editor-chat', harnessId: 'claude_code', modelId: 'opus' },
    models: [{ id: 'opus', displayName: 'Claude Opus', defaultEffort: 'high', efforts: [{ id: 'low' }, { id: 'high' }] }],
  } as VoiceChatTarget['ready'],
};
const submit = vi.fn(async () => undefined);
let voice: ReturnType<typeof useConsoleVoiceChat>;
let root: Root;

function Probe({ accountId, revision }: { accountId: string; revision: number }): null {
  voice = useConsoleVoiceChat(voiceTarget, accountId, submit, revision);
  return null;
}

const show = (accountId: string, revision = 0) => act(async () => root.render(<Probe accountId={accountId} revision={revision} />));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  submit.mockClear();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); });

test('the Editor call sends to its exact chat using the model effort chosen in the composer', async () => {
  setModelEffort('opus', 'low');
  await show('account-1');
  expect(voice).toMatchObject({
    sessionId: 'editor-chat', agent: { harnessId: 'claude_code', modelId: 'opus' },
  });
  const pending = await voice!.admit('Reduce the transition to a second.', 'The selected clip is the intro.');
  expect(pending.sessionId).toBe('editor-chat');
  await pending.submit();
  expect(submit).toHaveBeenCalledExactlyOnceWith(
    expect.stringMatching(/video_\* tools only\..*\[Voice request\..*The selected clip is the intro\..*Reduce the transition/su),
    [], 'Reduce the transition to a second.', voiceTarget.ready, 'low',
  );
});

test('a prior account cannot send a prepared editor request after the account changes', async () => {
  await show('account-1');
  const pending = await voice!.admit('Move the cut.');
  await show('account-2');
  expect(voice).toBeNull();
  await expect(pending.submit()).rejects.toThrow('This video call has ended.');
  expect(submit).not.toHaveBeenCalled();
});

test('an explicit Voice selection supersedes the Editor chat before its pending work can send', async () => {
  await show('account-1');
  const pending = await voice!.admit('Move the cut.');
  await show('account-1', 1);
  expect(voice).toBeNull();
  await expect(pending.submit()).rejects.toThrow('This video call has ended.');
  expect(submit).not.toHaveBeenCalled();
});
