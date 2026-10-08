import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CandidateDraftForm } from '../CandidateDraftForm.js';
import type { MemoryCandidateRecord } from '../../model/types.js';

const candidate = { id: 'c1', title: 'T', body: '**Bold** lesson', relation: 'new' } as unknown as MemoryCandidateRecord;

test('the lesson shows rendered markdown by default and becomes editable on demand', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <CandidateDraftForm candidate={candidate} title="T" body="**Bold** lesson" scope="user_global"
      onTitleChange={vi.fn()} onBodyChange={vi.fn()} onScopeChange={vi.fn()} projectId={null} projects={[]} onProjectChange={vi.fn()} />,
  ));
  expect(host.querySelector('strong')?.textContent).toBe('Bold');
  expect(host.querySelector('textarea')).toBeNull();
  const edit = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Edit')!;
  await act(async () => edit.click());
  expect(host.querySelector('textarea')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
});
