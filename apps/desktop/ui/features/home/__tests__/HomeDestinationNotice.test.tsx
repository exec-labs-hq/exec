import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { HomeDestinationNotice } from '../components/HomeDestinationNotice.js';

vi.mock('@astryxdesign/core/Icon', () => ({ Icon: () => <span /> }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const labels = () => [...host.querySelectorAll('button')].map(button => button.textContent);

test('with neither a bot nor a project it offers to create either', async () => {
  const createBot = vi.fn(); const openProject = vi.fn();
  await act(async () => root.render(<HomeDestinationNotice reason="nothing-yet" onCreateBot={createBot} onOpenProject={openProject} />));
  expect(host.querySelector('[role=status]')?.textContent).toContain('Create a bot or add a project');
  expect(labels()).toEqual(['Create bot', 'Add project']);
  const [bot, project] = [...host.querySelectorAll('button')];
  await act(async () => bot?.click()); await act(async () => project?.click());
  expect(createBot).toHaveBeenCalledOnce(); expect(openProject).toHaveBeenCalledOnce();
});

test('with projects but no destination it asks for a choice and only offers a new bot', async () => {
  await act(async () => root.render(<HomeDestinationNotice reason="choose" onCreateBot={vi.fn()} onOpenProject={vi.fn()} />));
  expect(host.querySelector('[role=status]')?.textContent).toContain('Choose a project, or create a bot');
  expect(labels()).toEqual(['Create bot']);
});

test('without a bot-creation flow only the project action remains', async () => {
  await act(async () => root.render(<HomeDestinationNotice reason="nothing-yet" onOpenProject={vi.fn()} />));
  expect(labels()).toEqual(['Add project']);
});
