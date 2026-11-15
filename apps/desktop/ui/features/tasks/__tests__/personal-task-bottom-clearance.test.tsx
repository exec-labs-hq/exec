import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { LiveTaskChat } from '../components/LiveTaskChat.js';
import { chatView, item, ports } from './personal-chat-fixture.js';

let seenPaddingBottom: number | undefined;

vi.mock('../../conversations/transcript/public.js', async () => {
  const base = await (await import('./personal-chat-mocks.js')).transcriptMock();
  const actual = await import('../../conversations/transcript/model/composer-clearance.js');
  return {
    ...base,
    surfaceBottomInset: actual.surfaceBottomInset,
    TranscriptViewport: ({ scrollPaddingBottom, transcriptContent }: { scrollPaddingBottom?: number; transcriptContent: React.ReactNode }) => {
      seenPaddingBottom = scrollPaddingBottom;
      return <div data-padding-bottom={scrollPaddingBottom}>{transcriptContent}</div>;
    },
  };
});
vi.mock('../../orchestration/public.js', async () => (await import('./personal-chat-mocks.js')).orchestrationMock());

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  seenPaddingBottom = undefined;
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.clearAllMocks(); });

test('PersonalTaskChat applies surfaceBottomInset breathing room above the docked composer like HarnessThreadView', async () => {
  ports.run.mockReturnValue(null);
  ports.view.mockReturnValue(chatView([item('a', 1, 'assistant_message', 'Trailing line')]));
  await act(async () => root.render(
    <LiveTaskChat
      conversationId="personal"
      purpose="personal"
      worktreePath={null}
      bottomInset={96}
      onViewChanges={vi.fn()}
      onReviewChanges={vi.fn()}
      onReconnect={vi.fn()}
      onStartNewChat={vi.fn()}
      onStateChange={vi.fn()}
      onCompose={vi.fn()}
    />,
  ));
  expect(seenPaddingBottom).toBe(112);
});
