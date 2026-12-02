import { afterEach, beforeEach, expect, test } from 'vitest';

import {
  readLastChatAgent,
  rememberLastChatAgent,
  setLastChatAgentAccountScope,
} from '../../../../agents/last-chat-agent.js';
import {
  rememberedHarnessModels,
  rememberHarnessModels,
  setHarnessModelCacheAccountScope,
} from '../harness-model-cache.js';

beforeEach(() => {
  window.localStorage.clear();
  setLastChatAgentAccountScope(undefined);
  setHarnessModelCacheAccountScope(undefined);
});

afterEach(() => {
  setLastChatAgentAccountScope(undefined);
  setHarnessModelCacheAccountScope(undefined);
  window.localStorage.clear();
});

test('remains backward-compatible when userId is omitted and no account scope is active', () => {
  rememberLastChatAgent('codex', 'gpt-5');
  expect(readLastChatAgent()).toEqual({ harnessId: 'codex', modelId: 'gpt-5' });

  rememberHarnessModels('codex', [{ id: 'gpt-5', displayName: 'GPT-5' }] as never);
  expect(rememberedHarnessModels('codex')).toEqual([{ id: 'gpt-5', displayName: 'GPT-5' }]);
});

test('partitions last-chat-agent and harness-model-cache per user and clears on sign-out', () => {
  setLastChatAgentAccountScope('user_a');
  setHarnessModelCacheAccountScope('user_a');
  rememberLastChatAgent('claude_code', 'sonnet-4');
  rememberHarnessModels('claude_code', [{ id: 'sonnet-4', displayName: 'Sonnet 4' }] as never);

  expect(readLastChatAgent()).toEqual({ harnessId: 'claude_code', modelId: 'sonnet-4' });
  expect(rememberedHarnessModels('claude_code')).toEqual([{ id: 'sonnet-4', displayName: 'Sonnet 4' }]);

  setLastChatAgentAccountScope('user_b');
  setHarnessModelCacheAccountScope('user_b');
  expect(readLastChatAgent()).toBeNull();
  expect(rememberedHarnessModels('claude_code')).toEqual([]);

  rememberLastChatAgent('codex', 'gpt-5.2-codex');
  rememberHarnessModels('codex', [{ id: 'gpt-5.2-codex', displayName: 'GPT-5.2 Codex' }] as never);

  expect(readLastChatAgent('user_a')).toEqual({ harnessId: 'claude_code', modelId: 'sonnet-4' });
  expect(readLastChatAgent('user_b')).toEqual({ harnessId: 'codex', modelId: 'gpt-5.2-codex' });
  expect(rememberedHarnessModels('claude_code', 'user_a')).toEqual([{ id: 'sonnet-4', displayName: 'Sonnet 4' }]);
  expect(rememberedHarnessModels('claude_code', 'user_b')).toEqual([]);

  setLastChatAgentAccountScope(null);
  setHarnessModelCacheAccountScope(null);
  expect(readLastChatAgent()).toBeNull();
  expect(rememberedHarnessModels('codex')).toEqual([]);
});
