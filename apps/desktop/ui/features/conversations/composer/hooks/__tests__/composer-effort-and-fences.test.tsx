import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { HarnessInventoryItem, HarnessModel, SessionReadyResult } from '../../../../../../../../packages/core/src/harness-host/protocol.js';
import { AppTheme } from '../../../../../components/AppTheme.js';
import { HarnessComposer } from '../../components/HarnessComposer.js';
import { HarnessModelPicker } from '../../components/HarnessModelPicker.js';
import type { HarnessComposerProps } from '../../model/contracts.js';
import { setModelEffort } from '../../runtime/useModelEffort.js';

Reflect.set(globalThis, 'IS_REACT_ACT_ENVIRONMENT', true);

const defaultModel: HarnessModel = {
  id: 'gpt-5-codex',
  displayName: 'GPT-5 Codex',
  isDefault: true,
  defaultEffort: 'medium',
  efforts: [{ id: 'low' }, { id: 'medium' }, { id: 'high' }],
};
const secondaryModel: HarnessModel = {
  id: 'o3',
  displayName: 'o3',
  isDefault: false,
  defaultEffort: 'medium',
  efforts: [{ id: 'medium' }, { id: 'high' }],
};

const catalog: HarnessInventoryItem[] = [{
  harnessId: 'codex',
  displayName: 'Codex',
  tier: 'A',
  detected: true,
  readiness: 'ready',
  adapterVersion: '1.0',
  configuration: [],
  capabilities: {
    authentication: 'none',
    modelSelection: 'new_session',
    commandDiscovery: 'none',
    executableCommands: false,
    approvals: 'none',
    persistentSessions: true,
    interrupt: true,
    questions: false,
    pluginsOrExtensions: false,
    terminalAssistantContract: 'optional',
    nativeReconciliation: 'none',
  },
  models: [defaultModel, secondaryModel],
}];

vi.mock('../../../../orchestration/public.js', () => ({
  useSwarmAvailability: () => ({ disabledReason: null, refreshAvailability: vi.fn() }),
}));
vi.mock('../../../../agents/public.js', () => ({
  readLastChatAgent: () => null,
  rememberLastChatAgent: vi.fn(),
  useReadyHarnesses: () => ({ status: 'ready', items: catalog }),
  HarnessIcon: () => null,
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function baseProps(overrides: Partial<HarnessComposerProps> = {}): HarnessComposerProps {
  const ready: SessionReadyResult = {
    op: 'session.ready',
    reused: false,
    binding: {
      sessionId: overrides.activeConversationId ?? 'chat-1',
      threadId: 'thread-1',
      harnessId: 'codex',
      nativeSessionId: 'n1',
      modelId: null,
      worktreePath: '/tmp/wt',
      adapterVersion: '1.0',
      bindingGeneration: 1,
      phase: 'ready',
    },
    capabilities: catalog[0]!.capabilities,
    models: [defaultModel, secondaryModel],
    commands: [],
  };
  return {
    activeHarnessId: 'codex',
    activeModelId: null,
    activeConversationId: 'chat-1',
    draftContextId: 'tab-1',
    isWorking: false,
    isUnavailable: false,
    onLoadModels: async () => [defaultModel, secondaryModel],
    onEnsureSession: async () => ready,
    onSubmitText: async () => undefined,
    onInvokeCommand: async () => undefined,
    onInterrupt: async () => undefined,
    onOpenAgentSettings: () => undefined,
    ...overrides,
  };
}

function setTextarea(value: string): void {
  const el = host.querySelector('textarea')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

test('default-model Bot and Editor composers preserve user-selected reasoning effort when selectedModel is null', async () => {
  setModelEffort('gpt-5-codex', 'high');
  const pickerProps = {
    inventory: catalog,
    harnessId: 'codex',
    modelId: null,
    models: [defaultModel, secondaryModel],
    modelsLoading: false,
    picker: null as 'harness' | 'model' | null,
    onPickerChange: vi.fn(),
    onHarnessChange: vi.fn(),
    onModelChange: vi.fn(),
    onOpenAgentSettings: vi.fn(),
    onRetryModels: vi.fn(),
    nativeDefault: true,
  };
  await act(async () => root.render(<AppTheme><HarnessModelPicker {...pickerProps} /></AppTheme>));
  const trigger = host.querySelector('[aria-haspopup="dialog"]');
  expect(trigger?.getAttribute('aria-label')).toContain('Default model');
  expect(trigger?.getAttribute('aria-label')?.toLowerCase()).toContain('high');

  const onSubmitText = vi.fn<NonNullable<HarnessComposerProps['onSubmitText']>>(async () => undefined);
  await act(async () => root.render(
    <AppTheme>
      <HarnessComposer
        {...baseProps({
          activeModelId: null,
          onEngineChange: async () => undefined,
          onSubmitText,
        })}
      />
    </AppTheme>,
  ));
  await act(async () => { setTextarea('Tighten the intro cut'); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

  expect(onSubmitText).toHaveBeenCalledOnce();
  expect(onSubmitText.mock.calls[0]?.[4]).toBe('high');
});

test('a late send completion from Tab A never clears or consumes context on Tab B', async () => {
  const { promise, resolve: finishSubmit } = Promise.withResolvers<void>();
  const onSubmitText = vi.fn(() => promise);
  const onContextConsumed = vi.fn();

  await act(async () => root.render(
    <AppTheme>
      <HarnessComposer
        {...baseProps({
          activeConversationId: 'chat-a',
          draftContextId: 'tab-a',
          fenceKey: 'editor-a',
          onSubmitText,
          onContextConsumed,
        })}
      />
    </AppTheme>,
  ));
  await act(async () => { setTextarea('Message for Tab A'); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(onSubmitText).toHaveBeenCalledOnce();

  await act(async () => root.render(
    <AppTheme>
      <HarnessComposer
        {...baseProps({
          activeConversationId: 'chat-b',
          draftContextId: 'tab-b',
          fenceKey: 'editor-b',
          onSubmitText,
          onContextConsumed,
        })}
      />
    </AppTheme>,
  ));
  await act(async () => { setTextarea('Draft typed on Tab B'); });
  await act(async () => { finishSubmit(); });

  expect(host.querySelector('textarea')?.value).toBe('Draft typed on Tab B');
  expect(onContextConsumed).not.toHaveBeenCalled();
});

test('send errors and Try again are fenced to the target tab and cleared on tab switch', async () => {
  const onSubmitText = vi.fn(async () => {
    throw new Error('Temporary network issue.');
  });
  await act(async () => root.render(
    <AppTheme>
      <HarnessComposer
        {...baseProps({
          activeConversationId: 'chat-a',
          draftContextId: 'tab-a',
          fenceKey: 'editor-a',
          onSubmitText,
        })}
      />
    </AppTheme>,
  ));
  await act(async () => { setTextarea('Retry only on A'); });
  await act(async () => { host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.textContent).toContain('Try sending it again.');

  await act(async () => root.render(
    <AppTheme>
      <HarnessComposer
        {...baseProps({
          activeConversationId: 'chat-a',
          draftContextId: 'tab-a',
          fenceKey: 'editor-b',
          onSubmitText,
        })}
      />
    </AppTheme>,
  ));
  expect(host.textContent).not.toContain('Temporary network issue.');
  expect(onSubmitText).toHaveBeenCalledTimes(1);
});
