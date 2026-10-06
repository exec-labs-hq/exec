import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import type { HarnessInventoryItem } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import type { ReviewDestination, ReviewRequest } from '../../model/review-request.js';
import { ReviewRequestModal } from '../ReviewRequestModal.js';

const mockManagedItem = {
  harnessId: 'codex',
  displayName: 'Codex Agent',
  version: '2.0.0',
  readiness: 'ready',
  enabled: true,
  tier: 'A',
  description: 'Codex coding harness',
  configuration: [],
  capabilities: { modelSelection: 'new_session' },
  models: [
    { id: 'gpt-5-review', displayName: 'GPT-5 Review', isDefault: true },
    { id: 'o3-mini', displayName: 'o3-mini', isDefault: false },
  ],
} as unknown as HarnessInventoryItem;

const mockTerminalItem = {
  id: 'terminal:curated:claude_code',
  displayName: 'Claude Terminal',
  icon: 'claude_code',
  version: '1.0.0',
  readiness: 'ready',
  enabled: true,
  acceptsLaunchPrompt: true,
} as unknown as TerminalAgentCatalogItem;

vi.mock('../../../components/Modal.js', () => ({
  Modal: ({ open, title, subtitle, children, footer, onSubmit }: any) => {
    if (!open) return null;
    return (
      <div data-testid="review-modal">
        <h2>{title}</h2>
        <p>{subtitle}</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          {children}
          {footer}
        </form>
      </div>
    );
  },
}));

const readyHarnessesState = {
  items: [mockManagedItem],
  status: 'ready' as const,
};

const terminalCatalogState = {
  items: [mockTerminalItem],
  status: 'loaded' as const,
  revision: 1,
};

vi.mock('../../../agents/public.js', async () => ({
  AgentModelConfigRow: (await import('../../../agents/components/AgentModelConfigRow.js')).AgentModelConfigRow,
  HarnessIcon: ({ harnessId }: { harnessId: string }) => <span data-testid={`icon-${harnessId}`} />,
  useReadyHarnesses: () => readyHarnessesState,
}));

vi.mock('../../../terminal/public.js', () => ({
  useTerminalAgentCatalog: () => terminalCatalogState,
  launchableTerminalAgents: (items: readonly TerminalAgentCatalogItem[]) => items,
}));

vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({
  getHarnessModels: vi.fn().mockResolvedValue({
    models: [
      {
        id: 'gpt-5-review',
        displayName: 'GPT-5 Review',
        isDefault: true,
        efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
        defaultEffort: 'high',
      },
      { id: 'o3-mini', displayName: 'o3-mini', isDefault: false },
    ],
  }),
}));

describe('ReviewRequestModal', () => {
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

  const defaultRequest: ReviewRequest = { scope: 'worktree' };

  test('renders unified coding agents and no Send to toggle', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    await act(async () => {
      root.render(
        <ReviewRequestModal
          open={true}
          request={defaultRequest}
          threadId="thread-1"
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });

    expect(host.textContent).toContain('Review changes');
    expect(host.textContent).toContain('Codex Agent');
    expect(host.textContent).toContain('Claude Terminal');
    expect(host.textContent).toContain('Chat');
    expect(host.textContent).toContain('Terminal');

    // Crucial requirement: No "Send to: [Managed chat] [Terminal]" segmented toggle exists!
    expect(host.textContent).not.toContain('Send to');
    expect(host.textContent).not.toContain('Managed chat');
  });

  test('submits managed agent destination with selected model', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    await act(async () => {
      root.render(
        <ReviewRequestModal
          open={true}
          request={defaultRequest}
          threadId="thread-1"
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });

    // Managed agent is preselected, default model is 'gpt-5-review'
    const startButton = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(startButton).not.toBeNull();
    expect(startButton.disabled).toBe(false);

    await act(async () => {
      startButton.click();
    });

    expect(onSubmit).toHaveBeenCalledWith<[ReviewDestination]>({
      kind: 'managed',
      harnessId: 'codex',
      modelId: 'gpt-5-review',
      effort: 'high',
      reviewer: 'Codex Agent / GPT-5 Review / High',
    });
  });

  test('one effort is chosen for the one model, and a model without efforts hides the row', async () => {
    const onSubmit = vi.fn();
    await act(async () => {
      root.render(
        <ReviewRequestModal open request={defaultRequest} threadId="thread-1" onClose={vi.fn()} onSubmit={onSubmit} />,
      );
    });
    const choose = async (label: string, value: string): Promise<void> => {
      const select = host.querySelector(`select[aria-label="${label}"]`) as HTMLSelectElement;
      await act(async () => {
        select.value = value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    await choose('Effort', 'low');
    await act(async () => {
      (host.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({
      effort: 'low',
      reviewer: 'Codex Agent / GPT-5 Review / Low',
    }));

    await choose('Model', 'o3-mini');
    expect(host.querySelector('select[aria-label="Effort"]')).toBeNull();
    await act(async () => {
      (host.querySelector('button[type="submit"]') as HTMLButtonElement).click();
    });
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({
      modelId: 'o3-mini',
      effort: null,
      reviewer: 'Codex Agent / o3-mini',
    }));
  });

  test('selecting a terminal agent displays CLI default and submits terminal destination in the background', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    await act(async () => {
      root.render(
        <ReviewRequestModal
          open={true}
          request={defaultRequest}
          threadId="thread-1"
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });

    // Find and click the Claude Terminal agent option
    const buttons = Array.from(host.querySelectorAll('button[role="radio"]')) as HTMLButtonElement[];
    const terminalButton = buttons.find((btn) => btn.textContent?.includes('Claude Terminal'));
    expect(terminalButton).toBeDefined();

    await act(async () => {
      terminalButton?.click();
    });

    // Model configuration should now show "CLI default"
    expect(host.textContent).toContain('CLI default');
    expect(host.textContent).toContain('Configured natively inside your terminal environment.');

    const startButton = host.querySelector('button[type="submit"]') as HTMLButtonElement;
    await act(async () => {
      startButton.click();
    });

    expect(onSubmit).toHaveBeenCalledWith<[ReviewDestination]>({
      kind: 'terminal',
      agentId: 'terminal:curated:claude_code',
      agentName: 'Claude Terminal',
      icon: 'claude_code',
      acceptsLaunchPrompt: true,
      modelId: 'native-default',
      reviewer: 'Claude Terminal',
    });
  });

  test('cancel button invokes onClose', async () => {
    const onClose = vi.fn();
    const onSubmit = vi.fn();

    await act(async () => {
      root.render(
        <ReviewRequestModal
          open={true}
          request={defaultRequest}
          threadId="thread-1"
          onClose={onClose}
          onSubmit={onSubmit}
        />,
      );
    });

    const buttons = Array.from(host.querySelectorAll('button'));
    const cancelButton = buttons.find((btn) => btn.textContent === 'Cancel');
    expect(cancelButton).toBeDefined();

    await act(async () => {
      cancelButton?.click();
    });

    expect(onClose).toHaveBeenCalledOnce();
  });
});
