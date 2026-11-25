import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryView, type LibraryViewProps } from '../screens/LibraryView.js';
import type { LibraryFilters, LibraryItem, LibraryLocation } from '../model/types.js';

const external = vi.hoisted(() => vi.fn());
vi.mock('../../../platform/tauri/window.js', () => ({ openExternalUrl: external }));

vi.mock('../../../platform/tauri/files/content.js', () => ({
  readWorkspaceFile: vi.fn().mockResolvedValue({ content: '# Guide Content\n\nBody text.', language: 'markdown', readOnly: false }),
}));

const filters: LibraryFilters = { repositoryId: null, tab: 'overview', query: '' };
const locations: LibraryLocation[] = [
  { key: 'main', repositoryId: 'repo', repositoryName: 'Exec', threadId: 'main', name: 'main', path: '/exec' },
  { key: 'other', repositoryId: 'repo-2', repositoryName: 'Studio', threadId: 'studio', name: 'main', path: '/studio' },
];

const item = (id: string, change: Partial<LibraryItem> = {}): LibraryItem => ({
  id,
  kind: 'file',
  state: 'saved',
  locationKey: 'main',
  title: id,
  relativePath: `docs/${id}.md`,
  updatedAt: 10,
  ...change,
});

const items: LibraryItem[] = [
  item('architecture-artifact', { kind: 'artifact', title: 'Architecture Overview', relativePath: 'artifacts/architecture' }),
  item('draft-artifact', { kind: 'artifact', state: 'draft', title: 'Draft Metrics', relativePath: '.exec/artifacts/draft-metrics', open: true }),
  item('studio-artifact', { kind: 'artifact', locationKey: 'other', title: 'Studio Timeline', relativePath: 'artifacts/timeline' }),
  item('design-canvas', { kind: 'canvas', title: 'System Flow Canvas', relativePath: 'canvases/system-flow' }),
  item('guide-doc', { kind: 'file', title: 'guide.md', relativePath: 'docs/guide.md', modified: true, content: '# Architecture Guide\n\nDetailed [documentation](https://docs.exec.test/online).' }),
  item('plan-doc', { kind: 'file', title: 'plan.md', relativePath: '.exec/plans/auth/plan.md', content: '# Auth Plan' }),
  item('readme-doc', { kind: 'file', title: 'README.md', relativePath: 'README.md', content: '# Exec Readme' }),
  item('package-json', { kind: 'file', title: 'package.json', relativePath: 'package.json', content: '{"name":"exec"}' }),
];

let host: HTMLDivElement;
let root: Root;
let props: LibraryViewProps;

const render = async (change: Partial<LibraryViewProps> = {}): Promise<void> => {
  props = { ...props, ...change };
  await act(async () => root.render(<LibraryView {...props} />));
};

