import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LibraryView, type LibraryViewProps } from '../screens/LibraryView.js';
import type { LibraryFilters, LibraryItem, LibraryLocation } from '../model/types.js';

const locations: LibraryLocation[] = [
  { key: 'main', repositoryId: 'repo', repositoryName: 'Exec', threadId: 'main', name: 'main', path: '/exec' },
];
const tab: LibraryFilters = { repositoryId: null, tab: 'generation', query: '' };

const media = (id: string, ext: string): LibraryItem => ({
  id, kind: 'generation', state: 'saved', locationKey: 'main', title: `${id}.${ext}`,
  relativePath: `media/${id}.${ext}`, path: `/exec/${id}.${ext}`, updatedAt: 10,
});

let host: HTMLDivElement;
let root: Root;
let props: LibraryViewProps;

const render = async (change: Partial<LibraryViewProps>): Promise<void> => {
  props = { ...props, ...change };
  await act(async () => root.render(<LibraryView {...props} />));
};
const button = (label: string): HTMLButtonElement =>
  [...host.querySelectorAll<HTMLButtonElement>('button')].find(el => el.textContent?.trim() === label)!;

beforeEach(() => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  props = {
    locations, items: [], filters: tab, onFiltersChange: vi.fn(), loading: false, errors: [],
    truncated: false, onRetry: vi.fn(), onOpen: vi.fn(), openingId: null,
  };
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('Library generation media filter', () => {
  it('is offered only when there is more than one kind to choose between, and narrows the gallery', async () => {
    await render({ items: [media('a', 'png'), media('b', 'png')] });
    expect(host.querySelector('[aria-label="Filter by media type"]')).toBeNull();

    await render({ items: [media('a', 'png'), media('b', 'png'), media('c', 'mp3')] });
    const group = host.querySelector('[aria-label="Filter by media type"]')!;
    expect([...group.querySelectorAll('button')].map(el => el.textContent)).toEqual(['All 3', 'Images 2', 'Audio 1']);
    await act(async () => button('Audio 1').click());
    expect(props.onFiltersChange).toHaveBeenCalledWith({ ...tab, media: 'audio' });
  });

  it('says which kind is empty and shows everything again from the empty state', async () => {
    await render({ items: [media('a', 'png'), media('c', 'mp3')], filters: { ...tab, media: 'video' } });
    expect(host.textContent).toContain('No video generations');
    await act(async () => button('Show all').click());
    expect(props.onFiltersChange).toHaveBeenCalledWith({ ...tab, media: 'all', state: 'all', query: '' });
  });
});
