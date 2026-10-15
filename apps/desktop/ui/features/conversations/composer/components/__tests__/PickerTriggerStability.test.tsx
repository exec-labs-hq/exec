import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test } from 'vitest';
import type { HarnessInventoryItem, HarnessModel } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { ModelMakerIcon } from '../../../../../components/brand/ModelMakerIcon.js';
import { HarnessModelPicker } from '../HarnessModelPicker.js';

let host: HTMLDivElement; let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const models: HarnessModel[] = [{ id: 'gpt', displayName: 'GPT', isDefault: true, defaultEffort: 'medium', efforts: [{ id: 'low' }, { id: 'medium' }] }];
const inventory = [{ harnessId: 'codex', displayName: 'Codex', tier: 'A', capabilities: { modelSelection: 'full' } }] as unknown as HarnessInventoryItem[];
function Host() {
  const [picker, setPicker] = useState<'harness' | 'model' | null>(null);
  return <HarnessModelPicker inventory={inventory} harnessId="codex" modelId="gpt" models={models} modelsLoading={false}
    picker={picker} onPickerChange={setPicker} onHarnessChange={() => {}} onModelChange={() => {}} onOpenAgentSettings={() => {}} compact />;
}

test('opening and closing a compact picker never replaces its trigger button', async () => {
  await act(async () => root.render(<Host />));
  const [agent, model] = [...host.querySelectorAll('button')];
  for (const trigger of [agent!, model!]) {
    await act(async () => trigger.click());
    expect(trigger.isConnected).toBe(true);
    await act(async () => trigger.click());
    expect(trigger.isConnected).toBe(true);
  }
});

test('a maker logo is a sized block, never an inline span that collapses to zero', () => {
  const html = (maker: string) => { const el = document.createElement('div'); const r = createRoot(el); act(() => r.render(<ModelMakerIcon maker={maker} />)); const out = el.innerHTML; act(() => r.unmount()); return out; };
  expect(html('google')).toMatch(/class="[^"]*\bblock\b/);
});

test('a maker with no logo, or no maker yet, shows the default glyph at full strength', () => {
  for (const maker of ['', 'some-new-lab']) {
    const el = document.createElement('div'); const r = createRoot(el);
    act(() => r.render(<ModelMakerIcon maker={maker} />));
    expect(el.querySelector('svg')).not.toBeNull();
    expect(el.innerHTML).not.toContain('text-muted-foreground');
    act(() => r.unmount());
  }
});
