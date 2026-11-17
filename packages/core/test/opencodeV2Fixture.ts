import type * as acp from '@agentclientprotocol/sdk';
import type { AdapterEvent, CreateSessionRequest } from '../src/harness-host/adapter.js';
import type { AcpConnectionCallbacks } from '../src/harness-host/packs/acp/acpConnectionTypes.js';
import { OpenCodeAdapter } from '../src/harness-host/packs/opencode/index.js';

export const request: CreateSessionRequest = {
  bindingGeneration: 1, sessionId: 'exec-v2', threadId: 'thread-v2', worktreePath: '/tmp/exec-v2',
};
export const configOptions: acp.SessionConfigOption[] = [
  { id: 'model', category: 'model', name: 'Model', type: 'select', currentValue: 'opencode/free-model',
    options: [{ value: 'opencode/free-model', name: 'Free model' }, { value: 'openai/gpt-test', name: 'GPT test' }] },
  { id: 'effort', category: 'thought_level', name: 'Effort', type: 'select', currentValue: 'default',
    options: [{ value: 'default', name: 'Default' }, { value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] },
  { id: 'mode', category: 'mode', name: 'Session Mode', type: 'select', currentValue: 'build',
    options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }] },
];

export function fixture(version = '2.3.0', transcriptV2 = false, options: {
  httpCapable?: boolean | null;
  deleteFailure?: boolean;
} = {}) {
  const events: AdapterEvent[] = [];
  const calls: string[] = [];
  const prompts: acp.PromptRequest[] = [];
  const preferences: acp.SetSessionConfigOptionRequest[] = [];
  const opened: acp.NewSessionRequest[] = [];
  let callbacks!: AcpConnectionCallbacks;
  const onEvent = (_id: string | null, event: AdapterEvent) => { events.push(event); };
  const adapter = new OpenCodeAdapter({
    emit: onEvent,
    ...(transcriptV2 ? { emitV2: {
      emitDurable: async (id: string, event: AdapterEvent) => onEvent(id, event),
      emitCoalesced: onEvent,
      tryEmitTransient: (id: string | null, event: AdapterEvent) => { onEvent(id, event); return true; },
    } } : {}),
    detectFn: async () => ({ installed: true, version, configPath: '/tmp/opencode.json', configPresent: true }),
    connectionFactory: async () => { calls.push('REST'); throw new Error('V2 must not use REST'); },
    acpConnectionFactory: async (_request, received) => {
      calls.push('ACP'); callbacks = received;
      return {
        client: {
          initializeResult: { protocolVersion: 1, agentCapabilities: {
            loadSession: true,
            ...(options.httpCapable === null ? {} : { mcpCapabilities: { http: options.httpCapable ?? true, sse: false } }),
            sessionCapabilities: { resume: {}, delete: {} },
          } },
          newSession: async input => { opened.push(input); return { sessionId: 'native-v2', configOptions }; },
          resumeSession: async input => { calls.push(`resume:${input.sessionId}`); return { configOptions }; },
          setConfigOption: async input => {
            preferences.push(input);
            return { configOptions: configOptions.map(option => option.id === input.configId && option.type === 'select' && typeof input.value === 'string'
              ? { ...option, currentValue: input.value } : option) };
          },
          prompt: async input => {
            prompts.push(input);
            await callbacks.onSessionUpdate({ sessionId: input.sessionId,
              update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Connected.' } } });
            return { stopReason: 'end_turn' };
          },
          cancel: async id => { calls.push(`cancel:${id}`); }, close: () => {},
          deleteSession: async (id: string) => {
            calls.push(`delete:${id}`);
            if (options.deleteFailure) throw new Error('private vendor diagnostics');
          },
        },
        close: async () => { calls.push('close'); },
      };
    },
  });
  return { adapter, events, calls, prompts, preferences, opened,
    callbacks: () => callbacks,
    settled: () => new Promise<void>(resolve => setImmediate(resolve)),
  };
}
