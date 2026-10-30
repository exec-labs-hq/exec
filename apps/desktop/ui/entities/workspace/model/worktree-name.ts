import type { Thread } from './workspace.js';

function stripAttachmentPreamble(prompt: string, pastedText: readonly { text: string }[] = []): string {
  const trimmed = prompt.trim();
  if (/^Attached \d+ files?:/iu.test(trimmed) || /^Attached (?:1 pasted text file|pasted text files):/iu.test(trimmed)) {
    const blankSplit = trimmed.split(/\r?\n\r?\n/u);
    if (blankSplit.length > 1 && blankSplit.slice(1).join(' ').trim()) {
      return blankSplit.slice(1).join(' ').trim();
    }
    const inlineMatch = trimmed.match(/Pasted text\.txt:\s*([\s\S]+)$/iu);
    if (inlineMatch?.[1]?.trim()) {
      return inlineMatch[1].trim();
    }
    const firstPasted = pastedText.find((item) => item.text.trim().length > 0)?.text.trim();
    return firstPasted ?? '';
  }
  if (!trimmed && pastedText.length > 0) {
    return pastedText.find((item) => item.text.trim().length > 0)?.text.trim() ?? '';
  }
  return trimmed;
}

const WORKTREE_NAME_MAX = 48;
const DANGLING_STOP_WORDS = /\s+(?:a|an|the|to|for|of|in|on|with|and|or|by|from|at|use|create|make|build)$/iu;

/** The initial task names the worktree independently of its agent sessions. */
export function worktreeNameFromPrompt(
  prompt: string,
  pastedText: readonly { text: string }[] = [],
): string {
  const cleanPrompt = stripAttachmentPreamble(prompt, pastedText);
  const normalized = cleanPrompt
    .replace(/^[\s#>*`-]+/u, '')
    .replace(/^(?:(?:can you|could you|please|help me|i want to)\s+)+/iu, '')
    .replace(/\s+/gu, ' ')
    .trim();
  if (!normalized) return 'New project workspace';
  if (normalized.length <= WORKTREE_NAME_MAX) return normalized;

  const clipped = normalized.slice(0, WORKTREE_NAME_MAX - 1);
  const lastSpace = clipped.lastIndexOf(' ');
  let head = lastSpace >= Math.floor(WORKTREE_NAME_MAX * 0.55)
    ? clipped.slice(0, lastSpace)
    : clipped;
  head = head.replace(/[,;:\s-]+$/u, '');
  const withoutDangling = head.replace(DANGLING_STOP_WORDS, '').replace(/[,;:\s-]+$/u, '');
  if (withoutDangling.length >= Math.floor(WORKTREE_NAME_MAX * 0.45)) {
    head = withoutDangling;
  }
  return `${head}…`;
}

/** Technical tags stay internal; older unnamed trees get a stable date label. */
export function worktreeDisplayName(thread: Pick<Thread, 'title' | 'createdAt'>): string {
  const title = thread.title.trim();
  if (
    title
    && !/^(?:wt-[a-z0-9]+|untitled|new (?:work ?tree|workspace)|attached \d+ files?:.*|pasted text(?:\.txt)?)$/iu.test(title)
  ) {
    return worktreeNameFromPrompt(title);
  }
  const date = new Date(thread.createdAt > 1e12 ? thread.createdAt : thread.createdAt * 1000);
  const day = date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return `Workspace ${day} ${time}`;
}
