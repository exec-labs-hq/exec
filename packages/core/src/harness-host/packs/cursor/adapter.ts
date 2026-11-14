/** Cursor ACP pack adapter. */

import { selectNonInteractiveAuthMethod, type AcpDialect } from '../acp/acpDialect.js';
import { AcpPackAdapter, type AcpPackAdapterOptions } from '../acp/acpPackAdapter.js';
import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { CURSOR_CAPABILITIES } from './capabilities.js';
import { resolveCursorChildEnv } from './cursorAuth.js';
import { CURSOR_ACP_COMMAND, CURSOR_ADAPTER_VERSION, CURSOR_HARNESS_ID } from './protocol.js';
import { cursorConfigurationTargets, detectCursor, type CursorDetection } from './settings.js';

export const CURSOR_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: CURSOR_HARNESS_ID,
  toolFallbackLabel: 'Cursor tool',
};

const CURSOR_STREAM_TEARDOWN_NOISE_RE = /^\s*Error:\s*RetriableError:\s*WritableIterable is closed\s*$/;

export const CURSOR_ACP_DIALECT: AcpDialect = {
  resolveChildEnvironment: (sourceEnv) => ({ extraEnv: resolveCursorChildEnv(sourceEnv) }),
  selectAuthMethod: (authMethods, env) => {
    if (!env.CURSOR_API_KEY && !env.CURSOR_AUTH_TOKEN) return undefined;
    return selectNonInteractiveAuthMethod(authMethods, ['cursor_login'], false);
  },
  filterTextChunk: (text, hasPriorAssistantText) =>
    hasPriorAssistantText && CURSOR_STREAM_TEARDOWN_NOISE_RE.test(text) ? null : text,
};

export type CursorAdapterOptions = AcpPackAdapterOptions<CursorDetection>;

export class CursorAdapter extends AcpPackAdapter<CursorDetection> {
  constructor(options: CursorAdapterOptions) {
    super(
      {
        harnessId: CURSOR_HARNESS_ID,
        displayName: 'Cursor',
        adapterVersion: CURSOR_ADAPTER_VERSION,
        defaultExecutable: 'cursor-agent',
        acpArgs: CURSOR_ACP_COMMAND,
        capabilities: CURSOR_CAPABILITIES,
        transcript: CURSOR_TRANSCRIPT,
        dialect: CURSOR_ACP_DIALECT,
        detect: detectCursor,
        configurationTargets: cursorConfigurationTargets,
      },
      options,
    );
  }
}
