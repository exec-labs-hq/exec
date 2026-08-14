import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { GROK_BUILD_HARNESS_ID } from './protocol.js';

export const GROK_BUILD_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: GROK_BUILD_HARNESS_ID,
  toolFallbackLabel: 'Grok Build tool',
};