const button = (label: string): HTMLButtonElement => {
  const found = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
    element => element.getAttribute('aria-label') === label || element.textContent?.trim() === label,
  );
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
};

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  props = {
    locations,
    items,
    filters,
    onFiltersChange: vi.fn(),
    loading: false,
    errors: [],
    truncated: false,
    onRetry: vi.fn(),
    onOpen: vi.fn(),
    openingId: null,
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('LibraryView', () => {
  it('uses a generation gallery and does not show the truncated-results notice', async () => {
    const generated = item('hero-grid', { kind: 'generation', title: 'Hero.png', relativePath: 'generations/hero.png', path: '/exec/generations/hero.png' });
    await render({ items: [generated], filters: { ...filters, tab: 'generation' }, truncated: true });
    const gallery = host.querySelector('[aria-label="Generated media"]');
    expect(gallery).not.toBeNull();
    expect(gallery?.querySelector('.grid')?.className).toContain('lg:grid-cols-4');
    expect(host.textContent).not.toContain('Showing the first items found');
    expect(host.querySelector('[aria-label="Open generation: Hero.png, saved"]')).not.toBeNull();
  });

  it('shows generations between Files and Artifacts with project groups and workspace opening', async () => {
    const generated = item('hero', { kind: 'generation', title: 'Hero.png', relativePath: 'generations/hero.png', path: '/exec/generations/hero.png' });
    await render({ items: [...items, generated], filters: { ...filters, tab: 'generation' } });
    expect([...host.querySelectorAll('[role="tab"]')].map(el => el.textContent)).toEqual(['Overview', 'Files4', 'Generations1', 'Artifacts3', 'Canvases1']);
    expect(host.querySelector<HTMLInputElement>('[aria-label="Search Library"]')?.placeholder).toContain('Search generations');
    expect(host.querySelector('[aria-label="Project: All projects"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Filter by state"]')).toBeNull();
    const toggle = button('Toggle Exec');
    expect(toggle.classList.contains('interactive-surface')).toBe(false);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    await act(async () => toggle.click());
    expect(host.querySelector('[aria-label="Open generation: Hero.png, saved"]')).toBeNull();
    await act(async () => toggle.click());
    await act(async () => button('Open generation: Hero.png, saved').click());
    expect(props.onOpen).toHaveBeenCalledWith(generated);
    expect(host.querySelector('[aria-label="Generated media"]')).not.toBeNull();
    expect(host.querySelector('article img')).toBeNull();
  });

  it('ignores a saved state filter for generations and keeps project groups independent', async () => {
    const saved = item('saved', { kind: 'generation', path: '/exec/saved.png', relativePath: 'saved.png' });
    const draft = item('draft', { kind: 'generation', state: 'draft', path: '/studio/draft.png', relativePath: 'draft.png', locationKey: 'other' });
    await render({ items: [saved, draft], filters: { ...filters, tab: 'generation', state: 'saved' } });
    expect(host.querySelectorAll('article')).toHaveLength(2);
    await act(async () => button('Toggle Exec').click());
    expect(host.querySelectorAll('article')).toHaveLength(1);
    expect(button('Toggle Studio').getAttribute('aria-expanded')).toBe('true');
  });

  it('shows generation-specific empty copy inside a hero EmptyStateCard and preserves project scope when clearing search', async () => {
    await render({ filters: { ...filters, tab: 'generation', repositoryId: 'repo' } });
    expect(host.textContent).toContain('No generations found');
    expect(host.querySelector('.border-dashed')).not.toBeNull();
    await render({ filters: { ...filters, tab: 'generation', repositoryId: 'repo', query: 'missing' } });
    await act(async () => button('Clear search').click());
    expect(props.onFiltersChange).toHaveBeenLastCalledWith({ ...filters, tab: 'generation', repositoryId: 'repo', query: '' });
  });

  it('renders hero EmptyStateCard when no projects or no items exist across Overview, Files, Artifacts, and Canvases', async () => {
    await render({ locations: [], items: [] });
    expect(host.textContent).toContain('No project folders yet');
    expect(host.querySelector('.border-dashed')).not.toBeNull();

    await render({ locations, items: [], filters: { ...filters, tab: 'overview' } });
    expect(host.textContent).toContain('No items in your Library yet');
    expect(host.querySelector('.border-dashed')).not.toBeNull();

    await render({ locations, items: [], filters: { ...filters, tab: 'files' } });
    expect(host.textContent).toContain('No project files found');
    expect(host.querySelector('.border-dashed')).not.toBeNull();
  });
  it('renders Overview with stats, project cards, and recent items without a search bar or project selector', async () => {
    await render();
    const tabs = [...host.querySelectorAll('[role="tab"]')].map(el => el.textContent);
    expect(tabs).toEqual(['Overview', 'Files4', 'Generations0', 'Artifacts3', 'Canvases1']);
    expect(host.querySelector('[aria-label="Search Library"]')).toBeNull();
    expect(host.querySelector('[aria-label^="Project:"]')).toBeNull();
    expect(host.textContent).toContain('Projects');
    expect(host.textContent).toContain('Recently updated');
    const execCard = button('Browse project: Exec');
    expect(execCard.textContent).toContain('4 files - 2 artifacts - 1 canvas');

    await act(async () => execCard.click());
    expect(props.onFiltersChange).toHaveBeenLastCalledWith({
      repositoryId: 'repo',
      tab: 'files',
      query: '',
    });
  });

  it('renders collapsible project groups on Artifacts and Canvases tabs and opens items in workspace', async () => {
    await render({ filters: { ...filters, tab: 'artifact' } });
    expect(host.querySelector('[aria-label="Search Library"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Project: All projects"]')).not.toBeNull();
    expect(host.textContent).toContain('Architecture Overview');
    expect(host.textContent).toContain('Studio Timeline');

    const toggleExec = button('Toggle Exec');
    expect(toggleExec.classList.contains('interactive-surface')).toBe(false);
    expect(toggleExec.querySelector('[data-toggle-icon]')?.classList.contains('interactive-surface')).toBe(true);
    expect(toggleExec.getAttribute('aria-expanded')).toBe('true');
    await act(async () => toggleExec.click());
    expect(toggleExec.getAttribute('aria-expanded')).toBe('false');
    expect(host.textContent).not.toContain('Architecture Overview');

    await act(async () => toggleExec.click());
    await act(async () => button('Open artifact: Draft Metrics, draft').click());
    expect(props.onOpen).toHaveBeenCalledWith(items[1]);

    const stateGroup = host.querySelector('[role="radiogroup"][aria-label="Filter by state"]');
    expect(stateGroup).not.toBeNull();
    const draftBtn = [...stateGroup!.querySelectorAll('button')].find(el => el.textContent?.includes('Drafts'));
    await act(async () => draftBtn!.click());
    expect(props.onFiltersChange).toHaveBeenLastCalledWith({
      ...filters,
      tab: 'artifact',
      state: 'draft',
    });
  });

  it.each([
    { kind: 'canvas', surface: 'editor', folder: 'editor', label: 'Editor' },
    { kind: 'canvas', folder: 'canvases', label: 'Canvas' },
    { kind: 'artifact', folder: 'artifacts', label: 'Artifact' },
  ] as const)('uses the current title for $label rows with an older path', async ({ kind, folder, label, ...resource }) => {
    const entry = item('renamed', { ...resource, kind, title: 'Final title', relativePath: `${folder}/old-name` });
    await render({ items: [entry], filters: { ...filters, tab: kind } });
    const row = button(`Open ${kind}: Final title, saved`);
    expect(row.textContent).not.toContain('old-name');
    expect(row.textContent).toContain(label);
    await act(async () => row.click());
    expect(props.onOpen).toHaveBeenCalledWith(entry);
  });

  it('renders the 2-pane Files explorer with main workspace MarkdownPreview, opens links via onOpenBrowserUrl with the file location, and Open in Workspace button', async () => {
    const onOpenBrowserUrl = vi.fn();
    props = { ...props, filters: { ...filters, tab: 'files' }, onOpenBrowserUrl };
    await act(async () => root.render(<LibraryView {...props} />));
    expect(host.textContent).toContain('Important files');
    expect(host.textContent).toContain('Documentation');
    expect(host.textContent).toContain('.exec');

    await act(async () => button('Preview file: guide.md').click());
    const preview = host.querySelector('[aria-label="Document preview"]');
    expect(preview?.textContent).toContain('Architecture Guide');

    const link = preview?.querySelector('a');
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe('documentation');
    await act(async () => link!.click());
    expect(onOpenBrowserUrl).toHaveBeenCalledWith(items[4], locations[0], 'https://docs.exec.test/online');
    expect(external).not.toHaveBeenCalled();

    await render({ filters: { ...filters, tab: 'artifact' } });
    await render({ filters: { ...filters, tab: 'files' } });
    expect(host.querySelector('[aria-label="Document preview"]')?.textContent).toContain('Architecture Guide');

    await act(async () => button('Open file: guide.md').click());
    expect(props.onOpen).toHaveBeenCalledWith(items[4]);
  });

  it('clears search from a zero-result query without resetting tab or project', async () => {
    const selected: LibraryFilters = { repositoryId: 'repo', tab: 'artifact', query: 'nonexistent-query' };
    await render({ filters: selected });
    expect(host.textContent).toContain('No items match your search');
    await act(async () => button('Clear search').click());
    expect(props.onFiltersChange).toHaveBeenLastCalledWith({ ...selected, query: '' });
  });

  it('caps visible Overview projects to 4 by default and toggles Show all when more exist', async () => {
    const manyLocations: LibraryLocation[] = Array.from({ length: 6 }, (_, idx) => ({
      key: `repo-${idx}`,
      repositoryId: `repo-${idx}`,
      repositoryName: `Project ${idx + 1}`,
      threadId: `thread-${idx}`,
      name: 'main',
      path: `/code/p-${idx}`,
    }));
    const manyItems: LibraryItem[] = manyLocations.map((loc, idx) =>
      item(`doc-${idx}`, { locationKey: loc.key, updatedAt: (idx + 1) * 100 }),
    );
    await render({ locations: manyLocations, items: manyItems });
    expect(host.querySelectorAll('button[aria-label^="Browse project:"]')).toHaveLength(4);
    await act(async () => button('Show all (6)').click());
    expect(host.querySelectorAll('button[aria-label^="Browse project:"]')).toHaveLength(6);
    await act(async () => button('Show less').click());
    expect(host.querySelectorAll('button[aria-label^="Browse project:"]')).toHaveLength(4);
  });

  it('renders structure-matched skeletons for Overview, Files, and Artifacts while loading', async () => {
    await render({ items: [], loading: true, filters: { repositoryId: null, tab: 'overview', query: '' } });
    expect(host.querySelector('[aria-label="Loading Library overview"]')).not.toBeNull();

    await render({ items: [], loading: true, filters: { repositoryId: null, tab: 'files', query: '' } });
    expect(host.querySelector('[aria-label="Loading Library files"]')).not.toBeNull();

    await render({ items: [], loading: true, filters: { repositoryId: null, tab: 'artifact', query: '' } });
    expect(host.querySelector('[aria-label="Loading Library items"]')).not.toBeNull();
  });

  it('announces active option via combobox aria-activedescendant when project picker has more than 6 projects', async () => {
    const manyLocations: LibraryLocation[] = Array.from({ length: 7 }, (_, idx) => ({
      key: `repo-${idx}`,
      repositoryId: `repo-${idx}`,
      repositoryName: `Project ${idx + 1}`,
      threadId: `thread-${idx}`,
      name: 'main',
      path: `/code/p-${idx}`,
    }));
    await render({
      locations: manyLocations,
      filters: { repositoryId: null, tab: 'files', query: '' },
    });
    await act(async () => button('Project: All projects').click());
    const searchInput = host.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Search projects"]');
    expect(searchInput).not.toBeNull();
    const initialDescendant = searchInput?.getAttribute('aria-activedescendant');
    expect(initialDescendant).toContain('-option-0');
    await act(async () => {
      searchInput?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(searchInput?.getAttribute('aria-activedescendant')).toContain('-option-1');
  });
});
