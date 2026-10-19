import type { PlaywrightTauriHost } from './tauri-host.js';

export function registerLibraryHandlers(host: PlaywrightTauriHost): void {
  host.registerHandler('library_list_generations', () => ({
    generations: [], truncated: false, unavailable: false,
  }));
  host.registerHandler('library_list_files', args => {
    if (Object.keys(args).some(key => key !== 'repository_id' && key !== 'thread_id')) {
      throw new Error('Invalid library request');
    }
    const { workspace } = host.state;
    const repository = workspace.repositories.find(repo => repo.id === args.repository_id);
    const thread = args.thread_id == null ? null : workspace.threads.find(value =>
      value.id === args.thread_id && value.repositoryId === repository?.id && value.state === 'active');
    if (!repository || (args.thread_id != null && !thread)) throw new Error('Workspace unavailable');
    const root = (thread?.worktreePath ?? repository.path).replace(/\/$/, '');
    const important = new Set(['package.json', 'Cargo.toml', 'tsconfig.json', 'pyproject.toml', 'go.mod', 'Makefile', 'Dockerfile']);
    const files = [...workspace.files.values()]
      .filter(entry => entry.kind === 'file' && entry.path.startsWith(`${root}/`))
      .map(entry => ({ name: entry.name, path: entry.path, relativePath: entry.path.slice(root.length + 1), updatedAt: entry.modifiedAt }))
      .filter(entry => /\.(md|mdx|exe)$/i.test(entry.name) || entry.relativePath.startsWith('.exec/')
        || (!entry.relativePath.includes('/') && important.has(entry.name)))
      .sort((left, right) => left.relativePath.localeCompare(right.relativePath));
    return { files: files.slice(0, 500), truncated: files.length > 500, unavailable: false };
  });
}
