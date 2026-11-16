import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { VoiceModelMenu } from '../VoicePickerPanels.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => { root.unmount(); }); host.remove(); });

const efforts = [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }];
const show = async (models: Array<{ id: string; name: string; efforts?: typeof efforts }>): Promise<void> => {
  await act(async () => {
    root.render(<VoiceModelMenu models={models} selectedId="m1" effort="low" view="effort" onViewChange={vi.fn()} onChooseModel={vi.fn()} onChooseEffort={vi.fn()} />);
  });
};

test('the effort heading leads on to the models only when there is another model to choose', async () => {
  await show([{ id: 'm1', name: 'One', efforts }, { id: 'm2', name: 'Two' }]);
  expect(host.querySelector('button[title="Choose model"]')).not.toBeNull();
  await show([{ id: 'm1', name: 'One', efforts }]);
  expect(host.querySelector('[role=slider]')).not.toBeNull();
  expect(host.querySelector('button[title="Choose model"]')).toBeNull();
});
