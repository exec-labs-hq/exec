import type { AcpTranscriptDescriptor } from '../acp/transcriptMapper.js';
import { KIMI_CODE_HARNESS_ID } from './protocol.js';

export const KIMI_CODE_TRANSCRIPT: AcpTranscriptDescriptor = {
  harnessId: KIMI_CODE_HARNESS_ID,
  toolFallbackLabel: 'Kimi Code tool',
};
