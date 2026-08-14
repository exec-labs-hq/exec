import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { COPILOT_HARNESS_ID } from './protocol.js';

export const COPILOT_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: COPILOT_HARNESS_ID,
  toolFallbackLabel: 'GitHub Copilot tool',
};
