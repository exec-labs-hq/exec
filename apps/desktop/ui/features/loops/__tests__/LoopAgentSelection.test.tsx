import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessModel } from '../../../../../../packages/core/src/harness-host/protocol.js';
import { AgentModelConfigRow } from '../../agents/public.js';

vi.mock('../../conversations/public.js', () => ({modelEffortLabel: (id: string) => id}));
let host: HTMLDivElement;
let root: Root;
const models: HarnessModel[] = [
  {id: 'model-first', displayName: 'First model', isDefault: false, efforts: [{id: 'low'}, {id: 'high'}]},
  {id: 'model-default', displayName: 'Native default', isDefault: true},
];
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove();});
async function render(modelId: string | null, effort: string | null = null) {
  await act(async () => root.render(<AgentModelConfigRow agent={{kind: 'managed'}} models={models} loading={false}
    selectedModelId={modelId} efforts={modelId === 'model-first' ? models[0]!.efforts! : []}
    selectedEffort={effort} onSelectModel={vi.fn()} onSelectEffort={vi.fn()} />));
}

test('a null model selection visibly represents the native default rather than the first catalog model', async () => {
  await render(null);
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!.value).toBe('');
});

test('a saved model missing from the latest catalog remains visibly identified as the saved selection', async () => {
  await render('model-retired');
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Model"]')!.value).toBe('model-retired');
});

test('a null reasoning effort visibly preserves the native default instead of showing low', async () => {
  await render('model-first');
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Effort"]')!.value).toBe('');
});
