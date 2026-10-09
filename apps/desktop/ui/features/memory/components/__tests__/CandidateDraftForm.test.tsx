import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, test, vi } from 'vitest';
import { CandidateDraftForm } from '../CandidateDraftForm.js';
import type { MemoryCandidateRecord } from '../../model/types.js';

const candidate: MemoryCandidateRecord = {
  id: 'c1', title: 'T', body: '**Bold** lesson', relation: 'new',
  scope_kind: 'project', scope_id: 'project-1', labels: [], refs: [],
  status: 'pending', origin: 'scan', confidence_level: 'high', confidence: 0.9, created_at: 1_710_000_000,
};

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
  const edit = host.querySelector<HTMLButtonElement>('[aria-label="Edit lesson"]')!;
  await act(async () => edit.click());
  expect(host.querySelector('textarea')).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

test('the suggested title renders inline code by default and remains independently editable', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  function Draft() {
    const [title, setTitle] = useState('Use `pnpm` before installing');
    return <CandidateDraftForm candidate={candidate} title={title} body="**Bold** lesson" scope="project"
      onTitleChange={setTitle} onBodyChange={vi.fn()} onScopeChange={vi.fn()} projectId="project-1" projects={[]} onProjectChange={vi.fn()} />;
  }
  try {
    await act(async () => root.render(<Draft />));
    expect(host.querySelector('#candidate-title code')?.textContent).toBe('pnpm');
    expect(host.querySelector('#candidate-title')?.textContent).toBe('Use pnpm before installing');
    expect(host.querySelector('#candidate-title input, input#candidate-title')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit title"]')!.click());
    const input = host.querySelector<HTMLInputElement>('input#candidate-title')!;
    expect(input.value).toBe('Use `pnpm` before installing');
    expect(host.querySelector('#candidate-body strong')?.textContent).toBe('Bold');
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Use `npm ci` for the lockfile');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Preview title"]')!.click());
    expect(host.querySelector('#candidate-title code')?.textContent).toBe('npm ci');
    expect(host.querySelector('input#candidate-title')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Edit lesson"]')!.click());
    expect(host.querySelector('textarea#candidate-body')).not.toBeNull();
    expect(host.querySelector('#candidate-title code')?.textContent).toBe('npm ci');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test('rewrite warnings reflect the edited title and lesson rather than the original suggestion', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const original = { ...candidate, title: 'Fix for EIO', body: 'When encountering: EIO' };
  const props = { candidate: original, scope: 'project' as const, projectId: 'project-1', projects: [],
    onTitleChange: vi.fn(), onBodyChange: vi.fn(), onScopeChange: vi.fn(), onProjectChange: vi.fn() };
  try {
    await act(async () => root.render(<CandidateDraftForm {...props} title={original.title} body={original.body} />));
    expect(host.textContent).toContain('Needs rewrite');
    await act(async () => root.render(<CandidateDraftForm {...props} title="Check disk permissions before retrying" body="Check the target directory permissions before retrying a failed write." />));
    expect(host.textContent).not.toContain('Needs rewrite');
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
