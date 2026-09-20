import { describe, expect, test } from 'vitest';

import type { HarnessInventoryItem, HarnessModel } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import type { TerminalAgentCatalogItem } from '../../../../platform/tauri/terminal/catalog.js';
import {
  buildReviewAgentOptions,
  defaultReviewModel,
} from '../review-agent-options.js';

describe('review-agent-options', () => {
  const mockManagedItem = {
    harnessId: 'codex',
    displayName: 'Codex',
    version: '1.2.0',
    readiness: 'ready',
    enabled: true,
    tier: 'A',
    description: 'Autonomous coding agent',
    configuration: [],
    capabilities: { modelSelection: 'new_session' },
    models: [
      { id: 'gpt-5-codex', displayName: 'GPT-5 Codex', isDefault: true },
      { id: 'gpt-4o', displayName: 'GPT-4o', isDefault: false },
    ],
  } as unknown as HarnessInventoryItem;

  const mockTerminalItem = {
    id: 'terminal:curated:code',
    displayName: 'Claude Code',
    icon: 'claude_code',
    version: '0.9.0',
    readiness: 'ready',
    enabled: true,
    acceptsLaunchPrompt: true,
  } as unknown as TerminalAgentCatalogItem;

  test('buildReviewAgentOptions combines managed and terminal items with appropriate keys and badges', () => {
    const options = buildReviewAgentOptions([mockManagedItem], [mockTerminalItem]);

    expect(options).toHaveLength(2);
    expect(options[0]).toEqual({
      key: 'managed:codex',
      kind: 'managed',
      id: 'codex',
      displayName: 'Codex',
      icon: 'codex',
      subtitle: 'Version 1.2.0',
      harness: mockManagedItem,
    });
    expect(options[1]).toEqual({
      key: 'terminal:terminal:curated:code',
      kind: 'terminal',
      id: 'terminal:curated:code',
      displayName: 'Claude Code',
      icon: 'claude_code',
      subtitle: 'Version 0.9.0',
      terminal: mockTerminalItem,
    });
  });

  test('defaultReviewModel picks default model or falls back to first model', () => {
    const models: HarnessModel[] = [
      { id: 'm1', displayName: 'Model 1', isDefault: false },
      { id: 'm2', displayName: 'Model 2', isDefault: true },
    ];
    expect(defaultReviewModel(models)).toBe('m2');

    const noDefaultModels: HarnessModel[] = [
      { id: 'm1', displayName: 'Model 1', isDefault: false },
      { id: 'm2', displayName: 'Model 2', isDefault: false },
    ];
    expect(defaultReviewModel(noDefaultModels)).toBe('m1');

    expect(defaultReviewModel([])).toBeNull();
  });
});
