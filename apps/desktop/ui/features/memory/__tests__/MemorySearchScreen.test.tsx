import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemorySearchScreen } from '../screens/MemorySearchScreen.js';
import type { MemoryRecord } from '../model/types.js';

const mocks = vi.hoisted(() => ({
  archiveMemory: vi.fn(),
  createMemory: vi.fn(),
  listMemories: vi.fn(),
  restoreMemory: vi.fn(),
}));

vi.mock('../api/client.js', () => ({
  archiveMemory: mocks.archiveMemory,
  createMemory: mocks.createMemory,
  listMemories: mocks.listMemories,
  restoreMemory: mocks.restoreMemory,
}));

const agent = { kind: 'agent' as const, harness_id: 'codex' };

function memory(id: string, title: string, status: MemoryRecord['status'] = 'active'): MemoryRecord {
  return {
    id,
    scope_kind: 'project',
    scope_id: 'p1',
    title,
    body: 'Use the repository setup script first.',
    labels: ['workflow'],
    applies_when: null,
    refs: [],
    status,
    revision: 1,
    confirmed_count: 0,
    archived_at: status === 'archived' ? 1_700_000_000 : null,
    superseded_by: null,
    created_by: agent,
    helpful_count: 0,
    harmful_count: 0,
    created_at: 1_700_000_000,
    updated_at: 1_700_000_000,
    last_used_at: null,
  };
}

let host: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
}

