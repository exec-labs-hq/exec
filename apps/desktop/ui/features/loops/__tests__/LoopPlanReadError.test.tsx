import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LoopConfigurationPlan } from '../components/LoopConfigurationPlan.js';
import { emptyDraft } from '../model/loop-configuration.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  host=document.createElement('div'); document.body.append(host); root=createRoot(host);
});
afterEach(async () => {await act(async () => root.unmount()); host.remove();});
async function render(planError: string | null) {
  const options={eligible:[],inventoryStatus:'ready' as const,models:[],modelLoading:false,modelError:null,
    plans:[],planLoading:false,planError,retryModels:vi.fn(),retryPlans:vi.fn()};
  await act(async () => root.render(<LoopConfigurationPlan draft={emptyDraft('project-1')} options={options} onUpdate={vi.fn()} />));
}

test('an unavailable plan read cannot claim that the Project has no plans', async () => {
  await render("Couldn't load plans.");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(document.body.querySelector('[data-exec-standalone-toast] [role="alert"]')?.textContent).toContain("Couldn't load plans.");
  expect(host.textContent).not.toContain('No plans in this Project yet.');
});

test('a successfully loaded empty plan list still explains that there are no plans', async () => {
  await render(null);
  expect(host.textContent).toContain('No plans in this Project yet.');
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
