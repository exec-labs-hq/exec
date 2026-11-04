import type { DocumentSource } from '../../entities/workspace/model/documents.js';
import { invokeFinite } from './client.js';
import { isBrowserPreview, mockCommand } from './runtime.js';

export interface GenerationDocumentIdentity {
  repository_id: string;
  thread_id: string | null;
  generation_id: string;
}

/**
 * A personal chat's file, named by identity only. Native re-derives and checks the file and mints a
 * capability for exactly it, so no registered root is widened. Pass an empty path.
 */
export interface PersonalDocumentIdentity {
  thread_id: string;
  resource_id: string;
  claim?: { worker_id: string; generation: number; report_revision: number } | null;
}

export const openDocument = (
  path: string,
  generation?: GenerationDocumentIdentity,
  personal?: PersonalDocumentIdentity,
): Promise<DocumentSource> =>
  isBrowserPreview
    ? Promise.resolve({
      capabilityId: 'mock',
      name: path.split('/').pop() ?? 'Document',
      size: 0,
      format: { kind: 'unknown', extension: path.split('.').pop() ?? '' },
      viewerKind: 'unsupported',
      sizeLimit: 0,
    })
    : invokeFinite<DocumentSource>('open_document', {
      path,
      ...(generation ? { generation } : {}),
      ...(personal ? { personal: { ...personal, claim: personal.claim ?? null } } : {}),
    });

/** Closes a capability idempotently, so document teardown never has to probe it. */
export const closeDocument = (capabilityId: string): Promise<void> =>
  isBrowserPreview
    ? mockCommand('close_document', { capabilityId })
    : invokeFinite('close_document', { capability_id: capabilityId });

/** The capability URL carries no filesystem path. */
export const documentUrl = (capabilityId: string): string => `exec-doc://${capabilityId}`;
