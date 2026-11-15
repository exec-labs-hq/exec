import { act, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type * as SegmentsModule from '@exec-core/exec-ui/segments.js';

const counts = vi.hoisted(() => ({ splitCalls: 0 }));
vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: vi.fn() }));
vi.mock('@exec-core/exec-ui/segments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SegmentsModule>();
  return {
    ...actual,
    splitMessage: (content: string) => {
      counts.splitCalls += 1;
      return actual.splitMessage(content);
    },
  };
});

import { ThreadAssistantMessage } from '../../conversations/transcript/components/ThreadAssistantMessage.js';
import { PersonalMessageRow } from '../../tasks/components/PersonalMessageRow.js';
import type { PersonalMessage } from '../../tasks/model/personal-types.js';
import { IntelligentUiBlock } from '../components/IntelligentUiBlock.js';
import { clearViewStateForTests, peekViewState } from '../model/state-store.js';

const VIEW = 'Calc.\n\n```exec-ui\n{@state n = 4}\n<card title="Plan"><slider label="Seats" min={1} max={20} bind="n"/><stat label="Total" value={n * 10}/></card>\n```';

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clearViewStateForTests();
  counts.splitCalls = 0;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('settled PersonalMessageRow and ThreadAssistantMessage views skip re-rendering when a new streaming tail updates', async () => {
  const history: PersonalMessage[] = Array.from({ length: 20 }, (_, i) => ({
    kind: 'message',
    id: `m-${i}`,
    role: 'assistant',
    text: VIEW,
    viewKey: `turn-${i}:m-${i}`,
    createdAt: i + 1,
  }));
  const onOpenAttachment = () => undefined;

  const renderTurn = (tailText: string) =>
    act(async () => {
      root.render(
        <div>
          {history.map((m) => (
            <PersonalMessageRow key={m.id} message={m} onOpenAttachment={onOpenAttachment} />
          ))}
          <ThreadAssistantMessage content={tailText} streaming messageKey="turn-live:tail" />
        </div>,
      );
    });

  await renderTurn('```exec-ui\n<card title="Live"><text>Step 1</text>');
  expect(counts.splitCalls).toBe(21);
  counts.splitCalls = 0;

  await renderTurn('```exec-ui\n<card title="Live"><text>Step 1</text><text>Step 2</text>');
  expect(counts.splitCalls).toBe(1);
});

test('IntelligentUiBlock is pure under StrictMode without mutating state-store during render', async () => {
  await act(async () => {
    root.render(
      <StrictMode>
        <IntelligentUiBlock
          source={'{@state count = 3}<slider label="Count" min={1} max={10} bind="count"/><heading>{count} items</heading>'}
          streaming={false}
          stateKey="strict:item#0"
        />
      </StrictMode>,
    );
  });
  expect(peekViewState('strict:item#0')).toEqual({});
  expect(host.textContent).toContain('3 items');
});
