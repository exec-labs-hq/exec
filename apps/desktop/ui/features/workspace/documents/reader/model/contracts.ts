import type { DocumentFormat, DocumentSource } from '../../../../../entities/workspace/model/documents.js';
import type { DocumentNoticeReason } from '../../model/messages.js';

export type DocumentOpenState =
  | { phase: 'opening' }
  | { phase: 'open'; source: DocumentSource }
  | { phase: 'notice'; reason: DocumentNoticeReason; format: DocumentFormat };

export interface DocumentViewProps {
  path: string;
  /** The file is readable text that is simply too big for the editor. */
  oversizeText?: boolean;
}
