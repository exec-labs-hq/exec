import { invokeFinite } from './client.js';
import { isBrowserPreview } from './runtime.js';

/**
 * A personal chat's results, listed and opened by opaque id.
 *
 * Native re-derives every target under the chat's own folder, so nothing here is a path that
 * grants access. `relativePath` is display text, never an input. A missing, foreign, stale or
 * linked result is the error code `not_found`.
 */
export type PersonalResourceKind = 'file' | 'document' | 'artifact' | 'canvas' | 'browser';
export type PersonalResourceState = 'saved' | 'draft';
export type PersonalAccess = 'edit' | 'read_only';

/** The exact worker report a declared file was listed under. */
export interface PersonalResourceClaim {
  workerId: string;
  generation: number;
  reportRevision: number;
}

export interface PersonalResourceItem {
  resourceId: string;
  kind: PersonalResourceKind;
  surface?: 'editor';
  title: string;
  /** Opaque change token. */
  version: string;
  state: PersonalResourceState;
  /** Present only for a declared file, which needs it to open or save. */
  claim: PersonalResourceClaim | null;
}

export interface PersonalResourceList {
  threadId: string;
  access: PersonalAccess;
  /** The native scan hit a bound, so more files may exist than can be listed. */
  truncated: boolean;
  /** Pass back as `cursor` for the next page of at most 64 items, or null on the last page. */
  nextCursor: string | null;
  resources: PersonalResourceItem[];
}

export type PersonalAdmission =
  | { type: 'artifact'; artifactId: string; slug: string; draft: boolean; versionId: string | null }
  | { type: 'canvas'; projectId: string; slug: string; draft: boolean; surface?: 'editor' }
  | {
    type: 'file';
    name: string;
    /** Display only. */
    relativePath: string;
    size: number;
    modifiedAt: number;
    language: string;
    contentKind: 'text' | 'binary';
    mode: 'editable' | 'large-readonly' | 'metadata-only' | 'binary';
    /** Present only for editable text. */
    content: string | null;
    /** SHA-256 of `content`. Send it back as `expectedSha256` with `modifiedAt` when saving. */
    sha256: string | null;
    readOnly: boolean;
  };

export interface PersonalResourceOpened extends PersonalResourceItem {
  threadId: string;
  access: PersonalAccess;
  admission: PersonalAdmission;
}

export interface PersonalResourceSaved {
  resourceId: string;
  version: string;
  modifiedAt: number;
  size: number;
  /** The new save proof: pass it with `modifiedAt` on the next save. */
  sha256: string;
}

const wireClaim = (claim: PersonalResourceClaim | null | undefined) => claim
  ? { worker_id: claim.workerId, generation: claim.generation, report_revision: claim.reportRevision }
  : null;

const unavailable = () => Promise.reject(Object.assign(new Error('This result is no longer available.'),
  { code: 'not_found' }));

/** One page of the chat's results. Follow `nextCursor` until it is null. */
export const listPersonalResources = (
  threadId: string,
  page: { cursor?: string | null; limit?: number } = {},
): Promise<PersonalResourceList> =>
  isBrowserPreview
    ? Promise.resolve({ threadId, access: 'edit', truncated: false, nextCursor: null, resources: [] })
    : invokeFinite('personal_resource_list', {
      thread_id: threadId,
      ...(page.cursor ? { cursor: page.cursor } : {}),
      ...(page.limit ? { limit: page.limit } : {}),
    });

/** Creates an empty Markdown document in the owned Bot and returns an editable resource admission. */
export const createPersonalMarkdown = (threadId: string): Promise<PersonalResourceOpened> => isBrowserPreview
  ? unavailable()
  : invokeFinite('personal_resource_create_markdown', { thread_id: threadId });

export const openPersonalResource = (args: {
  threadId: string;
  resourceId: string;
  claim?: PersonalResourceClaim | null;
}): Promise<PersonalResourceOpened> => isBrowserPreview
  ? unavailable()
  : invokeFinite('personal_resource_open', {
    thread_id: args.threadId,
    resource_id: args.resourceId,
    ...(args.claim ? { claim: wireClaim(args.claim) } : {}),
  });

/**
 * Saves a file or document. Callers MUST pass the `modifiedAt` and `sha256` of the version the
 * person opened (or last saved). Native refuses with `conflict` when either differs, so an edit
 * by another program is never overwritten, and with `busy` (retryable) while another save of the
 * same file is running.
 */
export const savePersonalResource = (args: {
  threadId: string;
  resourceId: string;
  claim?: PersonalResourceClaim | null;
  content: string;
  expectedModifiedAt: number;
  expectedSha256: string;
}): Promise<PersonalResourceSaved> => isBrowserPreview
  ? unavailable()
  : invokeFinite('personal_resource_save', {
    thread_id: args.threadId,
    resource_id: args.resourceId,
    ...(args.claim ? { claim: wireClaim(args.claim) } : {}),
    content: args.content,
    expected_modified_at: args.expectedModifiedAt,
    expected_sha256: args.expectedSha256,
  });
