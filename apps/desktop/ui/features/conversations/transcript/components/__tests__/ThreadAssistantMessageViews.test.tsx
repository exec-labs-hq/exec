import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { IntelligentUiHostContext } from '../../../../intelligent-ui/public.js';
import { clearViewStateForTests } from '../../../../intelligent-ui/model/state-store.js';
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