function buttonWithText(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((button) => button.textContent === text);
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listMemories.mockReset();
  mocks.archiveMemory.mockReset();
  mocks.restoreMemory.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('MemorySearchScreen', () => {
  it('shows a retryable load error instead of claiming there are no memories', async () => {
    mocks.listMemories.mockRejectedValueOnce(new Error('unavailable'));
    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="Vox" onOpenMemory={vi.fn()} />);
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });

    expect(document.body.textContent).toContain('Could not load memories');
    expect(host.textContent).toContain('Memories unavailable');
    expect(host.textContent).not.toContain('No memories in Vox yet');
    const retry = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Try again');
    expect(retry).toBeDefined();
    mocks.listMemories.mockResolvedValueOnce({ memories: [], counts: { active: 0, archived: 0, all: 0 } });
    await act(async () => retry?.click());
    expect(mocks.listMemories).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain('No memories in Vox yet');
  });

  it('places the project selector inside the Memory tab controls', async () => {
    mocks.listMemories.mockResolvedValue({ memories: [], counts: { active: 0, archived: 0, all: 0 } });
    await act(async () => {
      root.render(<MemorySearchScreen
        activeProjectId={null}
        projectSelector={<button type="button" aria-label="Select a memory project">All projects</button>}
        onOpenMemory={vi.fn()}
      />);
    });

    const selector = host.querySelector('[aria-label="Select a memory project"]');
    const search = host.querySelector('input[type="search"]');
    expect(selector).not.toBeNull();
    expect(search).not.toBeNull();
    expect(selector?.compareDocumentPosition(search!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('loads records beyond the first page', async () => {
    mocks.listMemories
      .mockResolvedValueOnce({
        memories: [memory('m1', 'First page memory')],
        counts: { active: 2, archived: 0, all: 2 },
        next_cursor: 'page-two',
      })
      .mockResolvedValueOnce({
        memories: [memory('m2', 'Second page memory')],
        counts: { active: 2, archived: 0, all: 2 },
        next_cursor: null,
      });
    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" onOpenMemory={vi.fn()} />);
    });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 200)); });
    const loadMore = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Load more');
    expect(loadMore).toBeDefined();
    await act(async () => loadMore?.click());
    expect(mocks.listMemories).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'page-two' }));
    expect(host.textContent).toContain('First page memory');
    expect(host.textContent).toContain('Second page memory');
  });

  it('renders search input and an empty state when no active memories exist', async () => {
    mocks.listMemories.mockResolvedValueOnce({
      memories: [],
      counts: { active: 0, archived: 0, all: 0 },
    });

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="Vox" onOpenMemory={vi.fn()} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(host.querySelector('input[type="search"]')).not.toBeNull();
    expect(host.textContent).toContain('No memories in Vox yet');
    expect(host.textContent).toContain('Lessons your coding agents can use will appear here.');
  });

  it('says no matching memories for a nonmatching query and clears it', async () => {
    mocks.listMemories.mockImplementation(async (args: { query?: string | null }) => (args.query
      ? { memories: [], counts: { active: 3, archived: 1, all: 4 } }
      : { memories: [memory('m1', 'Use the setup script')], counts: { active: 3, archived: 1, all: 4 } }));
    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="t3code" onOpenMemory={vi.fn()} />);
    });
    await settle();
    const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { setInputValue(input, 'violet otter checksum'); });
    await settle();

    expect(host.textContent).toContain('No matching memories');
    expect(host.textContent).toContain('violet otter checksum');
    expect(host.textContent).not.toContain('No memories in t3code yet');
    const clear = buttonWithText('Clear search');
    expect(clear).toBeDefined();
    await act(async () => clear?.click());
    await settle();
    expect(input.value).toBe('');
    expect(host.textContent).toContain('Use the setup script');
  });

  it('explains an empty Active list when memories are archived', async () => {
    mocks.listMemories.mockImplementation(async (args: { status?: string }) => (args.status === 'archived'
      ? { memories: [memory('a1', 'Archived lesson', 'archived')], counts: { active: 0, archived: 2, all: 2 } }
      : { memories: [], counts: { active: 0, archived: 2, all: 2 } }));
    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="t3code" onOpenMemory={vi.fn()} />);
    });
    await settle();

    expect(host.textContent).toContain('No active memories');
    expect(host.textContent).toContain('2 archived memories are hidden from agents');
    expect(host.textContent).not.toContain('No memories in t3code yet');
    const emptyHeading = [...host.querySelectorAll('h3')].find((heading) => heading.textContent === 'No active memories');
    expect(emptyHeading?.parentElement?.classList.contains('flex-1')).toBe(true);
    await act(async () => buttonWithText('Show archived')?.click());
    await settle();
    expect(mocks.listMemories).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'archived' }));
    expect(host.textContent).toContain('Archived lesson');
  });

  it('describes the Archived filter without claiming agents use archived lessons', async () => {
    mocks.listMemories.mockResolvedValue({ memories: [], counts: { active: 0, archived: 0, all: 0 } });
    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="t3code" onOpenMemory={vi.fn()} />);
    });
    await settle();
    expect(host.textContent).toContain('No memories in t3code yet');

    await act(async () => host.querySelector<HTMLButtonElement>('[role="radio"]:nth-child(2)')?.click());
    await settle();
    expect(host.textContent).toContain('Nothing archived');
    expect(host.textContent).toContain('Memories you archive appear here.');
    expect(host.textContent).not.toContain('Lessons your coding agents can use will appear here.');
  });

  it('renders list rows and opens the selected memory', async () => {
    mocks.listMemories.mockResolvedValue({
      memories: [memory('m1', 'Use the setup script'), memory('m2', 'Confirm generated files')],
      counts: { active: 2, archived: 0, all: 2 },
    });
    const onOpen = vi.fn();

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="Vox" onOpenMemory={onOpen} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(host.textContent).toContain('Use the setup script');
    expect(host.textContent).toContain('Confirm generated files');

    const rowButton = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Use the setup script'),
    );
    await act(async () => rowButton?.click());
    expect(onOpen).toHaveBeenCalledWith('m1', 'p1');
  });

  it('opens a project memory from All projects with its own scope', async () => {
    mocks.listMemories.mockResolvedValue({
      memories: [memory('m1', 'Project lesson')],
      counts: { active: 1, archived: 0, all: 1 },
    });
    const onOpen = vi.fn();

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId={null} onOpenMemory={onOpen} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
    const rowButton = Array.from(host.querySelectorAll('button')).find(
      (button) => button.textContent?.includes('Project lesson'),
    );
    await act(async () => rowButton?.click());
    expect(onOpen).toHaveBeenCalledWith('m1', 'p1');
  });

  it('confirms archival before removing a memory from agent use', async () => {
    const current = { ...memory('m1', 'Use the setup script'), read_ref: {read_token: 'original-checkout', revision: 2, content_hash: 'displayed-digest'} };
    mocks.listMemories.mockResolvedValue({
      memories: [current],
      counts: { active: 1, archived: 0, all: 1 },
    });
    mocks.archiveMemory.mockResolvedValue({ ...current, status: 'archived' });

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId="p1" activeProjectName="Vox" onOpenMemory={vi.fn()} />);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    const archiveButton = host.querySelector('[aria-label="Archive Use the setup script"]') as HTMLButtonElement;
    await act(async () => archiveButton.click());
    expect(host.textContent).toContain('Archive this memory?');
    expect(mocks.archiveMemory).not.toHaveBeenCalled();

    const confirmButton = Array.from(host.querySelectorAll('button')).find((button) => button.textContent === 'Archive');
    await act(async () => confirmButton?.click());
    expect(mocks.archiveMemory).toHaveBeenCalledWith('m1', current.read_ref, expect.any(String));
  });
});
