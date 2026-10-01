import type { MemoryListCounts, MemoryListStatus } from './types.js';

export type MemoryListEmptyAction = 'clear_search' | 'show_archived' | null;

export interface MemoryListEmptyCopy {
  title: string;
  description: string;
  action: MemoryListEmptyAction;
}

export interface MemoryListEmptyInput {
  status: MemoryListStatus;
  query: string;
  counts: MemoryListCounts | null;
  projectName?: string | null;
}

const STATUS_NOUN: Record<MemoryListStatus, string> = {
  active: 'active memories',
  archived: 'archived memories',
  all: 'memories',
};

function noMemoriesYet(projectName: string | null | undefined): string {
  return projectName ? `No memories in ${projectName} yet` : 'No memories yet';
}

/**
 * Chooses copy for an empty Memory list that matches why it is empty.
 *
 * A nonmatching search, an empty status filter, and a project with no memories
 * at all are different situations and must never share a message.
 */
export function memoryListEmptyCopy({ status, query, counts, projectName }: MemoryListEmptyInput): MemoryListEmptyCopy {
  const trimmed = query.trim();
  if (trimmed) {
    return {
      title: 'No matching memories',
      description: `Nothing in ${STATUS_NOUN[status]} matches "${trimmed}". Try different words or clear the search.`,
      action: 'clear_search',
    };
  }
  if (status === 'archived') {
    return {
      title: 'Nothing archived',
      description: 'Memories you archive appear here. Agents do not use archived memories.',
      action: null,
    };
  }
  if (status === 'active' && counts && counts.archived > 0) {
    return {
      title: 'No active memories',
      description: `${counts.archived} archived ${counts.archived === 1 ? 'memory is' : 'memories are'} hidden from agents. Restore one to make it available again.`,
      action: 'show_archived',
    };
  }
  return {
    title: noMemoriesYet(projectName),
    description: 'Lessons your coding agents can use will appear here.',
    action: null,
  };
}
