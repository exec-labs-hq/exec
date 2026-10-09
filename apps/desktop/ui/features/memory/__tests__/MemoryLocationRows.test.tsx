import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { MemoryLocationRows } from '../components/MemoryLocationRows.js';
import { noteLocation } from '../model/note-location.js';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('splits a project note into its checkout folder and Changes-tab path', () => {
  expect(noteLocation('/Users/a/exec/worktrees/vox/feat-1/.exec/memory/build-ea2db427.md')).toEqual({
    file: '.exec/memory/build-ea2db427.md',
    checkout: 'feat-1',
  });
});

it('shows a personal note by its full path with no checkout', () => {
  expect(noteLocation('/Users/a/exec/memory/personal/rule-91c0ffab.md')).toEqual({
    file: '/Users/a/exec/memory/personal/rule-91c0ffab.md',
    checkout: null,
  });
});

it('has no location without a path', () => {
  expect(noteLocation(null)).toBeNull();
  expect(noteLocation(undefined)).toBeNull();
});

it('renders Checkout and File rows for a project note and nothing without a path', async () => {
  await act(async () => root.render(<MemoryLocationRows path="/r/wt/main/.exec/memory/a-1.md" />));
  expect(host.textContent).toContain('Checkout');
  expect(host.textContent).toContain('main');
  expect(host.textContent).toContain('.exec/memory/a-1.md');
  await act(async () => root.render(<MemoryLocationRows path={null} />));
  expect(host.textContent).toBe('');
});
