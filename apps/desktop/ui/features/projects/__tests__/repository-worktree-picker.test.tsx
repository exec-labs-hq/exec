import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { RepositoryWorktreePicker } from '../components/RepositoryWorktreePicker.js';

vi.mock('../../../components/Modal.js', () => ({ Modal: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <div role="dialog">{children}{footer}</div> }));
vi.mock('@astryxdesign/core/Button', () => ({ Button: ({ label, isDisabled, onClick }: { label: string; isDisabled: boolean; onClick: () => void }) => <button disabled={isDisabled} onClick={onClick}>{label}</button> }));
let cleanup = () => {};
afterEach(() => cleanup());

test('worktree creation yields the picker to the existing progress and cancel surface', async () => {
  Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div'); const root = createRoot(host);
  cleanup = () => act(() => root.unmount());
  const choice = { repository: { id: 'repo', name: 'Exec' }, threads: [], busy: true, error: null,
    onCancel: vi.fn(), onCreate: vi.fn(), onSelect: vi.fn() };
  const props = { choice: choice as never, operationActive: true };
  await act(async () => root.render(<RepositoryWorktreePicker {...props} />));
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => root.render(<RepositoryWorktreePicker {...props} operationActive={false} />));
  expect(host.querySelector('[role="dialog"]')).not.toBeNull();
});
