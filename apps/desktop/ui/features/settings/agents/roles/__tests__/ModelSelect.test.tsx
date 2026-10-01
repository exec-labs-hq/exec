import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ModelSelect } from '../ModelSelect.js';

const mocks = vi.hoisted(() => ({
  orchestrationKnownModels: vi.fn(),
  orchestrationWorkerModels: vi.fn(),
}));

vi.mock('../../../../orchestration/public.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../orchestration/public.js')>();
  return {
    ...actual,
    orchestrationKnownModels: mocks.orchestrationKnownModels,
    orchestrationWorkerModels: mocks.orchestrationWorkerModels,
  };
});

describe('ModelSelect component', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    mocks.orchestrationKnownModels.mockReset();
    mocks.orchestrationWorkerModels.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('preserves configured effort when only knownModels (without effort rungs) has resolved', async () => {
    // knownModels resolves immediately without efforts, workerModels returns empty
    mocks.orchestrationKnownModels.mockResolvedValue([
      { modelId: 'claude-3-7-sonnet', displayName: 'Claude 3.7 Sonnet' },
    ]);
    mocks.orchestrationWorkerModels.mockResolvedValue({
      op: 'models.list',
      harness_id: 'claude_code',
      models: [],
    });

    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <ModelSelect
          harnessId="claude_code"
          value="claude-3-7-sonnet"
          effort="low"
          index={0}
          onChange={onChange}
        />,
      );
    });

    expect(mocks.orchestrationKnownModels).toHaveBeenCalledWith('claude_code');
    // In current buggy code, onChange was called with modelEffort: null!
    // It should NEVER wipe a user's configured effort to null just because the model catalog lacks effort rungs.
    expect(onChange).not.toHaveBeenCalledWith(
      expect.objectContaining({ modelEffort: null }),
    );
  });

  it('preserves configured effort when live catalog resolves with supported effort rungs', async () => {
    let resolveWorker: (val: unknown) => void = () => {};
    mocks.orchestrationKnownModels.mockResolvedValue([
      { modelId: 'claude-3-7-sonnet', displayName: 'Claude 3.7 Sonnet' },
    ]);
    mocks.orchestrationWorkerModels.mockImplementation(
      () => new Promise((resolve) => { resolveWorker = resolve; }),
    );

    const onSaveCandidate = vi.fn();

    function ParentWrapper() {
      const [candidate, setCandidate] = useState<{
        modelId: string | null;
        modelEffort: string | null;
      }>({
        modelId: 'claude-3-7-sonnet',
        modelEffort: 'low',
      });
      return (
        <div>
          <ModelSelect
            harnessId="claude_code"
            value={candidate.modelId}
            effort={candidate.modelEffort}
            index={0}
            onChange={(patch) => {
              setCandidate((prev) => ({ ...prev, ...patch }));
              onSaveCandidate(patch);
            }}
          />
        </div>
      );
    }

    await act(async () => {
      root.render(<ParentWrapper />);
    });

    // Now live catalog resolves with 'low', 'medium', 'high', with defaultEffort: 'high'
    await act(async () => {
      resolveWorker({
        op: 'models.list',
        harness_id: 'claude_code',
        models: [
          {
            id: 'claude-3-7-sonnet',
            displayName: 'Claude 3.7 Sonnet',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
          },
        ],
      });
    });

    // The user configured "low". onSaveCandidate must NOT have been called with null or overwritten with "high"!
    expect(onSaveCandidate).not.toHaveBeenCalledWith(
      expect.objectContaining({ modelEffort: null }),
    );
    expect(onSaveCandidate).not.toHaveBeenCalledWith(
      expect.objectContaining({ modelEffort: 'high' }),
    );
  });

  it('sanitizes unsupported effort to defaultModelEffort when live catalog arrives', async () => {
    mocks.orchestrationKnownModels.mockResolvedValue([]);
    mocks.orchestrationWorkerModels.mockResolvedValue({
      op: 'models.list',
      harness_id: 'claude_code',
      models: [
        {
          id: 'claude-3-7-sonnet',
          displayName: 'Claude 3.7 Sonnet',
          isDefault: true,
          defaultEffort: 'high',
          efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
        },
      ],
    });

    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <ModelSelect
          harnessId="claude_code"
          value="claude-3-7-sonnet"
          effort="unsupported_tier"
          index={0}
          onChange={onChange}
        />,
      );
    });

    // Since 'unsupported_tier' is not in ['low', 'medium', 'high'], it should sanitize to defaultEffort ('high')
    expect(onChange).toHaveBeenCalledWith({
      modelId: 'claude-3-7-sonnet',
      modelEffort: 'high',
    });
  });

  it('renders exact number of catalog models in the picker menu without duplicating the default model', async () => {
    const catalogModels = [
      { id: 'claude-3-7-sonnet', displayName: 'Claude 3.7 Sonnet', isDefault: true },
      { id: 'claude-3-5-sonnet', displayName: 'Claude 3.5 Sonnet', isDefault: false },
      { id: 'claude-3-5-haiku', displayName: 'Claude 3.5 Haiku', isDefault: false },
      { id: 'claude-3-opus', displayName: 'Claude 3 Opus', isDefault: false },
    ];
    mocks.orchestrationKnownModels.mockResolvedValue([]);
    mocks.orchestrationWorkerModels.mockResolvedValue({
      op: 'models.list',
      harness_id: 'claude_code',
      models: catalogModels,
    });

    const onChange = vi.fn();

    await act(async () => {
      root.render(
        <ModelSelect
          harnessId="claude_code"
          value={null}
          effort={null}
          index={0}
          onChange={onChange}
        />,
      );
    });

    // Open model picker
    const button = host.querySelector('button');
    expect(button).not.toBeNull();
    await act(async () => {
      button?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });

    // The options in the menu
    const options = host.querySelectorAll('[role="option"]');
    // Exactly matches the catalog length (4), not 4 + 1
    expect(options.length).toBe(4);

    // Only one option should be labeled Default
    const defaultLabels = Array.from(options).filter((el) => el.textContent?.includes('Default'));
    expect(defaultLabels.length).toBe(1);
  });
});

