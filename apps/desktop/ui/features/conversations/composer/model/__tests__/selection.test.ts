import { expect, test } from 'vitest';

import type {
  HarnessCommand,
  HarnessInventoryItem,
  HarnessModel,
} from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { DEFAULT_AGENT_ID } from '../../../../agents/public.js';
import {
  commandMatch,
  defaultModel,
  resolveHarnessId,
  selectionKey,
} from '../selection.js';

const model = (id: string, isDefault = false): HarnessModel => ({ id, displayName: id, isDefault });
const harness = (harnessId: string, models: HarnessModel[] = []): HarnessInventoryItem =>
  ({ harnessId, models }) as HarnessInventoryItem;
const command = (slash: string, title: string): HarnessCommand =>
  ({ id: slash, slash, title, executable: true }) as HarnessCommand;

test('agent selection keeps a valid explicit or conversation choice before draft fallbacks', () => {
  const inventory = [harness('codex'), harness('pi')];
  const select = (overrides: Partial<Parameters<typeof resolveHarnessId>[0]> = {}): string | null =>
    resolveHarnessId({
      picked: null,
      conversationHarnessId: null,
      lastUsedHarnessId: null,
      boundToConversation: false,
      inventory,
      ...overrides,
    });

  expect(select({ picked: 'pi', conversationHarnessId: 'codex' })).toBe('pi');
  expect(select({ picked: 'missing', conversationHarnessId: 'codex' })).toBe('codex');
  expect(select({ picked: 'missing', conversationHarnessId: 'missing', boundToConversation: true })).toBeNull();
  expect(select({ lastUsedHarnessId: 'pi' })).toBe('pi');
  expect(select()).toBe('codex');
});

test('model selection uses the catalog default before its first available model', () => {
  expect(defaultModel(harness('codex', [model('first'), model('default', true)]))).toBe('default');
  expect(defaultModel(harness('codex', [model('first')]))).toBe('first');
  expect(defaultModel(null)).toBeNull();
});

test('new chats prefer Antigravity while explicit choices and saved conversations retain their agent', () => {
  const inventory = [harness('codex'), harness('opencode'), harness(DEFAULT_AGENT_ID), harness('pi')];
  const input = { picked: null, conversationHarnessId: null, lastUsedHarnessId: null, boundToConversation: false, inventory };
  expect(resolveHarnessId(input)).toBe(DEFAULT_AGENT_ID);
  expect(resolveHarnessId({ ...input, inventory: [harness('codex'), harness('opencode'), harness('pi')] })).toBe('codex');
  expect(resolveHarnessId({ ...input, picked: 'pi' })).toBe('pi');
  expect(resolveHarnessId({ ...input, lastUsedHarnessId: 'pi' })).toBe('pi');
  expect(resolveHarnessId({ ...input, conversationHarnessId: 'codex', boundToConversation: true })).toBe('codex');
  expect(resolveHarnessId({ ...input, inventory: [harness('pi')] })).toBe('pi');
});

test('slash matching is case-insensitive and closes after an argument begins', () => {
  const commands = [command('/status', 'Status'), command('/restart', 'Restart session')];

  expect(commandMatch(commands, '/')).toBe(commands);
  expect(commandMatch(commands, '/STAT').map((entry) => entry.slash)).toEqual(['/status']);
  expect(commandMatch(commands, '/session').map((entry) => entry.slash)).toEqual(['/restart']);
  expect(commandMatch(commands, '/status now')).toEqual([]);
  expect(commandMatch(commands, '/status ')).toEqual([]);
});

test('the selection key is stable for a pair and distinct across pairs', () => {
  expect(selectionKey('codex', 'gpt-5.6')).toBe('codex\tgpt-5.6');
  expect(selectionKey('codex', 'gpt-5.6')).not.toBe(selectionKey('pi', 'gpt-5.6'));
  expect(selectionKey(null, null)).toBe('\t');
});
