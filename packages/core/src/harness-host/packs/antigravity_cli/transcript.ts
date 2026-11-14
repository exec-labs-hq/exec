import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { ANTIGRAVITY_CLI_HARNESS_ID } from './protocol.js';

export const ANTIGRAVITY_CLI_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: ANTIGRAVITY_CLI_HARNESS_ID,
  toolFallbackLabel: 'Antigravity tool',
};
