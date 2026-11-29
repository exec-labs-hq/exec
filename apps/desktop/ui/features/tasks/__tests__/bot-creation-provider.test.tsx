import { act, useEffect, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, test, vi } from 'vitest';
import { BotCreationProvider, useBotCreation } from '../components/BotCreationProvider.js';
import type { CreateBotDialog } from '../components/CreateBotDialog.js';
import type { BotCreationEnginePicker } from '../components/BotCreationEnginePicker.js';
import type { PersonalBotIdentityResult } from '../../../platform/tauri/harness/personal-identity.js';

const create = vi.hoisted(() => vi.fn());
type OpenBotCreation = (origin?: 'sidebar' | 'composer' | 'voice') => void;
const seen = vi.hoisted(() => ({
  dialog: null as ComponentProps<typeof CreateBotDialog> | null,
  open: null as OpenBotCreation | null,
  engine: null as unknown,
  items: [] as Array<{ harnessId: string; displayName: string; models: Array<{ id: string; displayName: string; isDefault?: boolean }> }>,
  last: null as { harnessId: string; modelId: string | null } | null,
}));
vi.mock('../../../platform/tauri/harness/personal-identity.js', () => ({ harnessPersonalBotCreate: create }));
vi.mock('../../agents/public.js', () => ({
  DEFAULT_AGENT_ID: 'antigravity_cli',
  useReadyHarnesses: () => ({ items: seen.items }),
  readLastChatAgent: () => seen.last,
}));
vi.mock('../components/CreateBotDialog.js', () => ({ CreateBotDialog: (props: ComponentProps<typeof CreateBotDialog>) => {
  seen.dialog = props; return <>{props.engineField}</>;
} }));
vi.mock('../components/BotCreationEnginePicker.js', () => ({ BotCreationEnginePicker: (props: ComponentProps<typeof BotCreationEnginePicker>) => {
  seen.engine = props.value;
  useEffect(() => props.onReadyChange?.(true, null), [props.onReadyChange]); return null;
} }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); vi.clearAllMocks(); seen.dialog = null; seen.open = null; seen.engine = null; seen.items = []; seen.last = null; });

test('a repeated create intent during Save cannot disable retry or replace the existing draft', async () => {
  let finish!: (result: PersonalBotIdentityResult) => void;
  create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  function Trigger() { seen.open = useBotCreation(); return null; }
  await act(async () => root.render(<BotCreationProvider accountId="account"
    agent={{ harnessId: 'codex', modelId: null }} onCreated={vi.fn()}><Trigger /></BotCreationProvider>));
  await act(async () => seen.open?.('sidebar'));
  await act(async () => seen.dialog!.onChange({ title: 'Research', description: 'Use primary sources.', appearance: 'teal' }));
  expect(seen.dialog!.canCreate).toBe(true);
  await act(async () => seen.dialog!.onCreate());
  expect(seen.dialog!.saving).toBe(true);
  await act(async () => seen.open?.('voice'));
  await act(async () => finish({ ok: false, code: 'failed' }));
  expect(seen.dialog!.saving).toBe(false);
  expect(seen.dialog!.draft.title).toBe('Research');
  expect(seen.dialog!.canCreate).toBe(true);
});

test('defaults bot creation engine to Last used chat agent when Home has no explicit agent', async () => {
  seen.items = [
    { harnessId: 'claude_code', displayName: 'Claude Code', models: [{ id: 'sonnet', displayName: 'Sonnet', isDefault: true }] },
    { harnessId: 'codex', displayName: 'Codex', models: [{ id: 'gpt-5', displayName: 'GPT-5', isDefault: true }] },
  ];
  seen.last = { harnessId: 'codex', modelId: 'gpt-5' };
  const root = createRoot(document.createElement('div'));
  cleanups.push(async () => { await act(async () => root.unmount()); });
  function Trigger() { seen.open = useBotCreation() as OpenBotCreation | null; return null; }
  await act(async () => root.render(<BotCreationProvider accountId="account"
    agent={null} onCreated={vi.fn()}><Trigger /></BotCreationProvider>));
  await act(async () => seen.open?.('sidebar'));
  expect(seen.engine).toEqual({ harnessId: 'codex', modelId: 'gpt-5' });
});
