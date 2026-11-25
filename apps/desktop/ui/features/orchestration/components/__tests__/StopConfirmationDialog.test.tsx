import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StopPreview } from '../../model/contracts.js';
import { StopConfirmationDialog } from '../StopConfirmationDialog.js';

vi.mock('../../../../components/Modal.js', () => ({
  Modal: ({ children, footer, onSubmit, open, title }: {
    children: React.ReactNode;
    footer: React.ReactNode;
    onSubmit?: () => void;
    open: boolean;
    title: string;
  }) => open ? (
    <form onSubmit={(event) => { event.preventDefault(); onSubmit?.(); }}>
      <h2>{title}</h2>
      {children}
      {footer}
    </form>
  ) : null,
}));

vi.mock('@astryxdesign/core/Button', () => ({
  Button: ({ label, isDisabled, isLoading, onClick, type, ...props }: {
    label: string;
    isDisabled?: boolean;
    isLoading?: boolean;
    onClick?: () => void;
    type?: 'button' | 'submit';
  }) => <button {...props} type={type ?? 'button'} disabled={isDisabled} onClick={onClick}>{isLoading ? `${label} loading` : label}</button>,
}));

vi.mock('@astryxdesign/core/Layout', () => ({
  HStack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  VStack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

const workerPreview: StopPreview = {
  runId: 'run-1',
  workerId: 'worker-1',
  targetKind: 'leaf_worker',
  scope: 'worker',
  activeTargetCount: 1,
  activeDescendantCount: 0,
  mayHavePartialChanges: true,
  treeVersion: 'tree-v1',
};

describe('StopConfirmationDialog', () => {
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
    vi.clearAllMocks();
  });

  it('shows the worker scope, places safe focus on Keep working, and does not confirm until submitted', async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    await act(async () => {
      root.render(
        <StopConfirmationDialog
          preview={workerPreview}
          targetTitle="Research worker"
          checking={false}
          pending={false}
          error={null}
          canConfirm
          needsPreviewRefresh={false}
          onCancel={onCancel}
          onConfirm={onConfirm}
        />,
      );
    });

    expect(host.textContent).toContain('Stop worker?');
    expect(host.textContent).toContain('Research worker will stop.');
    expect(host.textContent).toContain('Stop worker');
    expect(host.querySelector('[data-autofocus="true"]')?.textContent).toBe('Keep working');
    expect(onConfirm).not.toHaveBeenCalled();

    await act(async () => {
      (host.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('disables both controls while a durable stop is pending', async () => {
    await act(async () => {
      root.render(
        <StopConfirmationDialog
          preview={workerPreview}
          targetTitle="Research worker"
          checking={false}
          pending
          error={null}
          canConfirm
          needsPreviewRefresh={false}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
    });

    const buttons = Array.from(host.querySelectorAll('button')) as HTMLButtonElement[];
    expect(buttons.map((button) => button.disabled)).toEqual([true, true]);
    expect(host.textContent).toContain('Stopping...');
  });

  it('renders an explicit copy variant and keeps the default project copy when none is given', async () => {
    const copy = { title: 'Stop this work?', paragraphs: ['Custom line.'], actionLabel: 'Stop work', pendingActionLabel: 'Stopping...' };
    const render = (variant?: typeof copy) => act(async () => root.render(
      <StopConfirmationDialog preview={workerPreview} targetTitle="Research worker" checking={false} pending={false} error={null}
        canConfirm needsPreviewRefresh={false} onCancel={vi.fn()} onConfirm={vi.fn()} {...(variant ? { copy: variant } : {})} />));
    await render(copy);
    expect(host.textContent).toContain('Stop this work?');
    expect(host.textContent).toContain('Custom line.');
    expect(host.textContent).not.toContain('Stop worker?');
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe('Stop work');
    await render();
    expect(host.textContent).toContain('Stop worker?');
    expect(host.textContent).toContain('Its parent orchestrator will be notified.');
  });

  it('projects stop failure into a toast with zero inline alert markup', async () => {
    await act(async () => {
      root.render(
        <StopConfirmationDialog
          preview={workerPreview}
          targetTitle="Research worker"
          checking={false}
          pending={false}
          error="Could not stop this worker. Try again."
          canConfirm
          needsPreviewRefresh={false}
          onCancel={vi.fn()}
          onConfirm={vi.fn()}
        />,
      );
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.body.querySelector('[data-exec-standalone-toast]')?.textContent).toContain('Could not stop this worker. Try again.');
    expect(host.querySelector('button[type="submit"]')?.textContent).toBe('Try again');
  });
});
