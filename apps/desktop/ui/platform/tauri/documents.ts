import type { DocumentSource } from '../../entities/workspace/model/documents.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

export interface GenerationDocumentIdentity {
  repository_id: string;
  thread_id: string | null;
  generation_id: string;
}

export const openDocument = (path: string, generation?: GenerationDocumentIdentity): Promise<DocumentSource> =>
  isBrowserPreview
    ? Promise.resolve({
      capabilityId: 'mock',
      name: path.split('/').pop() ?? 'Document',
      size: 0,
      format: { kind: 'unknown', extension: path.split('.').pop() ?? '' },
      viewerKind: 'unsupported',
      sizeLimit: 0,
    })
    : invokeFinite<DocumentSource>('open_document', { path, ...(generation ? { generation } : {}) });

/** Closes a capability idempotently, so document teardown never has to probe it. */
export const closeDocument = (capabilityId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('close_document', { capabilityId })
    : invokeFinite('close_document', { capability_id: capabilityId });

/** The capability URL carries no filesystem path. */
export const documentUrl = (capabilityId: string): string => `exec-doc://${capabilityId}`;
