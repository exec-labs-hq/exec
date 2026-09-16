import { act } from 'react';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { emptyDraft } from '../../model/loop-configuration.js';
import { LoopConfigurationTrigger } from '../LoopConfigurationTrigger.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string): string => readFileSync(resolve(here, path), 'utf8');

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('trigger choices retain their controlled selection and unavailable Event guard', async () => {
  const onUpdate = vi.fn();
  await act(async () => {
    root.render(<LoopConfigurationTrigger draft={emptyDraft('project_1', 'Watch drift.')} editing={false} onUpdate={onUpdate} />);
  });

  const choices = host.querySelectorAll<HTMLButtonElement>('[role="radio"]');
  expect(choices).toHaveLength(3);
  expect(choices[0]?.getAttribute('aria-checked')).toBe('true');
  expect(choices[2]?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => choices[1]?.click());
  expect(onUpdate).toHaveBeenCalledWith({ type: 'scheduled' });
  await act(async () => choices[2]?.click());
  expect(onUpdate).toHaveBeenCalledOnce();
});

test('final configuration owners are facade-free', () => {
  for (const path of [
    '../../model/loop-configuration.ts',
    '../LoopConfigurationDefinition.tsx',
    '../LoopConfigurationForm.tsx',
    '../LoopConfigurationPolicy.tsx',
    '../LoopConfigurationTrigger.tsx',
    '../LoopScheduleCalendar.tsx',
    '../LoopSchedulePicker.tsx',
    '../LoopTimeControl.tsx',
    '../LoopConfigurationDrawer.tsx',
    '../../screens/LoopConfigurationPage.tsx',
  ]) {
    const source = read(path);
    expect(source).not.toContain('console/');
  }
});
