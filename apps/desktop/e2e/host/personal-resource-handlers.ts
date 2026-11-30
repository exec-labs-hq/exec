import { createHash } from 'node:crypto';
import type { PlaywrightTauriHost } from './tauri-host.js';

/** One personal chat's fake results: ids are the only keys, exactly like the native operations. */
export interface FakePersonalFile {
  resourceId: string;
  kind: 'file' | 'document';
  title: string;
  content: string;
  modifiedAt: number;
  /** Present for a worker-declared file, which then needs this exact claim to open or save. */
  claim?: { workerId: string; generation: number; reportRevision: number };
}
export interface FakePersonalChat {
  access: 'edit' | 'read_only';
  files: FakePersonalFile[];
  manifests?: Array<{ resourceId: string; kind: 'artifact' | 'canvas'; title: string; slug: string; draft?: boolean; surface?: 'editor' }>;
}

const chats = new WeakMap<object, Map<string, FakePersonalChat>>();
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const PAGE = 64;

export function registerEmptyPersonalChat(host: PlaywrightTauriHost, threadId: string): void {
  const store = chats.get(host);
  if (!store) throw new Error('Personal resource handlers must be registered first.');
  if (!store.has(threadId)) store.set(threadId, { access: 'edit', files: [] });
}

function fail(code: string, message: string): never {
  throw { code, message, retryable: code === 'busy' };
}

function strict(args: Record<string, unknown>, allowed: string[]): void {
  const extra = Object.keys(args).find(key => !allowed.includes(key));
  if (extra) fail('invalid_request', `The request payload could not be read: unknown field ${extra}`);
}

function claimOf(args: Record<string, unknown>) {
  const claim = args.claim as Record<string, unknown> | null | undefined;
  if (!claim) return undefined;
  strict(claim, ['worker_id', 'generation', 'report_revision']);
  return { workerId: String(claim.worker_id), generation: Number(claim.generation), reportRevision: Number(claim.report_revision) };
}

function sameClaim(a?: FakePersonalFile['claim'], b?: FakePersonalFile['claim']) {
  return !!a && !!b && a.workerId === b.workerId && a.generation === b.generation
    && a.reportRevision === b.reportRevision;
}

