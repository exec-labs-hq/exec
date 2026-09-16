import type { TranscriptIntegrityReport } from '../../../entities/harness/model/transcript-integrity.js';
import { invokeFinite } from '../client.js';
import { isBrowserPreview } from '../runtime.js';

/** Run the read-only, payload-free local transcript integrity audit. */
export const getTranscriptIntegrity = (): Promise<TranscriptIntegrityReport> =>
  isBrowserPreview
    ? Promise.reject(new Error('Transcript integrity is unavailable in the browser preview.'))
    : invokeFinite<TranscriptIntegrityReport>('harness_transcript_integrity');
