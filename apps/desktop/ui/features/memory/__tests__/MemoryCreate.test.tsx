import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemorySearchScreen } from '../screens/MemorySearchScreen.js';
import type { MemoryRecord, ProjectSummary } from '../model/types.js';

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

const project: ProjectSummary = {
  project_id: 'p1',
  display_name: 'Vox',
  memory_count: 0,
  candidate_count: 0,
  trajectory_count: 0,
  processing_count: 0,
};

const secondProject: ProjectSummary = {
  project_id: 'p2',
  display_name: 'Docs',
  memory_count: 0,
  candidate_count: 0,
  trajectory_count: 0,
  processing_count: 0,
};

const baseRecord: MemoryRecord = {
  id: 'mem_custom_1',
  scope_kind: 'project',
  scope_id: 'p1',
  title: 'Always run agent-verify before finishing',
  body: 'Use bash scripts/agents/agent-verify to run all verification gates in parallel.',
  labels: ['testing', 'verification'],
  applies_when: 'Before marking any task Done',
  refs: ['docs/my notes.md', 'scripts/agents/agent-verify'],
  status: 'active',
  revision: 1,
  confirmed_count: 0,
  archived_at: null,
  superseded_by: null,
  created_by: { kind: 'user' },
  helpful_count: 0,
  harmful_count: 0,
  created_at: 1_700_000_100,
  updated_at: 1_700_000_100,
  last_used_at: null,
};

let host: HTMLDivElement;
let root: Root;

async function settle(): Promise<void> {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 50);
    await promise;
  });
}