export function registerPersonalResourceHandlers(host: PlaywrightTauriHost): void {
  // Agent instructions are files the browser host does not model: nothing is saved yet, and a save echoes back.
  host.registerHandler('read_agent_instructions', () => ({ content: '', exists: false, sha256: null }));
  host.registerHandler('save_agent_instructions', args => ({
    content: String(args.content ?? '').trim(),
    exists: String(args.content ?? '').trim() !== '',
    sha256: null,
  }));
  const store = new Map<string, FakePersonalChat>();
  chats.set(host, store);
  (host as unknown as { seedPersonalChat: (id: string, chat: FakePersonalChat) => void })
    .seedPersonalChat = (id, chat) => { store.set(id, chat); };

  const chat = (id: unknown) => store.get(String(id)) ?? fail('not_found', 'This result is no longer available.');
  const item = (file: FakePersonalFile) => ({
    resourceId: file.resourceId, kind: file.kind, title: file.title, version: `${file.modifiedAt}-${file.content.length}`,
    state: 'saved', claim: file.claim ?? null,
  });
  const admitFile = (threadId: unknown, owner: FakePersonalChat, found: FakePersonalFile) => ({
    threadId, access: owner.access, ...item(found), admission: {
      type: 'file', name: found.title, relativePath: found.title, size: found.content.length,
      modifiedAt: found.modifiedAt, language: /\.md$/i.test(found.title) ? 'markdown' : 'plaintext', contentKind: 'text', mode: 'editable',
      content: found.content, sha256: sha(found.content), readOnly: owner.access !== 'edit',
    },
  });
  /** A claim-carrying file needs the claim; an ordinary Task file opens by id alone. */
  const file = (owner: FakePersonalChat, args: Record<string, unknown>) => {
    const found = owner.files.find(entry => entry.resourceId === args.resource_id);
    const claim = claimOf(args);
    if (!found || (claim && !sameClaim(claim, found.claim))) fail('not_found', 'This result is no longer available.');
    if (!claim && found.claim) fail('not_found', 'This result is no longer available.');
    return found;
  };

  const manifests = (owner: FakePersonalChat, threadId: unknown) => [
    ...(owner.manifests ?? []),
    ...[...host.studio.projectsById.values()].filter(entry => entry.threadId === threadId)
      .map(entry => ({ resourceId: entry.projectId, kind: 'canvas' as const, title: entry.title, slug: entry.slug, draft: entry.draft, surface: entry.editor ? 'editor' as const : undefined })),
  ];

  host.registerHandler('personal_resource_list', args => {
    strict(args, ['thread_id', 'cursor', 'limit']);
    const owner = chat(args.thread_id);
    const all = [
      ...manifests(owner, args.thread_id).map(entry => ({ resourceId: entry.resourceId, kind: entry.kind, title: entry.title,
        ...(entry.surface && { surface: entry.surface }),
        version: 'v1', state: entry.draft ? 'draft' : 'saved', claim: null })),
      ...owner.files.map(item),
    ];
    const start = args.cursor == null ? 0 : Number(String(args.cursor).replace(/^p/, ''));
    if (!Number.isInteger(start) || start < 0) fail('invalid_input', 'That page is not available.');
    const limit = Math.min(Math.max(Number(args.limit ?? PAGE), 1), PAGE);
    const end = Math.min(start + limit, all.length);
    return { threadId: args.thread_id, access: owner.access, truncated: false,
      nextCursor: end < all.length ? `p${end}` : null, resources: all.slice(start, end) };
  });

  host.registerHandler('personal_resource_open', args => {
    strict(args, ['thread_id', 'resource_id', 'claim']);
    const owner = chat(args.thread_id);
    const manifest = manifests(owner, args.thread_id).find(entry => entry.resourceId === args.resource_id);
    if (manifest) {
      return { threadId: args.thread_id, access: owner.access, resourceId: manifest.resourceId, kind: manifest.kind,
        title: manifest.title, version: 'v1', state: manifest.draft ? 'draft' : 'saved', claim: null,
        admission: manifest.kind === 'artifact'
          ? { type: 'artifact', artifactId: manifest.resourceId, slug: manifest.slug, draft: !!manifest.draft, versionId: null }
          : { type: 'canvas', projectId: manifest.resourceId, slug: manifest.slug, draft: !!manifest.draft, ...(manifest.surface === 'editor' && { surface: manifest.surface }) } };
    }
    return admitFile(args.thread_id, owner, file(owner, args));
  });

  host.registerHandler('personal_resource_create_markdown', args => {
    strict(args, ['thread_id']);
    const owner = chat(args.thread_id);
    if (owner.access !== 'edit') fail('read_only', 'This chat is archived. Restore it to make changes.');
    for (let i = 1; i <= 100; i += 1) {
      const title = `${i === 1 ? 'Untitled' : `Untitled ${i}`}.md`;
      if (owner.files.some((file) => file.title === title)) continue;
      const created: FakePersonalFile = {
        resourceId: `file_${sha(`${String(args.thread_id)}\0${title}`).slice(0, 32)}`,
        kind: 'document', title, content: '', modifiedAt: host.state.nowMs,
      };
      owner.files.push(created);
      return admitFile(args.thread_id, owner, created);
    }
    return fail('name_taken', 'Could not find a name for a new Markdown document.');
  });

  host.registerHandler('personal_resource_save', args => {
    strict(args, ['thread_id', 'resource_id', 'claim', 'content', 'expected_modified_at', 'expected_sha256']);
    const owner = chat(args.thread_id);
    if (typeof args.expected_sha256 !== 'string') fail('invalid_request', 'The request payload could not be read: missing field expected_sha256');
    const found = file(owner, args);
    if (owner.access !== 'edit') fail('read_only', 'This chat is archived. Restore it to make changes.');
    if (Number(args.expected_modified_at) !== found.modifiedAt
      || args.expected_sha256 !== sha(found.content)) {
      fail('conflict', 'The file changed on disk. Reopen it before saving.');
    }
    found.content = String(args.content);
    found.modifiedAt += 1;
    return { resourceId: found.resourceId, version: `${found.modifiedAt}-${found.content.length}`,
      modifiedAt: found.modifiedAt, size: found.content.length, sha256: sha(found.content) };
  });
}
