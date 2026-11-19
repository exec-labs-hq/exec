import { searchLargeFile } from './workspace-large-file.js';
import { registerProjectNavigationHandlers } from './project-navigation-handlers.js';
import { registerSourceControlHandlers } from './source-control-handlers.js';
import type { OperationKind, OperationSnapshot } from '../../ui/platform/tauri/operations.js';
import type { PlaywrightTauriHost } from './tauri-host.js';

export function registerProjectAndGitHandlers(host: PlaywrightTauriHost): void {
  registerProjectNavigationHandlers(host);
  registerSourceControlHandlers(host);
  const { workspace } = host.state;
  const operations = new Map<string, OperationSnapshot<any>>();
  let opSeq = 1;
  let pickedFolder: string | null = '/workspace/selected-project';
  let missingNodeRuntime = false;

  const createOperation = <T>(kind: OperationKind, result: T, message = 'Completed.', immediate = true): OperationSnapshot<T> => {
    const id = `op-${opSeq++}`;
    const snap: OperationSnapshot<T> = {
      id, kind, state: immediate ? 'succeeded' : 'running', phase: immediate ? 'complete' : 'running',
      message, startedAtMs: host.state.nowMs, lastProgressAtMs: host.state.nowMs,
      ...(immediate ? { result } : {}),
    };
    operations.set(id, snap);
    return snap;
  };

  host.registerHandler('get_repository_defaults', async () => ({ repositoriesRoot: '/workspace/repositories' }));
  host.registerHandler('pick_folder', async () => pickedFolder);
  host.registerHandler('pick_attachments', async () => []);
  host.registerHandler('load_workspace', async (args) => ({
    repositories: workspace.repositories,
    threads: args.include_archived ? workspace.threads : workspace.threads.filter((t) => t.state === 'active'),
  }));
  host.registerHandler('delete_repository', async (args) => {
    const repoId = String(args.repository_id ?? '');
    workspace.repositories = workspace.repositories.filter((r) => r.id !== repoId);
    workspace.threads = workspace.threads.filter((t) => t.repositoryId !== repoId);
    // Native project deletion archives its Loops, removing them from the active list.
    host.state.loops.definitions = host.state.loops.definitions.filter((loop) => loop.repositoryId !== repoId);
    await host.emit('exec://loops-changed', {});
  });
  host.registerHandler('get_operation', async (args) => operations.get(String(args.operation_id ?? '')) ?? null);
  host.registerHandler('cancel_operation', async (args) => {
    const id = String(args.operation_id ?? ''), existing = operations.get(id);
    const cancelled: OperationSnapshot = {
      id, kind: existing?.kind ?? 'clone_repository', state: 'cancelled', phase: 'cancelled',
      message: 'Cancelled.', startedAtMs: existing?.startedAtMs ?? host.state.nowMs, lastProgressAtMs: host.state.nowMs,
    };
    operations.set(id, cancelled);
    await host.emit('operation:terminal', cancelled);
    return cancelled;
  });

  const registerRepositoryAtPath = (path: string, origin = 'local') => {
    const name = path.split('/').filter(Boolean).at(-1)?.replace(/\.git$/, '') || 'repository';
    const existing = workspace.repositories.find((r) => r.path === path);
    if (existing) return existing;
    const repo = {
      id: `repo-${workspace.repositories.length + 1}`, name, path, baseBranch: 'main',
      origin, color: 'var(--color-act)', createdAt: host.state.nowMs, updatedAt: host.state.nowMs,
    };
    workspace.repositories.unshift(repo);
    return repo;
  };

  host.registerHandler('start_clone', async (args) => {
    const url = String(args.url ?? 'https://github.com/exec/new-repo');
    const location = String(args.location ?? '/workspace/repositories');
    const name = url.replace(/\/$/, '').split('/').at(-1)?.replace(/\.git$/, '') || 'cloned-repo';
    return createOperation('clone_repository', registerRepositoryAtPath(`${location}/${name}`, url), 'Repository cloned.');
  });
  host.registerHandler('check_scaffold_requirements', async () => ({
    nodeAvailable: !missingNodeRuntime, pythonAvailable: true, installer: 'homebrew' as const,
  }));
  host.registerHandler('start_install_scaffold_requirement', async () => {
    missingNodeRuntime = false;
    return createOperation('install_runtime', { installed: true }, 'Installation complete.');
  });
  host.registerHandler('start_scaffold', async (args) => {
    const name = String(args.name ?? 'new-app').trim() || 'new-app';
    const parent = String(args.parent ?? '/workspace/repositories');
    return createOperation('scaffold_repository', registerRepositoryAtPath(`${parent}/${name}`, 'local'), 'Repository created.');
  });
  host.registerHandler('start_register_repository', async (args) =>
    createOperation('register_repository', registerRepositoryAtPath(String(args.path ?? '/workspace/selected-project'), 'local'), 'Repository opened.'),
  );
  host.registerHandler('start_create_worktree', async (args) => {
    const repoId = String(args.repository_id ?? workspace.repositories[0]?.id ?? 'repo-1');
    const title = String(args.title ?? 'Untitled').trim() || 'Untitled';
    const id = `wt-${workspace.threads.length + 1}`;
    const thread = {
      id, repositoryId: repoId, title, branch: id, worktreePath: `/workspace/.exec-threads/${repoId}/${id}`,
      state: 'active' as const, archiveCommit: null, archivedAt: null,
      lastActive: host.state.nowMs, pinned: false, createdAt: host.state.nowMs, updatedAt: host.state.nowMs,
    };
    workspace.threads.unshift(thread);
    return createOperation('create_worktree', thread, 'Thread workspace created.');
  });
  host.registerHandler('start_archive_worktree', async (args) => {
    const threadId = String(args.thread_id ?? '');
    const thread = workspace.threads.find((t) => t.id === threadId);
    if (thread) { thread.state = 'archived'; thread.archiveCommit = 'def5678'; thread.archivedAt = host.state.nowSec; }
    return createOperation('archive_worktree', { threadId }, 'Thread workspace archived.');
  });
  host.registerHandler('start_restore_archived_worktree', async (args) => {
    const threadId = String(args.thread_id ?? '');
    const thread = workspace.threads.find((t) => t.id === threadId);
    if (thread) { thread.state = 'active'; thread.archiveCommit = null; thread.archivedAt = null; }
    return createOperation('create_worktree', { threadId }, 'Thread workspace restored.');
  });
  host.registerHandler('start_delete_archived_worktree', async (args) => {
    const threadId = String(args.thread_id ?? '');
    workspace.threads = workspace.threads.filter((t) => t.id !== threadId);
    return createOperation('remove_worktree', { threadId }, 'Archived worktree deleted.');
  });
  host.registerHandler('restore_archived_task', async (args) => {
    const convId = String(args.conversation_id ?? '');
    const task = host.state.tasks.find((t) => t.conversationId === convId);
    if (task) task.archivedAt = null;
    return { conversationId: convId };
  });
  host.registerHandler('start_delete_archived_task', async (args) => {
    const convId = String(args.conversation_id ?? '');
    host.state.tasks = host.state.tasks.filter((t) => t.conversationId !== convId);
    return createOperation('remove_worktree', { deleted: true }, 'Archived task deleted.');
  });

  host.registerHandler('read_dir', async (args) => {
    const dirPath = String(args.path ?? '').replace(/\/$/, '');
    const children: Array<{ name: string; path: string; kind: 'file' | 'folder' }> = [];
    for (const entry of workspace.files.values()) {
      if (entry.path.slice(0, entry.path.lastIndexOf('/')) === dirPath) {
        children.push({ name: entry.name, path: entry.path, kind: entry.kind });
      }
    }
    return children.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'folder' ? -1 : 1));
  });
  host.registerHandler('get_file_metadata', async (args) => {
    const path = String(args.path ?? '');
    const entry = workspace.files.get(path);
    const name = entry?.name ?? path.split('/').pop() ?? 'file.txt';
    const isPdf = name.endsWith('.pdf'), isLarge = name.endsWith('.log');
    return {
      path, name, size: isLarge ? 10 * 1024 * 1024 : (entry?.content.length ?? 0),
      modifiedAt: entry?.modifiedAt ?? host.state.nowMs,
      language: entry?.language ?? (name.endsWith('.md') ? 'markdown' : name.endsWith('.ts') ? 'typescript' : 'plaintext'),
      contentKind: isPdf ? 'binary' : 'text', mode: isLarge ? 'large-readonly' : 'editable',
    };
  });
  host.registerHandler('read_file', async (args) => {
    const entry = workspace.files.get(String(args.path ?? ''));
    return { content: entry?.content ?? '', language: entry?.language ?? 'typescript', readOnly: false };
  });
  host.registerHandler('write_file', async (args) => {
    const path = String(args.path ?? ''), content = String(args.content ?? '');
    const name = path.split('/').pop() ?? 'file.ts', modifiedAt = host.state.nowMs + 1000;
    workspace.files.set(path, { name, path, kind: 'file', content, language: name.endsWith('.md') ? 'markdown' : 'typescript', modifiedAt });
    return { path, name, size: content.length, modifiedAt, language: 'typescript', contentKind: 'text', mode: 'editable' };
  });
  host.registerHandler('create_workspace_entry', async (args) => {
    const parentPath = String(args.parent_path ?? '').replace(/\/$/, ''), name = String(args.name ?? 'untitled.ts');
    const kind = (args.kind === 'folder' || args.kind === 'directory' ? 'folder' : 'file') as 'file' | 'folder';
    const path = `${parentPath}/${name}`;
    workspace.files.set(path, { name, path, kind, content: '', language: name.endsWith('.md') ? 'markdown' : 'typescript', modifiedAt: host.state.nowMs });
    return { name, path, kind };
  });
  host.registerHandler('rename_workspace_entry', async (args) => {
    const oldPath = String(args.path ?? ''), newName = String(args.name ?? '');
    const newPath = `${oldPath.slice(0, oldPath.lastIndexOf('/'))}/${newName}`;
    const existing = workspace.files.get(oldPath);
    workspace.files.delete(oldPath);
    const kind = existing?.kind ?? 'file';
    workspace.files.set(newPath, { name: newName, path: newPath, kind, content: existing?.content ?? '', language: existing?.language ?? 'typescript', modifiedAt: host.state.nowMs });
    return { name: newName, path: newPath, kind };
  });
  host.registerHandler('trash_workspace_entry', async (args) => { workspace.files.delete(String(args.path ?? '')); });
  for (const cmd of ['copy_workspace_entry', 'reveal_workspace_entry', 'reveal_path', 'open_path_external', 'close_document']) {
    host.registerHandler(cmd, async () => undefined);
  }
  host.registerHandler('resolve_workspace_file_link', async (args) => {
    const rel = String(args.relative_path ?? '').replace(/^\.\//, '');
    for (const entry of workspace.files.values()) {
      if (entry.path.endsWith(`/${rel}`) || entry.name === rel) return { name: entry.name, path: entry.path, kind: entry.kind };
    }
    return null;
  });
  host.registerHandler('create_markdown_file', async (args) => {
    const thread = workspace.threads.find((t) => t.id === args.thread_id) ?? workspace.threads[0];
    const rawTitle = String(args.title ?? 'Untitled');
    const name = rawTitle.endsWith('.md') ? rawTitle : `${rawTitle}.md`;
    const path = `${thread?.worktreePath ?? '/workspace'}/${name}`, content = String(args.content ?? '');
    workspace.files.set(path, { name, path, kind: 'file', content, language: 'markdown', modifiedAt: host.state.nowMs });
    return { path, name, size: content.length, modifiedAt: host.state.nowMs, language: 'markdown', contentKind: 'text', mode: 'editable' };
  });
  host.registerHandler('rename_markdown_file', async (args) => {
    const oldPath = String(args.path ?? ''), rawTitle = String(args.title ?? 'Renamed');
    const name = rawTitle.endsWith('.md') ? rawTitle : `${rawTitle}.md`;
    const path = `${oldPath.slice(0, oldPath.lastIndexOf('/'))}/${name}`;
    const existing = workspace.files.get(oldPath);
    workspace.files.delete(oldPath);
    workspace.files.set(path, { name, path, kind: 'file', content: existing?.content ?? '', language: 'markdown', modifiedAt: host.state.nowMs });
    return { path, name, size: existing?.content.length ?? 0, modifiedAt: host.state.nowMs, language: 'markdown', contentKind: 'text', mode: 'editable' };
  });
  host.registerHandler('restore_markdown_file', async (args) => {
    const path = String(args.path ?? ''), content = String(args.content ?? ''), name = path.split('/').pop() ?? 'README.md';
    workspace.files.set(path, { name, path, kind: 'file', content, language: 'markdown', modifiedAt: host.state.nowMs });
    return { path, name, size: content.length, modifiedAt: host.state.nowMs, language: 'markdown', contentKind: 'text', mode: 'editable' };
  });
  host.registerHandler('read_file_range', async (args) => {
    const text = workspace.files.get(String(args.path ?? ''))?.content ?? 'line 1\nline 2\n';
    const offset = Number(args.offset ?? 0);
    return { offset, nextOffset: text.length, content: text.slice(offset), eof: true };
  });
  host.registerHandler('search_large_file', async (args) =>
    searchLargeFile(workspace.files.get(String(args.path ?? ''))?.content ?? '', args));
  host.registerHandler('authorize_document_path', async (args) => ({ capabilityId: 'doc-cap-1', path: String(args.path ?? '') }));
  for (const cmd of ['authorize_studio_mcp', 'authorize_studio_worktree', 'authorize_studio_worktrees']) {
    host.registerHandler(cmd, async () => ({ authorized: true }));
  }
  host.registerHandler('open_document', async (args) => {
    // A personal chat file is named by identity only: the path stays empty and nothing else is accepted.
    const personal = args.personal as Record<string, unknown> | undefined;
    if (personal) {
      const extra = Object.keys(personal).find(key => !['thread_id', 'resource_id', 'claim'].includes(key));
      if (extra || args.path !== '' || args.generation) {
        throw { code: 'io_failed', message: 'This file is unavailable.', retryable: true };
      }
    }
    return {
    capabilityId: 'doc-cap-1', name: String(args.path || personal?.resource_id || '').split('/').pop() ?? 'document.pdf',
    size: 1024, format: { kind: 'pdf', extension: 'pdf' }, viewerKind: 'pdf', sizeLimit: 50 * 1024 * 1024,
    };
  });
  host.registerHandler('git_status', async () => workspace.gitChanges);
  host.registerHandler('git_review_status', async () => workspace.gitChanges);
  host.registerHandler('git_file_head', async () => workspace.gitBaseContent);
  host.registerHandler('git_file_base', async () => workspace.gitBaseContent);
  host.registerHandler('collection_repository_sharing_statuses', async () => workspace.sharingStatuses);
  host.registerHandler('collection_enable_repository_sharing', async (args) => {
    const repositoryId = String(args.repository_id ?? 'repo-1');
    const status = { repositoryId, mode: 'share_for_improvement', policyId: 'policy-v1', effectiveAt: host.state.nowMs };
    workspace.sharingStatuses = [...workspace.sharingStatuses.filter((s) => s.repositoryId !== repositoryId), status];
    return status;
  });
  host.registerHandler('collection_disable_repository_sharing', async (args) => {
    workspace.sharingStatuses = workspace.sharingStatuses.filter((s) => s.repositoryId !== String(args.repository_id ?? 'repo-1'));
    return true;
  });
  (host as any).setPickedFolder = (folder: string | null) => { pickedFolder = folder; };
  (host as any).setMissingNodeRuntime = (missing: boolean) => { missingNodeRuntime = missing; };
  (host as any).setOperationSnapshot = (snap: OperationSnapshot<any>) => { operations.set(snap.id, snap); };
}
