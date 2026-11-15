import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { IntelligentUiHostContext } from '../../../../intelligent-ui/public.js';
import { clearViewStateForTests, readViewState } from '../../../../intelligent-ui/model/state-store.js';
import { projectPersonalContent } from '../../../../tasks/model/personal-projection.js';
import { PersonalMessageRow } from '../../../../tasks/components/PersonalMessageRow.js';
import type { HarnessLedgerItem } from '../../../../../entities/harness/model/ledger.js';
import { assistantMessageKey, liveTailMessageKey } from '../../model/stream.js';
import { HarnessThreadLiveTail, HarnessThreadTimeline } from '../HarnessThreadTimeline.js';
import { ThreadAssistantMessage } from '../ThreadAssistantMessage.js';

vi.mock('../../../../../platform/tauri/window.js', () => ({ openExternalUrl: vi.fn() }));

const VIEW = '{@state n = 2}\n<slider label="Guests" min={1} max={9} bind="n"/>\n<heading>{n} guests</heading>';
const REPLY = `Here is the planner.\n\n\`\`\`exec-ui\n${VIEW}\n\`\`\`\n\nAdjust it and I will continue.`;

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  clearViewStateForTests();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (node: React.JSX.Element): Promise<void> => act(async () => root.render(node));
const slider = (): HTMLInputElement => host.querySelector<HTMLInputElement>('input[type="range"]')!;

async function drag(to: number): Promise<void> {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider(), String(to));
    slider().dispatchEvent(new Event('input', { bubbles: true }));
  });
}

test('draws the view between the prose around it', async () => {
  await render(<ThreadAssistantMessage content={REPLY} />);
  expect(host.textContent).toContain('Here is the planner.');
  expect(host.textContent).toContain('2 guests');
  expect(host.textContent).toContain('Adjust it and I will continue.');
  expect(host.textContent).not.toContain('exec-ui');
  expect(host.textContent).not.toContain('@state');
});

test('sends through the surface the transcript sits in', async () => {
  const send = vi.fn();
  await render(
    <IntelligentUiHostContext.Provider value={{ send }}>
      <ThreadAssistantMessage content={`\`\`\`exec-ui\n<button action="send" message="Book it">Book</button>\n\`\`\``} />
    </IntelligentUiHostContext.Provider>,
  );
  await act(async () => host.querySelector('button')!.click());
  expect(send).toHaveBeenCalledExactlyOnceWith('Book it');
});

test('keeps the view and what was changed when a streaming reply settles', async () => {
  const key = 'turn-1:item-1';
  await render(<ThreadAssistantMessage content={REPLY.slice(0, REPLY.indexOf('</heading>') + 5)} streaming messageKey={key} />);
  expect(host.textContent).toContain('2 guests');
  await drag(6);
  await render(<ThreadAssistantMessage content={REPLY} messageKey={key} />);
  expect(slider().value).toBe('6');
  expect(host.textContent).toContain('6 guests');
});

test('shows a view still being written as far as it has arrived', async () => {
  await render(<ThreadAssistantMessage content={`Plan:\n\n\`\`\`exec-ui\n<card title="Menu"><text>Starter</text><te`} streaming />);
  expect(host.textContent).toContain('Starter');
  expect(host.textContent).not.toContain('<te');
});

test('shows the format as text when a reply explains it inside another code block', async () => {
  await render(<ThreadAssistantMessage content={'Write it like:\n\n````markdown\n```exec-ui\n<text>demo</text>\n```\n````'} />);
  expect(host.querySelector('[aria-label="Interactive view"]')).toBeNull();
  expect(host.textContent).toContain('<text>demo</text>');
});

test('leaves replies without a view exactly as before', async () => {
  await render(<ThreadAssistantMessage content={'Plain **reply** about exec-ui'} />);
  expect(host.querySelector('strong')?.textContent).toBe('reply');
  expect(host.querySelector('[aria-label="Interactive view"]')).toBeNull();
});

test('switching messageKey on a mounted ThreadAssistantMessage isolates state and survives live-tail settlement and tab switch', async () => {
  await render(<ThreadAssistantMessage content={REPLY} messageKey="turn-1:item-1" />);
  await drag(7);
  await render(<ThreadAssistantMessage content={REPLY} messageKey="turn-2:item-2" />);
  expect(slider().value).toBe('2');
  expect(readViewState('turn-2:item-2#0')).toEqual({});

  const tail = {
    conversationId: 'conv-1',
    execTurnId: 'turn-live-1',
    itemId: 'assistant-msg-1',
    baselineAssistantSequence: 0,
    text: REPLY.slice(0, REPLY.indexOf('</heading>') + 5),
    bytes: 120,
  };
  const settledItem: HarnessLedgerItem = {
    id: 'canonical:abc',
    sequence: 2,
    source: 'harness',
    kind: 'assistant_message',
    turnId: 'turn-live-1',
    parentItemId: null,
    contentOrigin: 'harness_generated',
    textContent: REPLY,
    payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'assistant-msg-1', semanticType: 'assistant.message', status: 'succeeded' }),
    contentSha256: null,
    createdAt: 100,
    contentBlocks: [],
    contentBlocksTruncated: false,
  };
  expect(liveTailMessageKey(tail)).toBe(assistantMessageKey(settledItem));

  await render(<HarnessThreadLiveTail tails={[tail]} />);
  await drag(8);
  const renderSettled = () => render(
    <HarnessThreadTimeline
      timeline={[{ kind: 'standalone', item: settledItem }]}
      leadingMarkers={[]}
      markersAfterEntry={new Map()}
      incompleteTurns={new Set()}
      completionSummary={null}
      latestCompletedTurn="turn-live-1"
      conversationId="conv-1"
      worktreePath={null}
      decisionsByItemId={new Map()}
      settledByItemId={new Map()}
      onOpenAttachment={async () => undefined}
      onRespond={async () => undefined}
    />,
  );
  await renderSettled();
  expect(slider().value).toBe('8');
  await act(async () => root.unmount());
  root = createRoot(host);
  await renderSettled();
  expect(slider().value).toBe('8');

  const projected = projectPersonalContent([{ ...settledItem, turnId: 'turn-personal-1', payloadJson: JSON.stringify({ kind: 'item_upsert', itemId: 'p-msg-1' }) }]);
  const personalTail = { ...tail, execTurnId: 'turn-personal-1', itemId: 'p-msg-1' };
  await render(<ThreadAssistantMessage content={personalTail.text} streaming messageKey={liveTailMessageKey(personalTail)} />);
  await drag(5);
  const personalRow = projected[0]!;
  if (personalRow.kind === 'message') {
    await render(<PersonalMessageRow message={personalRow} onOpenAttachment={() => undefined} />);
  }
  expect(slider().value).toBe('5');
});
