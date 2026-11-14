import type * as acp from '@agentclientprotocol/sdk';
import type { AdapterEvent, CreateSessionRequest } from '../../src/harness-host/adapter.js';
import type { AcpDialect } from '../../src/harness-host/packs/acp/acpDialect.js';
import { AcpPackAdapter } from '../../src/harness-host/packs/acp/acpPackAdapter.js';
import type { AcpClientLike, AcpConnectionCallbacks } from '../../src/harness-host/packs/acp/acpSessionSetup.js';
import { KIMI_CODE_CAPABILITIES } from '../../src/harness-host/packs/kimi_code/capabilities.js';

export const reviewRequest: CreateSessionRequest = {
  bindingGeneration: 1, sessionId: 'review-session', threadId: 'review-thread', worktreePath: '/tmp',
};

export function reviewAdapter(options: {
  dialect?: AcpDialect;
  response?: acp.NewSessionResponse;
  client?: Partial<AcpClientLike>;
  onCallbacks?: (callbacks: AcpConnectionCallbacks) => void;
  onClose?: () => void;
  onEvent?: (event: AdapterEvent) => void;
} = {}) {
  return new AcpPackAdapter({
    harnessId: 'review', displayName: 'Review Agent', adapterVersion: 'test',
    defaultExecutable: 'unused', acpArgs: [], capabilities: KIMI_CODE_CAPABILITIES,
    transcript: { harnessId: 'review', toolFallbackLabel: 'Tool' },
    dialect: options.dialect,
    detect: async () => ({ installed: true }), configurationTargets: () => [],
  }, {
    emit: (_id, event) => options.onEvent?.(event),
    emitV2: {
      emitDurable: async (_id, event) => { options.onEvent?.(event); },
      emitCoalesced: (_id, event) => { options.onEvent?.(event); },
      tryEmitTransient: (_id, event) => { options.onEvent?.(event); return true; },
    },
    connectionFactory: async (_request, callbacks) => {
      options.onCallbacks?.(callbacks);
      return {
        client: {
          newSession: async () => options.response ?? { sessionId: 'native' },
          resumeSession: async () => ({}),
          prompt: async () => ({ stopReason: 'end_turn' }),
          cancel: async () => undefined, close: () => undefined,
          ...options.client,
        },
        close: async () => { options.onClose?.(); },
      };
    },
  });
}
