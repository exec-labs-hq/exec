import type { DocumentFormat, DocumentSource } from '../../../../../entities/workspace/model/documents.js';
import type { PersonalDocumentIdentity } from '../../../../../platform/tauri/documents.js';
import type { DocumentNoticeReason } from '../../model/messages.js';

export type DocumentOpenState =
  | { phase: 'opening' }
  | { phase: 'open'; source: DocumentSource }
  | { phase: 'notice'; reason: DocumentNoticeReason; format: DocumentFormat };

export interface DocumentViewProps {
  /** The workspace file to open. Empty when `personal` names the file by identity. */
  path: string;
  /** A personal chat's file by identity: native mints the capability. It has no path to open elsewhere. */
  personal?: PersonalDocumentIdentity;
  /** Shown in place of a file name that is not derived from `path`. */
  displayName?: string;
  /** The file is readable text that is simply too big for the editor. */
  oversizeText?: boolean;
}
