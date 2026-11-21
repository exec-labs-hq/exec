import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { ChatWorkspaceTab } from '../../../../entities/workspace-tab/model/types.js';

const composer = vi.hoisted(() => ({ props: null as null | Record<string, (...args: never[]) => unknown> & Record<string, unknown> }));
const sessions = vi.hoisted(() => ({ resume: vi.fn() }));
vi.mock('../../../conversations/public.js', async () => {
  const target = await vi.importActual<typeof import('../../../conversations/model/session-target.js')>('../../../conversations/model/session-target.js');
  return {
    HarnessComposer: (props: never) => { composer.props = props; return <div data-testid="composer" />; },
    resolveSessionTarget: target.resolveSessionTarget,
    useSubmitHarnessText: () => ({ submitHarnessText: vi.fn() }),
  };
});
vi.mock('../../../../platform/tauri/harness/sessions.js', () => ({
  interruptHarnessSession: vi.fn(), invokeHarnessCommand: vi.fn(), resumeHarnessSession: sessions.resume,
}));
vi.mock('../../../../platform/tauri/harness/catalog.js', () => ({ getHarnessModels: vi.fn() }));
vi.mock('../../../../platform/tauri/voice.js', () => ({ openExecConsole: vi.fn().mockResolvedValue(undefined) }));

import { CHANGE_AGENT_IN_MAIN_WINDOW, StandaloneChatComposer } from '../StandaloneChatComposer.js';

const tab = { id: 'c1', kind: 'chat', title: 'Chat', sessionId: 's1', harnessId: 'claude', selectedModelId: 'opus', threadId: 't' } as ChatWorkspaceTab & { sessionId: string };
const request = (over: object) => ({ conversationId: 's1', harnessId: 'claude', modelId: 'opus', ...over });
let host: HTMLDivElement;
let root: Root;
const setTabs = vi.fn();

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  sessions.resume.mockResolvedValue({ binding: { sessionId: 's1' } });
  host = document.createElement('div');
  root = createRoot(host);
  await act(async () => root.render(<StandaloneChatComposer tab={tab} working={false} setTabs={setTabs} onSent={vi.fn()} />));
});
afterEach(async () => act(async () => root.unmount()));

const ensure = (over: object = {}) => composer.props!.onEnsureSession!(request(over) as never) as Promise<unknown>;

test('it is the workspace composer, aimed at this window\'s chat', () => {
  expect(host.querySelector('[data-testid=composer]')).not.toBeNull();
  expect(composer.props).toMatchObject({ layout: 'docked', activeConversationId: 's1', activeHarnessId: 'claude', activeModelId: 'opus' });
});

test('every send shares one resume of the conversation', async () => {
  await ensure();
  await ensure();
  expect(sessions.resume).toHaveBeenCalledOnce();
  expect(sessions.resume).toHaveBeenCalledWith('s1');
});

test('a failed resume is tried again by the next send', async () => {
  sessions.resume.mockRejectedValueOnce(new Error('offline'));
  await expect(ensure()).rejects.toThrow('offline');
  await expect(ensure()).resolves.toBeDefined();
  expect(sessions.resume).toHaveBeenCalledTimes(2);
});

test('choosing another agent is refused, because that would be a different chat', async () => {
  await expect(ensure({ harnessId: 'codex' })).rejects.toThrow(CHANGE_AGENT_IN_MAIN_WINDOW);
  expect(sessions.resume).not.toHaveBeenCalled();
});

test('a model change updates this window\'s tab', () => {
  composer.props!.onModelChange!('sonnet' as never);
  const update = setTabs.mock.calls[0]![0] as (s: { tabs: unknown[]; activeId: string }) => { tabs: Array<{ selectedModelId: string }> };
  expect(update({ tabs: [tab], activeId: 'c1' }).tabs[0]!.selectedModelId).toBe('sonnet');
});
