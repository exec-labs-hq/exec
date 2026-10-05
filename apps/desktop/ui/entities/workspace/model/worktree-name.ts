import type { Thread } from './workspace.js';

/** The initial task names the worktree independently of its agent sessions. */
export function worktreeNameFromPrompt(prompt: string): string {
  const words = prompt
    .replace(/^[\s#>*`]+/u, '')
    .replace(/^(?:(?:can you|could you|please|help me|i want to)\s+)+/iu, '')
    .trim()
    .split(/\s+/u);
  return words.filter(Boolean).slice(0, 4).join(' ') || 'New project workspace';
}

/** Technical tags stay internal; older unnamed trees get a stable date label. */
export function worktreeDisplayName(thread: Pick<Thread, 'title' | 'createdAt'>): string {
  const title = thread.title.trim();
  if (title && !/^(?:wt-[a-z0-9]+|untitled|new (?:work ?tree|workspace))$/iu.test(title)) {
    return worktreeNameFromPrompt(title);
  }
  const date = new Date(thread.createdAt > 1e12 ? thread.createdAt : thread.createdAt * 1000);
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `Workspace ${day} ${time}`;
}