function setFieldValue(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  setter?.call(element, value);
  element.dispatchEvent(new Event('input', { bubbles: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  mocks.listMemories.mockReset();
  mocks.createMemory.mockReset();
  mocks.archiveMemory.mockReset();
  mocks.restoreMemory.mockReset();
  mocks.listMemories.mockResolvedValue({
    memories: [],
    counts: { active: 0, archived: 0, all: 0 },
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('MemorySearchScreen custom memory creation', () => {
  it('lets a user fill all memory fields, preserves spaces in refs, saves, and refreshes the list once', async () => {
    mocks.listMemories
      .mockResolvedValueOnce({ memories: [], counts: { active: 0, archived: 0, all: 0 } })
      .mockResolvedValue({ memories: [baseRecord], counts: { active: 1, archived: 0, all: 1 } });
    mocks.createMemory.mockResolvedValueOnce(baseRecord);

    const onMemoryCreated = vi.fn();
    await act(async () => {
      root.render(
        <MemorySearchScreen
          activeProjectId="p1"
          activeProjectName="Vox"
          projects={[project]}
          onMemoryCreated={onMemoryCreated}
          onOpenMemory={vi.fn()}
        />,
      );
    });
    await settle();
    expect(host.textContent).toContain('No memories in Vox yet');

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());

    const titleInput = host.querySelector<HTMLInputElement>('#edit-title')!;
    const bodyInput = host.querySelector<HTMLTextAreaElement>('#edit-body')!;
    const labelsInput = host.querySelector<HTMLInputElement>('#edit-labels')!;
    const appliesWhenInput = host.querySelector<HTMLInputElement>('#edit-applies-when')!;
    const refsInput = host.querySelector<HTMLInputElement>('#edit-refs')!;

    await act(async () => {
      setFieldValue(titleInput, baseRecord.title);
      setFieldValue(bodyInput, baseRecord.body);
      setFieldValue(labelsInput, 'testing, verification');
      setFieldValue(appliesWhenInput, 'Before marking any task Done');
      setFieldValue(refsInput, 'docs/my notes.md, scripts/agents/agent-verify');
    });

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    await settle();

    expect(mocks.createMemory).toHaveBeenCalledWith({
      title: baseRecord.title,
      body: baseRecord.body,
      labels: ['testing', 'verification'],
      applies_when: 'Before marking any task Done',
      refs: ['docs/my notes.md', 'scripts/agents/agent-verify'],
      scope_kind: 'project',
      scope_id: 'p1',
      operation_id: expect.any(String),
    });
    expect(onMemoryCreated).toHaveBeenCalledWith(baseRecord);
    expect(mocks.listMemories).toHaveBeenCalledTimes(2);
    expect(host.querySelector('#edit-title')).toBeNull();
    expect(host.textContent).toContain(baseRecord.title);
    expect(host.textContent).toContain('Active 1');
  });

  it('defaults to Across projects when All projects is active and saves a global memory', async () => {
    const globalRecord: MemoryRecord = { ...baseRecord, id: 'mem_global_1', scope_kind: 'user_global', scope_id: null };
    mocks.createMemory.mockResolvedValueOnce(globalRecord);

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId={null} projects={[project]} onOpenMemory={vi.fn()} />);
    });
    await settle();

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());
    const globalRadio = Array.from(host.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Across projects');
    expect(globalRadio?.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      setFieldValue(host.querySelector<HTMLInputElement>('#edit-title')!, 'Global note');
      setFieldValue(host.querySelector<HTMLTextAreaElement>('#edit-body')!, 'Applies everywhere.');
    });
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    await settle();

    expect(mocks.createMemory).toHaveBeenCalledWith(expect.objectContaining({
      title: 'Global note',
      body: 'Applies everywhere.',
      scope_kind: 'user_global',
      scope_id: null,
    }));
  });

  it('switches the active project when a memory is saved into another project', async () => {
    const otherRecord: MemoryRecord = { ...baseRecord, id: 'mem_p2', scope_kind: 'project', scope_id: 'p2' };
    mocks.createMemory.mockResolvedValueOnce(otherRecord);
    const onSelectProject = vi.fn();

    await act(async () => {
      root.render(
        <MemorySearchScreen
          activeProjectId="p1"
          projects={[project, secondProject]}
          onSelectProject={onSelectProject}
          onOpenMemory={vi.fn()}
        />,
      );
    });
    await settle();

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')?.click());
    await act(async () => (Array.from(host.querySelectorAll('[role="option"]')).find((opt) => opt.textContent?.includes('Docs')) as HTMLElement | undefined)?.click());
    await act(async () => {
      setFieldValue(host.querySelector<HTMLInputElement>('#edit-title')!, 'Docs note');
      setFieldValue(host.querySelector<HTMLTextAreaElement>('#edit-body')!, 'Keep docs concise.');
    });
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    await settle();

    expect(mocks.createMemory).toHaveBeenCalledWith(expect.objectContaining({ scope_kind: 'project', scope_id: 'p2' }));
    expect(onSelectProject).toHaveBeenCalledWith('p2');
  });

  it('validates required fields and maps duplicate-content errors clearly', async () => {
    mocks.createMemory.mockRejectedValueOnce(new Error('A memory already has the same content (mem_1)'));

    await act(async () => {
      root.render(<MemorySearchScreen activeProjectId={null} projects={[project]} onOpenMemory={vi.fn()} />);
    });
    await settle();

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    expect(document.body.textContent).toContain('Enter a title for this memory.');

    await act(async () => setFieldValue(host.querySelector<HTMLInputElement>('#edit-title')!, 'My title'));
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    expect(document.body.textContent).toContain('Enter a lesson for this memory.');

    await act(async () => setFieldValue(host.querySelector<HTMLTextAreaElement>('#edit-body')!, 'My lesson'));
    await act(async () => (Array.from(host.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Project') as HTMLElement | undefined)?.click());
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    expect(document.body.textContent).toContain('Choose a project for this memory.');
    expect(mocks.createMemory).not.toHaveBeenCalled();

    await act(async () => (Array.from(host.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Across projects') as HTMLElement | undefined)?.click());
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))?.click());
    expect(document.body.textContent).toContain('A memory with this title and lesson already exists.');
  });

  it('guards against double-submit and does not show a save error if onMemoryCreated throws', async () => {
    const deferred = Promise.withResolvers<MemoryRecord>();
    mocks.createMemory.mockReturnValueOnce(deferred.promise);

    await act(async () => {
      root.render(
        <MemorySearchScreen
          activeProjectId="p1"
          projects={[project]}
          onMemoryCreated={() => {
            throw new Error('overview refresh failed');
          }}
          onOpenMemory={vi.fn()}
        />,
      );
    });
    await settle();

    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());
    await act(async () => {
      setFieldValue(host.querySelector<HTMLInputElement>('#edit-title')!, 'Single submit');
      setFieldValue(host.querySelector<HTMLTextAreaElement>('#edit-body')!, 'Only save once.');
    });

    const saveButton = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Save memory'))!;
    await act(async () => {
      saveButton.click();
      saveButton.click();
    });
    expect(mocks.createMemory).toHaveBeenCalledTimes(1);

    await act(async () => {
      deferred.resolve(baseRecord);
      await deferred.promise;
    });
    await settle();

    expect(host.querySelector('#edit-title')).toBeNull();
    expect(document.body.textContent).not.toContain('Unable to save memory');
  });
  it('keeps the typed draft when the project filter changes while the panel is open', async () => {
    const render = (activeProjectId: string | null) => act(async () => {
      root.render(
        <MemorySearchScreen activeProjectId={activeProjectId} projects={[project, secondProject]} onOpenMemory={vi.fn()} />,
      );
    });
    await render('p1');
    await settle();
    await act(async () => Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('New memory'))?.click());
    await act(async () => setFieldValue(host.querySelector<HTMLInputElement>('#edit-title')!, 'Unsaved title'));

    await render('p2');
    await settle();

    expect(host.querySelector<HTMLInputElement>('#edit-title')?.value).toBe('Unsaved title');
  });
});
