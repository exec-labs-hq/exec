import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { LibraryPage, type LibraryPageProps } from '../screens/LibraryPage.js';
import type { LibraryViewProps } from '../screens/LibraryView.js';
import type { LibraryItem, LibraryLocation } from '../model/types.js';

let view: LibraryViewProps;
const mocks = vi.hoisted(() => ({ catalogue: vi.fn() }));
vi.mock('../runtime/useLibraryCatalogue.js', () => ({ useLibraryCatalogue: mocks.catalogue }));
vi.mock('../screens/LibraryView.js', () => ({
  LibraryView: (props: LibraryViewProps) => {
    view = props;
    return <div>Library view</div>;
  },
}));

const location: LibraryLocation = {
  key: 'repo:/tree',
  repositoryId: 'repo',
  repositoryName: 'Exec',
  threadId: 'thread',
  name: 'Fix login',
  path: '/tree',
};

let snapshot: {
  locations: LibraryLocation[];
  items: LibraryItem[];
  loading: boolean;
  errors: string[];
  truncated: boolean;
  refresh: () => void;
};
let props: LibraryPageProps;
let root: Root;
let host: HTMLDivElement;

async function render() {
  await act(async () => {
    root.render(<LibraryPage {...props} />);
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  snapshot = {
    locations: [location],
    items: [],
    loading: false,
    errors: [],
    truncated: false,
    refresh: vi.fn(),
  };
  mocks.catalogue.mockImplementation(() => snapshot);
  props = {
    active: false,
    userId: 'user',
    activeThreadId: 'thread',
    workspace: {
      version: 1,
      repositories: [
        {
          id: 'repo',
          name: 'Exec',
          path: '/repo',
          baseBranch: 'main',
          origin: 'local',
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      threads: [
        {
          id: 'thread',
          repositoryId: 'repo',
          title: 'Fix login',
          branch: 'login',
          worktreePath: '/tree',
          state: 'active',
          lastActive: 1,
          pinned: false,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
    },
    workspaceTabs: { tabs: [], activeId: '' },
    workspaceTabsByThreadRef: { current: {} },
    onOpen: vi.fn().mockResolvedValue(undefined),
    openingId: null,
    error: null,
  };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test('opens on Overview tab by default and preserves tab, project filter, search, and scroll on return', async () => {
  await render();
  expect(mocks.catalogue).not.toHaveBeenCalled();

  props = { ...props, active: true };
  await render();
  expect(view.filters).toEqual({ repositoryId: null, tab: 'overview', query: '' });

  await act(async () => {
    view.onFiltersChange({ repositoryId: 'repo', tab: 'files', query: 'login' });
  });
  await act(async () => {
    view.onScrollTopChange?.(340);
  });

  props = { ...props, active: false };
  await render();
  expect(view.onScrollTopChange).toBeUndefined();

  snapshot = { ...snapshot, loading: true };
  props = { ...props, active: true };
  await render();
  expect(view.scrollTop).toBe(340);
  expect(view.onScrollTopChange).toBeUndefined();

  snapshot = { ...snapshot, loading: false };
  await render();
  expect(view.filters).toEqual({ repositoryId: 'repo', tab: 'files', query: 'login' });
  expect(view.scrollTop).toBe(340);
});

test('opens an item in its owning location', async () => {
  const item: LibraryItem = {
    id: 'readme',
    kind: 'file',
    state: 'saved',
    locationKey: location.key,
    title: 'README.md',
    relativePath: 'README.md',
    updatedAt: 10,
  };
  snapshot.items = [item];
  props.active = true;
  await render();

  await act(async () => {
    view.onOpen(item);
  });
  expect(props.onOpen).toHaveBeenCalledWith(item, location);
});

test('opens a browser url in its item owning location', async () => {
  const onOpenBrowserUrl = vi.fn().mockResolvedValue(undefined);
  const item: LibraryItem = {
    id: 'readme',
    kind: 'file',
    state: 'saved',
    locationKey: location.key,
    title: 'README.md',
    relativePath: 'README.md',
    updatedAt: 10,
  };
  snapshot.items = [item];
  props.active = true;
  props.onOpenBrowserUrl = onOpenBrowserUrl;
  await render();

  await act(async () => {
    view.onOpenBrowserUrl?.(item, location, 'https://example.com');
  });
  expect(onOpenBrowserUrl).toHaveBeenCalledWith(item, location, 'https://example.com');
});
